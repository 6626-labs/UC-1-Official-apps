package vault

import (
	"crypto/rand"

	"golang.org/x/crypto/chacha20poly1305"
)

// blobAAD binds sealed blobs (for example photos) to their own use, so a
// blob can never be passed off as a vault file or the other way round.
const blobAAD = "uc1-vault-blob-v1"

// SealBlob encrypts one blob with key (XChaCha20-Poly1305). The result is
// the random nonce followed by the ciphertext and is stored as it is.
func SealBlob(key, plain []byte) ([]byte, error) {
	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return aead.Seal(nonce, nonce, plain, []byte(blobAAD)), nil
}

// OpenBlob decrypts a blob made by SealBlob. A wrong key or a changed blob
// returns ErrDamaged.
func OpenBlob(key, raw []byte) ([]byte, error) {
	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		return nil, err
	}
	n := aead.NonceSize()
	if len(raw) < n {
		return nil, ErrDamaged
	}
	plain, err := aead.Open(nil, raw[:n], raw[n:], []byte(blobAAD))
	if err != nil {
		return nil, ErrDamaged
	}
	return plain, nil
}
