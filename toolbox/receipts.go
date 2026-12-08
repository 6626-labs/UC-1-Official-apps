// Sealed receipts and the custody log. A receipt shows what this UC-1's key
// signed. It is not a trusted timestamp: the device has no battery-backed
// clock, and the key is a file on the encrypted volume, not secure hardware.
package main

import (
	"bufio"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type sealer struct{ dir string }

type receipt struct {
	Kind         string `json:"kind"`
	SHA256       string `json:"sha256"`
	Note         string `json:"note"`
	DeviceTime   string `json:"deviceTime"`
	ComputerTime string `json:"computerTime"`
	Previous     string `json:"previous,omitempty"`
	PublicKey    string `json:"publicKey"`
	Signature    string `json:"signature,omitempty"`
}

var sha256Hex = regexp.MustCompile(`^[0-9a-f]{64}$`)

const maxLog = 5000

func (s sealer) key() (ed25519.PrivateKey, error) {
	path := filepath.Join(s.dir, "receipt-key")
	seed, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		seed = randomBytes(ed25519.SeedSize)
		if err = os.MkdirAll(s.dir, 0o700); err == nil {
			err = web.AtomicWrite(path, seed, 0o600)
		}
	}
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errors.New("the receipt key cannot be read")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

func (r receipt) signed() []byte {
	r.Signature = ""
	b, _ := json.Marshal(r)
	return b
}

func (s sealer) make(kind string, v values, previous string) (receipt, error) {
	r := receipt{Kind: kind, SHA256: strings.ToLower(strings.TrimSpace(v["sha256"])), Note: v["note"], ComputerTime: v["computerTime"],
		DeviceTime: time.Now().UTC().Format(time.RFC3339), Previous: previous}
	if !sha256Hex.MatchString(r.SHA256) {
		return r, errors.New("enter the file's SHA-256 (64 hex characters)")
	}
	if len(r.Note) > 1000 || len(r.ComputerTime) > 60 {
		return r, errors.New("the note is limited to 1000 characters")
	}
	key, err := s.key()
	if err != nil {
		return r, err
	}
	r.PublicKey = base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey))
	r.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, r.signed()))
	return r, nil
}

func checkSignature(r receipt) bool {
	pub, err1 := base64.StdEncoding.DecodeString(r.PublicKey)
	sig, err2 := base64.StdEncoding.DecodeString(r.Signature)
	return err1 == nil && err2 == nil && len(pub) == ed25519.PublicKeySize && ed25519.Verify(pub, r.signed(), sig)
}

func fingerprint(publicKey string) string {
	sum := sha256.Sum256([]byte(publicKey))
	return fmt.Sprintf("%x", sum[:8])
}

func (s sealer) seal(v values) (string, error) {
	r, err := s.make("uc1-receipt-v1", v, "")
	if err != nil {
		return "", err
	}
	out, err := json.MarshalIndent(r, "", "  ")
	return string(out), err
}

func (s sealer) verify(v values) (string, error) {
	var r receipt
	if err := json.Unmarshal([]byte(v["in"]), &r); err != nil || r.Signature == "" {
		return "", errors.New("paste a whole receipt")
	}
	if !checkSignature(r) {
		return "NOT VALID: the receipt was changed or damaged.", nil
	}
	whose := "another key (compare its fingerprint with the owner's)"
	if key, err := s.key(); err == nil && base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) == r.PublicKey {
		whose = "THIS UC-1"
	}
	out := fmt.Sprintf("Signature is valid.\nSigned by: %s\nKey fingerprint: %s\nFile SHA-256: %s\nNote: %s\nDevice clock: %s\nComputer clock: %s\n",
		whose, fingerprint(r.PublicKey), r.SHA256, r.Note, r.DeviceTime, r.ComputerTime)
	if file := strings.ToLower(strings.TrimSpace(v["sha256"])); file != "" {
		if file == r.SHA256 {
			out += "The file hash MATCHES.\n"
		} else {
			out += "The file hash DOES NOT MATCH this receipt.\n"
		}
	}
	return out + "Not a trusted timestamp: the clocks were not independently verified.", nil
}

func (s sealer) logPath() string { return filepath.Join(s.dir, "custody.jsonl") }

// entries reads the log and reports the first broken link. A torn final line
// from a power cut is ignored.
func (s sealer) entries() (list []receipt, lastHash string, problem string, err error) {
	f, err := os.Open(s.logPath())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, "", "", nil
	}
	if err != nil {
		return nil, "", "", err
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	for scan.Scan() {
		var r receipt
		if json.Unmarshal(scan.Bytes(), &r) != nil {
			continue
		}
		if problem == "" && (!checkSignature(r) || r.Previous != lastHash) {
			problem = fmt.Sprintf("THE CHAIN IS BROKEN at entry %d", len(list)+1)
		}
		lastHash = fmt.Sprintf("%x", sha256.Sum256(scan.Bytes()))
		list = append(list, r)
	}
	return list, lastHash, problem, scan.Err()
}

func (s sealer) custody(v values) (string, error) {
	list, last, problem, err := s.entries()
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(v["sha256"]) != "" {
		if len(list) >= maxLog {
			return "", errors.New("the log is full; export it first")
		}
		r, err := s.make("uc1-custody-v1", v, last)
		if err != nil {
			return "", err
		}
		line, _ := json.Marshal(r)
		if old, err := os.ReadFile(s.logPath()); err == nil && len(old) > 0 && old[len(old)-1] != '\n' {
			line = append([]byte{'\n'}, line...)
		}
		f, err := os.OpenFile(s.logPath(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return "", err
		}
		defer f.Close()
		if _, err := f.Write(append(line, '\n')); err != nil {
			return "", err
		}
		if err := f.Sync(); err != nil {
			return "", err
		}
		list = append(list, r)
	}
	if v["mode"] == "export" {
		raw, err := os.ReadFile(s.logPath())
		if errors.Is(err, fs.ErrNotExist) {
			return "The log is empty.", nil
		}
		return string(raw), err
	}
	var b strings.Builder
	if problem != "" {
		b.WriteString(problem + "\n\n")
	} else {
		fmt.Fprintf(&b, "%d entries, chain intact.\n\n", len(list))
	}
	for i := len(list) - 1; i >= 0 && i >= len(list)-200; i-- {
		r := list[i]
		fmt.Fprintf(&b, "%d. %s  %s  %s\n", i+1, r.DeviceTime, r.SHA256[:min(16, len(r.SHA256))], r.Note)
	}
	return b.String(), nil
}
