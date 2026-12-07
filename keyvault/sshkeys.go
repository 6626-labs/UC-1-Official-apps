package main

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"strings"

	"golang.org/x/crypto/ssh"
)

// maxKeyPEM caps an imported private key file. A 16384-bit RSA key in PEM
// is about 13 KB.
const maxKeyPEM = 32 << 10

var errNeedPassphrase = errors.New("passphrase needed")
var errWrongKeyPassphrase = errors.New("wrong key passphrase")

// generateKey makes a new private key of kind ed25519, ecdsa (P-256),
// rsa3072 or rsa4096.
func generateKey(kind string) (crypto.PrivateKey, error) {
	switch kind {
	case "ed25519":
		_, priv, err := ed25519.GenerateKey(rand.Reader)
		return priv, err
	case "ecdsa":
		return ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	case "rsa3072":
		return rsa.GenerateKey(rand.Reader, 3072)
	case "rsa4096":
		return rsa.GenerateKey(rand.Reader, 4096)
	}
	return nil, inputError("Pick Ed25519, ECDSA or RSA as the key type.")
}

// parsePrivateKey reads an OpenSSH or PEM (PKCS#1, PKCS#8, SEC1) private
// key, decrypting it with passphrase when it is protected. It returns the
// key and, for unencrypted OpenSSH keys, the comment stored in the file.
func parsePrivateKey(pemText, passphrase string) (crypto.PrivateKey, string, error) {
	raw := []byte(strings.TrimSpace(pemText))
	if len(raw) == 0 {
		return nil, "", inputError("Paste a private key or choose a key file.")
	}
	if len(raw) > maxKeyPEM {
		return nil, "", inputError("That file is too large to be a private key.")
	}
	if !bytes.Contains(raw, []byte("PRIVATE KEY-----")) {
		if bytes.HasPrefix(raw, []byte("ssh-")) || bytes.HasPrefix(raw, []byte("ecdsa-")) {
			return nil, "", inputError("That is a public key. Import the private key (the file without .pub).")
		}
		return nil, "", inputError("That is not a private key. Paste the whole file, from -----BEGIN to -----END.")
	}
	key, err := ssh.ParseRawPrivateKey(raw)
	var missing *ssh.PassphraseMissingError
	if errors.As(err, &missing) {
		if passphrase == "" {
			return nil, "", errNeedPassphrase
		}
		key, err = ssh.ParseRawPrivateKeyWithPassphrase(raw, []byte(passphrase))
		if err != nil {
			if errors.Is(err, x509.IncorrectPasswordError) {
				return nil, "", errWrongKeyPassphrase
			}
			return nil, "", inputError("The key could not be decrypted. Check that the whole file was pasted.")
		}
		return normalizeKey(key)
	}
	if err != nil {
		return nil, "", inputError("The key could not be read. Key Vault imports Ed25519, ECDSA and RSA keys in OpenSSH or PEM format.")
	}
	k, _, err := normalizeKey(key)
	return k, opensshComment(raw), err
}

// normalizeKey checks the key type is one Key Vault keeps.
func normalizeKey(key any) (crypto.PrivateKey, string, error) {
	switch k := key.(type) {
	case *ed25519.PrivateKey:
		return *k, "", nil
	case ed25519.PrivateKey:
		return k, "", nil
	case *ecdsa.PrivateKey:
		return k, "", nil
	case *rsa.PrivateKey:
		if k.N.BitLen() < 2048 {
			return nil, "", inputError("That RSA key is shorter than 2048 bits, which is no longer safe. Generate a new key instead.")
		}
		return k, "", nil
	}
	return nil, "", inputError("That key type is not supported. Key Vault keeps Ed25519, ECDSA and RSA keys.")
}

// describeKey fills an sshKey from a private key.
func describeKey(key crypto.PrivateKey, comment string) (*sshKey, error) {
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		return nil, inputError("That key could not be used: " + err.Error())
	}
	block, err := ssh.MarshalPrivateKey(key, comment)
	if err != nil {
		return nil, err
	}
	pub := signer.PublicKey()
	k := &sshKey{
		Private:     string(pem.EncodeToMemory(block)),
		Public:      strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
		Fingerprint: ssh.FingerprintSHA256(pub),
		Comment:     comment,
	}
	switch kk := key.(type) {
	case ed25519.PrivateKey:
		k.Type, k.Bits = "ed25519", 256
	case *ecdsa.PrivateKey:
		k.Type, k.Bits = "ecdsa", kk.Curve.Params().BitSize
	case *rsa.PrivateKey:
		k.Type, k.Bits = "rsa", kk.N.BitLen()
	}
	return k, nil
}

// exportPrivate returns the stored key as an OpenSSH file, encrypted with
// passphrase unless it is empty.
func exportPrivate(k *sshKey, passphrase string) ([]byte, error) {
	key, err := ssh.ParseRawPrivateKey([]byte(k.Private))
	if err != nil {
		return nil, err
	}
	if p, ok := key.(*ed25519.PrivateKey); ok {
		key = *p
	}
	var block *pem.Block
	if passphrase == "" {
		block, err = ssh.MarshalPrivateKey(key, k.Comment)
	} else {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(key, k.Comment, []byte(passphrase))
	}
	if err != nil {
		return nil, err
	}
	return pem.EncodeToMemory(block), nil
}

// authorizedLine is the public key with its comment, as authorized_keys and
// .pub files hold it.
func (k *sshKey) authorizedLine() string {
	if k.Comment == "" {
		return k.Public
	}
	return k.Public + " " + k.Comment
}

// opensshComment reads the comment of an unencrypted OpenSSH private key.
// Every field of the private section is an SSH string (mpints too), so the
// comment is the string after a fixed number of key fields.
func opensshComment(raw []byte) string {
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "OPENSSH PRIVATE KEY" {
		return ""
	}
	b := block.Bytes
	const magic = "openssh-key-v1\x00"
	if !bytes.HasPrefix(b, []byte(magic)) {
		return ""
	}
	b = b[len(magic):]
	var cipher, kdf []byte
	var ok bool
	if cipher, b, ok = sshString(b); !ok {
		return ""
	}
	if kdf, b, ok = sshString(b); !ok || string(cipher) != "none" || string(kdf) != "none" {
		return ""
	}
	if _, b, ok = sshString(b); !ok { // kdf options
		return ""
	}
	if len(b) < 4 || binary.BigEndian.Uint32(b) != 1 {
		return ""
	}
	b = b[4:]
	if _, b, ok = sshString(b); !ok { // public key
		return ""
	}
	priv, _, ok := sshString(b)
	if !ok || len(priv) < 8 {
		return ""
	}
	priv = priv[8:] // two check integers
	typ, priv, ok := sshString(priv)
	if !ok {
		return ""
	}
	skip := map[string]int{"ssh-ed25519": 2, "ssh-rsa": 6, "ecdsa-sha2-nistp256": 3, "ecdsa-sha2-nistp384": 3, "ecdsa-sha2-nistp521": 3}[string(typ)]
	if skip == 0 {
		return ""
	}
	for i := 0; i < skip; i++ {
		if _, priv, ok = sshString(priv); !ok {
			return ""
		}
	}
	comment, _, ok := sshString(priv)
	if !ok {
		return ""
	}
	return clip(oneLine(string(comment)), 200)
}

func sshString(b []byte) ([]byte, []byte, bool) {
	if len(b) < 4 {
		return nil, b, false
	}
	n := binary.BigEndian.Uint32(b)
	if uint64(n) > uint64(len(b)-4) {
		return nil, b, false
	}
	return b[4 : 4+n], b[4+n:], true
}
