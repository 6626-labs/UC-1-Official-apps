package vault

import (
	"bytes"
	"testing"
)

func TestBlobRoundTrip(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	sealed, err := SealBlob(key, []byte("photo bytes"))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := OpenBlob(key, sealed)
	if err != nil || string(plain) != "photo bytes" {
		t.Fatalf("open: %q %v", plain, err)
	}
	if _, err := OpenBlob(bytes.Repeat([]byte{8}, 32), sealed); err != ErrDamaged {
		t.Fatalf("wrong key: %v", err)
	}
	if _, err := OpenBlob(key, sealed[:4]); err != ErrDamaged {
		t.Fatalf("short blob: %v", err)
	}
}
