// Package vault keeps an app's secrets as one encrypted file and holds the
// unlocked key in memory for a browser session with an idle timeout.
//
// Argon2id turns the passphrase into a key (sized so a 512 MB device can
// unlock in about a second) and the whole data set is sealed with
// XChaCha20-Poly1305. The passphrase and the key are never written.
package vault

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/chacha20poly1305"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// KDF is the Argon2id cost for new vaults. Tests lower it.
var KDF = Params{Time: 2, MemoryKiB: 32 * 1024, Threads: 1}

// Params are Argon2id parameters, stored with each vault so they can rise
// later without breaking old files.
type Params struct {
	Time      uint32 `json:"time"`
	MemoryKiB uint32 `json:"memoryKiB"`
	Threads   uint8  `json:"threads"`
}

// ErrWrongPassphrase is returned when the passphrase does not open the vault.
var ErrWrongPassphrase = errors.New("wrong passphrase")

// ErrDamaged is returned when the vault file cannot be parsed or verified.
var ErrDamaged = errors.New("vault file is damaged")

const aad = "uc1-vault-v1"

type file struct {
	Version int    `json:"version"`
	Salt    string `json:"salt"`
	Params
	Box string `json:"box"`
}

// Store is one vault file.
type Store struct{ Path string }

// Exists reports whether the vault has been created.
func (s Store) Exists() bool {
	info, err := os.Stat(s.Path)
	return err == nil && info.Size() > 0
}

// Create makes a new vault holding empty, sealed with passphrase, and
// returns the key.
func (s Store) Create(passphrase string, empty any) ([]byte, error) {
	if len(passphrase) < 8 {
		return nil, errors.New("the passphrase must be at least 8 characters")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	key := derive(passphrase, salt, KDF)
	f := file{Version: 1, Salt: base64.StdEncoding.EncodeToString(salt), Params: KDF}
	if err := s.write(f, key, empty); err != nil {
		Zero(key)
		return nil, err
	}
	return key, nil
}

// Unlock derives the key from passphrase and proves it opens the vault.
func (s Store) Unlock(passphrase string) ([]byte, error) {
	f, err := s.read()
	if err != nil {
		return nil, err
	}
	salt, err := base64.StdEncoding.DecodeString(f.Salt)
	if err != nil {
		return nil, ErrDamaged
	}
	key := derive(passphrase, salt, f.Params)
	if _, err := open(key, f.Box); err != nil {
		Zero(key)
		return nil, ErrWrongPassphrase
	}
	return key, nil
}

// Load decrypts the vault into v.
func (s Store) Load(key []byte, v any) error {
	f, err := s.read()
	if err != nil {
		return err
	}
	plain, err := open(key, f.Box)
	if err != nil {
		return ErrDamaged
	}
	defer Zero(plain)
	if json.Unmarshal(plain, v) != nil {
		return ErrDamaged
	}
	return nil
}

// Save seals v into the vault, keeping its salt and parameters.
func (s Store) Save(key []byte, v any) error {
	f, err := s.read()
	if err != nil {
		return err
	}
	return s.write(f, key, v)
}

// Erase deletes the vault file.
func (s Store) Erase() error {
	err := os.Remove(s.Path)
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

func (s Store) read() (file, error) {
	raw, err := os.ReadFile(s.Path)
	if err != nil {
		return file{}, err
	}
	var f file
	if json.Unmarshal(raw, &f) != nil || f.Version != 1 || f.Box == "" {
		return file{}, ErrDamaged
	}
	return f, nil
}

func (s Store) write(f file, key []byte, v any) error {
	plain, err := json.Marshal(v)
	if err != nil {
		return err
	}
	defer Zero(plain)
	box, err := seal(key, plain)
	if err != nil {
		return err
	}
	f.Box = box
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	return web.AtomicWrite(s.Path, raw, 0o600)
}

func derive(pass string, salt []byte, p Params) []byte {
	threads := p.Threads
	if threads == 0 {
		threads = 1
	}
	return argon2.IDKey([]byte(pass), salt, p.Time, p.MemoryKiB, threads, 32)
}

func seal(key, plain []byte) (string, error) {
	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(aead.Seal(nonce, nonce, plain, []byte(aad))), nil
}

func open(key []byte, box string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(box)
	if err != nil {
		return nil, err
	}
	aead, err := chacha20poly1305.NewX(key)
	if err != nil {
		return nil, err
	}
	if len(raw) < aead.NonceSize() {
		return nil, ErrDamaged
	}
	return aead.Open(nil, raw[:aead.NonceSize()], raw[aead.NonceSize():], []byte(aad))
}

// Zero overwrites b.
func Zero(b []byte) {
	for i := range b {
		b[i] = 0
	}
}
