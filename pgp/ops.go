package main

import (
	"errors"
	"strings"
	"time"

	"github.com/ProtonMail/gopenpgp/v3/constants"
	"github.com/ProtonMail/gopenpgp/v3/crypto"
)

var pgp = crypto.PGP()

// generateKey makes a new key pair locked with passphrase. Curve25519 is the
// default: it generates in well under a second on the UC-1. RSA 4096 is
// offered for older systems and takes much longer.
func generateKey(name, email, passphrase, algo string, years int) (*crypto.Key, error) {
	name, email = strings.TrimSpace(name), strings.TrimSpace(email)
	if name == "" && email == "" {
		return nil, errors.New("give the key a name or an email address")
	}
	if len(passphrase) < 8 {
		return nil, errors.New("the passphrase must be at least 8 characters")
	}
	b := pgp.KeyGeneration().AddUserId(name, email)
	if years > 0 {
		b = b.Lifetime(int32(years * 365 * 24 * 3600))
	}
	if algo == "rsa4096" {
		b = b.OverrideProfileAlgorithm(crypto.KeyGenerationRSA4096)
	}
	k, err := b.New().GenerateKey()
	if err != nil {
		return nil, err
	}
	defer k.ClearPrivateParams()
	return pgp.LockKey(k, []byte(passphrase))
}

// unlockOwn returns the private keys that passphrase opens. Callers must
// clear them when done.
func unlockOwn(keys []keyInfo, passphrase string, only string) []*crypto.Key {
	var out []*crypto.Key
	for _, k := range keys {
		if !k.Private || (only != "" && k.Fingerprint != only) {
			continue
		}
		u, err := k.key.Unlock([]byte(passphrase))
		if err == nil {
			out = append(out, u)
		}
	}
	return out
}

func clearAll(keys []*crypto.Key) {
	for _, k := range keys {
		k.ClearPrivateParams()
	}
}

func ringOf(keys []*crypto.Key) (*crypto.KeyRing, error) {
	ring, err := crypto.NewKeyRing(nil)
	if err != nil {
		return nil, err
	}
	for _, k := range keys {
		if err := ring.AddKey(k); err != nil {
			return nil, err
		}
	}
	return ring, nil
}

func publicRing(keys []keyInfo) (*crypto.KeyRing, error) {
	var pubs []*crypto.Key
	for _, k := range keys {
		p, err := k.key.ToPublic()
		if err != nil {
			continue
		}
		pubs = append(pubs, p)
	}
	return ringOf(pubs)
}

func encrypt(data []byte, recipients []*crypto.Key, signer *crypto.Key, armor bool) ([]byte, error) {
	if len(recipients) == 0 {
		return nil, errors.New("choose at least one recipient")
	}
	ring, err := ringOf(recipients)
	if err != nil {
		return nil, err
	}
	b := pgp.Encryption().Recipients(ring)
	if signer != nil {
		b = b.SigningKey(signer)
	}
	h, err := b.New()
	if err != nil {
		return nil, err
	}
	defer h.ClearPrivateParams()
	msg, err := h.Encrypt(data)
	if err != nil {
		return nil, err
	}
	if armor {
		return msg.ArmorBytes()
	}
	return msg.Bytes(), nil
}

// signature is a verification outcome the UI can show.
type signature struct {
	State  string // none, good, bad, unknown
	Signer string
	When   time.Time
}

func fromResult(r *crypto.VerifyResult, all []keyInfo) signature {
	err := r.SignatureError()
	if err == nil {
		s := signature{State: "good", When: time.Unix(r.SignatureCreationTime(), 0)}
		if k := r.SignedByKey(); k != nil {
			s.Signer = signerName(k.GetFingerprint(), all)
		}
		return s
	}
	var sve *crypto.SignatureVerificationError
	if errors.As(err, &sve) {
		switch sve.Status {
		case constants.SIGNATURE_NOT_SIGNED:
			return signature{State: "none"}
		case constants.SIGNATURE_NO_VERIFIER:
			return signature{State: "unknown", Signer: "key ID " + strings.ToUpper(r.SignedByKeyIdHex())}
		}
	}
	return signature{State: "bad", Signer: strings.ToUpper(r.SignedByKeyIdHex())}
}

func signerName(fp string, all []keyInfo) string {
	for _, k := range all {
		if k.Fingerprint == fp {
			return k.Name() + " (" + k.Short() + ")"
		}
	}
	return fp
}

func decrypt(data []byte, own []*crypto.Key, all []keyInfo) ([]byte, string, signature, error) {
	if len(own) == 0 {
		return nil, "", signature{}, errors.New("the passphrase does not unlock any of your keys")
	}
	ring, err := ringOf(own)
	if err != nil {
		return nil, "", signature{}, err
	}
	verify, err := publicRing(all)
	if err != nil {
		return nil, "", signature{}, err
	}
	h, err := pgp.Decryption().DecryptionKeys(ring).VerificationKeys(verify).MaxDecompressedMessageSize(64 << 20).New()
	if err != nil {
		return nil, "", signature{}, err
	}
	res, err := h.Decrypt(data, crypto.Auto)
	if err != nil {
		return nil, "", signature{}, errors.New("the message could not be decrypted with your keys")
	}
	name := ""
	if md := res.Metadata(); md != nil {
		name = md.Filename()
	}
	return res.Bytes(), name, fromResult(&res.VerifyResult, all), nil
}

func signData(data []byte, key *crypto.Key, detached bool) ([]byte, error) {
	b := pgp.Sign().SigningKey(key)
	if detached {
		b = b.Detached()
	}
	h, err := b.New()
	if err != nil {
		return nil, err
	}
	defer h.ClearPrivateParams()
	if detached {
		return h.Sign(data, crypto.Armor)
	}
	return h.SignCleartext(data)
}

func verifyClear(text []byte, all []keyInfo) ([]byte, signature, error) {
	ring, err := publicRing(all)
	if err != nil {
		return nil, signature{}, err
	}
	h, err := pgp.Verify().VerificationKeys(ring).New()
	if err != nil {
		return nil, signature{}, err
	}
	res, err := h.VerifyCleartext(text)
	if err != nil {
		return nil, signature{}, errors.New("that is not a signed message")
	}
	return res.Cleartext(), fromResult(&res.VerifyResult, all), nil
}

func verifyDetached(data, sig []byte, all []keyInfo) (signature, error) {
	ring, err := publicRing(all)
	if err != nil {
		return signature{}, err
	}
	h, err := pgp.Verify().VerificationKeys(ring).New()
	if err != nil {
		return signature{}, err
	}
	res, err := h.VerifyDetached(data, sig, crypto.Auto)
	if err != nil {
		return signature{}, errors.New("the signature could not be read")
	}
	return fromResult(res, all), nil
}
