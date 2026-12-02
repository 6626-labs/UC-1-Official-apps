package vault

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func init() { KDF = Params{Time: 1, MemoryKiB: 64, Threads: 1} }

func TestRoundTrip(t *testing.T) {
	s := Store{Path: filepath.Join(t.TempDir(), "v.json")}
	if s.Exists() {
		t.Fatal("exists before create")
	}
	if _, err := s.Create("short", []string{}); err == nil {
		t.Fatal("short passphrase accepted")
	}
	key, err := s.Create("correct horse", []string{})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Save(key, []string{"a", "b"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Unlock("wrong horse!"); err != ErrWrongPassphrase {
		t.Fatalf("wrong passphrase: %v", err)
	}
	k2, err := s.Unlock("correct horse")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	if err := s.Load(k2, &got); err != nil || len(got) != 2 || got[1] != "b" {
		t.Fatalf("load %v %v", got, err)
	}
}

func TestSessionIdle(t *testing.T) {
	s := &Sessions{Cookie: "c", Path: "/", Idle: 20 * time.Millisecond}
	rec := httptest.NewRecorder()
	s.Start(rec, []byte{1, 2, 3})
	req := &http.Request{Header: http.Header{"Cookie": rec.Header()["Set-Cookie"]}}
	if _, ok := s.Key(req); !ok {
		t.Fatal("session missing")
	}
	time.Sleep(30 * time.Millisecond)
	if _, ok := s.Key(req); ok {
		t.Fatal("idle session still open")
	}
}
