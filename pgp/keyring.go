package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp/packet"
	openpgp "github.com/ProtonMail/go-crypto/openpgp/v2"
	"github.com/ProtonMail/gopenpgp/v3/crypto"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// keyring stores one armored file per primary key, named by fingerprint.
// Private keys are always stored locked with their own passphrase, so the
// files are safe at rest even outside the platform's encrypted volume.
type keyring struct {
	dir string
	mu  sync.Mutex
}

type keyInfo struct {
	Fingerprint string
	KeyID       string
	Identities  []string
	Algorithm   string
	Created     time.Time
	Expires     time.Time // zero = never
	Private     bool
	Expired     bool
	Revoked     bool
	CanEncrypt  bool
	key         *crypto.Key
}

func (k keyInfo) Name() string {
	if len(k.Identities) > 0 {
		return k.Identities[0]
	}
	return k.KeyID
}

// Short is the fingerprint in groups of four, the way people compare them.
func (k keyInfo) Short() string {
	fp := strings.ToUpper(k.Fingerprint)
	var parts []string
	for i := 0; i < len(fp); i += 4 {
		end := min(i+4, len(fp))
		parts = append(parts, fp[i:end])
	}
	return strings.Join(parts, " ")
}

var fpPattern = regexp.MustCompile(`^[0-9a-f]{40}$|^[0-9a-f]{64}$`)

func describe(k *crypto.Key) keyInfo {
	now := time.Now().Unix()
	e := k.GetEntity()
	info := keyInfo{
		Fingerprint: k.GetFingerprint(),
		KeyID:       strings.ToUpper(k.GetHexKeyID()),
		Private:     k.IsPrivate(),
		Expired:     k.IsExpired(now),
		Revoked:     k.IsRevoked(now),
		CanEncrypt:  k.CanEncrypt(now),
		key:         k,
	}
	if e != nil && e.PrimaryKey != nil {
		info.Created = e.PrimaryKey.CreationTime
		info.Algorithm = algorithmName(e)
		for name := range e.Identities {
			info.Identities = append(info.Identities, name)
		}
		sort.Strings(info.Identities)
		if sig, err := e.PrimarySelfSignature(time.Now(), nil); err == nil && sig != nil && sig.KeyLifetimeSecs != nil && *sig.KeyLifetimeSecs > 0 {
			info.Expires = info.Created.Add(time.Duration(*sig.KeyLifetimeSecs) * time.Second)
		}
		if _, id := e.PrimaryIdentity(time.Now(), nil); id != nil {
			// Put the primary identity first.
			for i, n := range info.Identities {
				if n == id.Name && i > 0 {
					info.Identities[0], info.Identities[i] = info.Identities[i], info.Identities[0]
				}
			}
		}
	}
	return info
}

func (r *keyring) path(fp string) string { return filepath.Join(r.dir, fp+".asc") }

func (r *keyring) list() ([]keyInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	entries, err := os.ReadDir(r.dir)
	if err != nil {
		return nil, err
	}
	var out []keyInfo
	for _, e := range entries {
		fp, ok := strings.CutSuffix(e.Name(), ".asc")
		if !ok || !fpPattern.MatchString(fp) {
			continue
		}
		k, err := r.readKey(fp)
		if err != nil {
			continue
		}
		out = append(out, describe(k))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Private != out[j].Private {
			return out[i].Private
		}
		return strings.ToLower(out[i].Name()) < strings.ToLower(out[j].Name())
	})
	return out, nil
}

func (r *keyring) readKey(fp string) (*crypto.Key, error) {
	raw, err := os.ReadFile(r.path(fp))
	if err != nil {
		return nil, err
	}
	return crypto.NewKeyFromArmored(string(raw))
}

func (r *keyring) get(fp string) (keyInfo, error) {
	fp = strings.ToLower(fp)
	if !fpPattern.MatchString(fp) {
		return keyInfo{}, os.ErrNotExist
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	k, err := r.readKey(fp)
	if err != nil {
		return keyInfo{}, err
	}
	return describe(k), nil
}

// add stores a key. A public key never replaces a private key that is
// already here; a private key replaces its public half.
func (r *keyring) add(k *crypto.Key) (keyInfo, bool, error) {
	if k.IsPrivate() {
		locked, err := k.IsLocked()
		if err != nil || !locked {
			return keyInfo{}, false, errors.New("private keys must be protected with a passphrase before they are stored")
		}
	}
	fp := k.GetFingerprint()
	r.mu.Lock()
	defer r.mu.Unlock()
	if old, err := r.readKey(fp); err == nil && old.IsPrivate() && !k.IsPrivate() {
		return describe(old), false, nil
	}
	armored, err := k.Armor()
	if err != nil {
		return keyInfo{}, false, err
	}
	if err := web.AtomicWrite(r.path(fp), []byte(armored), 0o600); err != nil {
		return keyInfo{}, false, err
	}
	return describe(k), true, nil
}

func (r *keyring) remove(fp string) error {
	fp = strings.ToLower(fp)
	if !fpPattern.MatchString(fp) {
		return os.ErrNotExist
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return os.Remove(r.path(fp))
}

// splitArmored separates a paste or file that holds several armored keys.
func splitArmored(text string) []string {
	var blocks []string
	for {
		start := strings.Index(text, "-----BEGIN PGP ")
		if start < 0 {
			return blocks
		}
		rest := text[start:]
		endMarker := strings.Index(rest, "-----END PGP ")
		if endMarker < 0 {
			return append(blocks, rest)
		}
		lineEnd := strings.Index(rest[endMarker:], "-----\n")
		var end int
		if lineEnd < 0 {
			end = len(rest)
		} else {
			end = endMarker + lineEnd + len("-----\n")
		}
		blocks = append(blocks, rest[:end])
		text = rest[end:]
	}
}

// parseKeys reads every key in armored text or binary key data.
func parseKeys(data []byte) ([]*crypto.Key, error) {
	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	var keys []*crypto.Key
	if strings.Contains(text, "-----BEGIN PGP") {
		for _, block := range splitArmored(text) {
			k, err := crypto.NewKeyFromArmored(block)
			if err != nil {
				return nil, errors.New("a key block could not be read")
			}
			keys = append(keys, k)
		}
	} else if len(data) > 0 {
		ring, err := crypto.NewKeyRingFromBinary(data)
		if err != nil {
			return nil, errors.New("the file does not hold OpenPGP keys")
		}
		keys = ring.GetKeys()
	}
	if len(keys) == 0 {
		return nil, errors.New("no keys were found")
	}
	return keys, nil
}

func algorithmName(e *openpgp.Entity) string {
	pk := e.PrimaryKey
	switch pk.PubKeyAlgo {
	case packet.PubKeyAlgoRSA, packet.PubKeyAlgoRSASignOnly:
		if bits, err := pk.BitLength(); err == nil {
			return fmt.Sprintf("RSA %d", bits)
		}
		return "RSA"
	case packet.PubKeyAlgoEdDSA:
		return "Ed25519 (legacy)"
	case packet.PubKeyAlgoEd25519:
		return "Ed25519"
	case packet.PubKeyAlgoEd448:
		return "Ed448"
	case packet.PubKeyAlgoECDSA:
		return "ECDSA"
	case packet.PubKeyAlgoDSA:
		return "DSA"
	}
	return fmt.Sprintf("algorithm %d", pk.PubKeyAlgo)
}
