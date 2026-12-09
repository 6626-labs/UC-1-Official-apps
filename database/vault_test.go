package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"os"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
)

func init() { vault.KDF = vault.Params{Time: 1, MemoryKiB: 64, Threads: 1} }

const cookieName = "uc1_database_vault"

// unlockAs creates or opens the person's vault and returns the cookie header.
func unlockAs(t *testing.T, a *testApp, user, pass string) string {
	t.Helper()
	w := a.do(user, "POST", "/api/vault/create", map[string]string{"passphrase": pass})
	if w.Code != 200 {
		w = a.do(user, "POST", "/api/vault/unlock", map[string]string{"passphrase": pass})
	}
	if w.Code != 200 {
		t.Fatalf("unlock %s: %d %s", user, w.Code, w.Body.String())
	}
	for _, c := range w.Result().Cookies() {
		if c.Name == cookieName {
			return cookieName + "=" + c.Value
		}
	}
	t.Fatal("no session cookie")
	return ""
}

// withCookie is a JSON call with the vault cookie, decoding into into.
func withCookie(t *testing.T, a *testApp, cookie, user, method, path string, body any, into any) {
	t.Helper()
	w := a.do(user, method, path, body, "Cookie", cookie)
	if w.Code != 200 {
		t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
	}
	if into != nil {
		if err := json.Unmarshal(w.Body.Bytes(), into); err != nil {
			t.Fatal(err)
		}
	}
}

func sshPublicKeyAndPEM(t *testing.T) string {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(priv, "")
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(block))
}

func findVaultFile(t *testing.T, state string) string {
	t.Helper()
	p := findFile(t, state, "vault.json")
	if p == "" {
		t.Fatal("no vault file")
	}
	return p
}

func TestVaultLockedAndUnlocked(t *testing.T) {
	a := newTestApp(t)
	var st struct {
		Exists, Unlocked bool
	}
	a.json("owner", "GET", "/api/vault", nil, &st)
	if st.Exists || st.Unlocked {
		t.Fatalf("a new person has a vault: %+v", st)
	}
	if w := a.do("owner", "GET", "/api/connections", nil); w.Code != 423 {
		t.Fatalf("connections without a vault: %d", w.Code)
	}
	if w := a.do("owner", "POST", "/api/vault/create", map[string]string{"passphrase": "short"}); w.Code != 400 {
		t.Fatalf("short passphrase: %d", w.Code)
	}
	cookie := unlockAs(t, a, "owner", "long enough pass")
	if w := a.do("owner", "POST", "/api/vault/create", map[string]string{"passphrase": "long enough pass"}, "Cookie", cookie); w.Code != 409 {
		t.Fatalf("second create: %d", w.Code)
	}
	if w := a.do("owner", "GET", "/api/connections", nil, "Cookie", cookie); w.Code != 200 {
		t.Fatalf("unlocked list: %d", w.Code)
	}
	// Locking ends the session.
	a.do("owner", "POST", "/api/vault/lock", nil, "Cookie", cookie)
	if w := a.do("owner", "GET", "/api/connections", nil, "Cookie", cookie); w.Code != 423 {
		t.Fatalf("after lock: %d", w.Code)
	}
}

func TestWrongPassphraseIsThrottled(t *testing.T) {
	a := newTestApp(t)
	unlockAs(t, a, "owner", "long enough pass")
	if w := a.do("owner", "POST", "/api/vault/unlock", map[string]string{"passphrase": "wrong one here"}); w.Code != 403 {
		t.Fatalf("wrong passphrase: %d", w.Code)
	}
	if w := a.do("owner", "POST", "/api/vault/unlock", map[string]string{"passphrase": "wrong one here"}); w.Code != 429 {
		t.Fatalf("second try at once: %d", w.Code)
	}
	time.Sleep(2100 * time.Millisecond)
	if w := a.do("owner", "POST", "/api/vault/unlock", map[string]string{"passphrase": "long enough pass"}); w.Code != 200 {
		t.Fatalf("right passphrase after the wait: %d", w.Code)
	}
}

func TestSecretsNeverReturned(t *testing.T) {
	a := newTestApp(t)
	cookie := unlockAs(t, a, "owner", "long enough pass")
	const password = "pw-VERY-SECRET-123"
	key := sshPublicKeyAndPEM(t)
	req := map[string]any{
		"name": "shop", "engine": "postgres", "host": "db.example.net", "port": 5432,
		"database": "shop", "user": "app", "tls": "verify-full", "production": true,
		"password": password,
		"ssh":      map[string]any{"host": "bastion.example.net", "user": "tunnel", "key": key, "password": "ssh-SECRET-456"},
	}
	w := a.do("owner", "POST", "/api/connections", req, "Cookie", cookie)
	if w.Code != 200 {
		t.Fatalf("create: %d %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if strings.Contains(body, password) || strings.Contains(body, "ssh-SECRET-456") || strings.Contains(body, "PRIVATE KEY") {
		t.Fatalf("a secret came back: %s", body)
	}
	if !strings.Contains(body, `"hasPassword":true`) {
		t.Fatalf("the page is not told a password is stored: %s", body)
	}
	list := a.do("owner", "GET", "/api/connections", nil, "Cookie", cookie).Body.String()
	if strings.Contains(list, password) || strings.Contains(list, "PRIVATE KEY") {
		t.Fatalf("a secret came back in the list: %s", list)
	}
	// On disk the vault is sealed, so nothing reads without the passphrase.
	raw, err := os.ReadFile(findVaultFile(t, a.state))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), password) || strings.Contains(string(raw), "PRIVATE KEY") {
		t.Fatal("the vault file holds a secret in clear")
	}
	// Library lists the name only.
	lib := a.do("owner", "GET", "/api/library", nil).Body.String()
	if !strings.Contains(lib, `"kind":"server"`) || strings.Contains(lib, password) {
		t.Fatalf("library: %s", lib)
	}
}

func TestConnectionValidationAndEdits(t *testing.T) {
	a := newTestApp(t)
	cookie := unlockAs(t, a, "owner", "long enough pass")
	base := func() map[string]any {
		return map[string]any{"name": "one", "engine": "postgres", "host": "db.example.net", "database": "shop", "user": "app", "password": "pw"}
	}
	bad := map[string]func(m map[string]any){
		"unknown engine": func(m map[string]any) { m["engine"] = "oracle" },
		"port too high":  func(m map[string]any) { m["port"] = 70000 },
		"host with path": func(m map[string]any) { m["host"] = "db.example.net/evil" },
		"empty database": func(m map[string]any) { m["database"] = "" },
		"unknown tls":    func(m map[string]any) { m["tls"] = "anything" },
		"bad CA":         func(m map[string]any) { m["ca"] = "not a certificate" },
		"bad ssh key": func(m map[string]any) {
			m["ssh"] = map[string]any{"host": "bastion.example.net", "user": "t", "key": "-----BEGIN OPENSSH PRIVATE KEY-----\nnope\n-----END OPENSSH PRIVATE KEY-----"}
		},
		"bad host key": func(m map[string]any) {
			m["ssh"] = map[string]any{"host": "bastion.example.net", "user": "t", "hostKey": "MD5:abc"}
		},
	}
	for name, mutate := range bad {
		m := base()
		mutate(m)
		if w := a.do("owner", "POST", "/api/connections", m, "Cookie", cookie); w.Code != 400 {
			t.Errorf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
	// Port 0 means the engine's default port.
	var c connView
	m := base()
	m["port"] = 0
	withCookie(t, a, cookie, "owner", "POST", "/api/connections", m, &c)
	if c.Port != 5432 {
		t.Fatalf("default port: %d", c.Port)
	}
	// An edit that leaves the password out keeps it; an empty one clears it.
	edit := map[string]any{"name": "renamed", "engine": "postgres", "host": "db2.example.net", "database": "shop", "user": "app"}
	var e connView
	withCookie(t, a, cookie, "owner", "PUT", "/api/connections/"+c.ID, edit, &e)
	if !e.HasPassword || e.Host != "db2.example.net" {
		t.Fatalf("edit lost the password or the host: %+v", e)
	}
	edit["password"] = ""
	withCookie(t, a, cookie, "owner", "PUT", "/api/connections/"+c.ID, edit, &e)
	if e.HasPassword {
		t.Fatal("an empty password did not clear the stored one")
	}
	// The library name follows the connection.
	var lib struct {
		Items []item `json:"items"`
	}
	a.json("owner", "GET", "/api/library", nil, &lib)
	found := false
	for _, it := range lib.Items {
		if it.ID == c.ID && it.Name == "renamed" && it.Kind == "server" {
			found = true
		}
	}
	if !found {
		t.Fatalf("library did not follow the rename: %+v", lib.Items)
	}
	// A server item cannot go to Recently deleted from the library.
	if w := a.do("owner", "PATCH", "/api/library/items/"+c.ID, map[string]bool{"deleted": true}); w.Code != 409 {
		t.Fatalf("library trash of a server item: %d %s", w.Code, w.Body.String())
	}
	// Deleting the connection removes it from the vault and the library.
	if w := a.do("owner", "DELETE", "/api/connections/"+c.ID, nil, "Cookie", cookie); w.Code != 204 {
		t.Fatalf("delete: %d %s", w.Code, w.Body.String())
	}
	a.json("owner", "GET", "/api/library", nil, &lib)
	for _, it := range lib.Items {
		if it.ID == c.ID {
			t.Fatal("the deleted connection is still in the library")
		}
	}
}

func TestOtherPeopleCannotUseTheVault(t *testing.T) {
	a := newTestApp(t)
	cookie := unlockAs(t, a, "owner", "long enough pass")
	var c connView
	withCookie(t, a, cookie, "owner", "POST", "/api/connections", map[string]any{"name": "mine", "engine": "mysql", "host": "db.example.net", "database": "shop", "user": "app"}, &c)
	// Mallory has a cookie from the owner's browser: it opens nothing of hers.
	if w := a.do("mallory", "GET", "/api/connections", nil, "Cookie", cookie); w.Code != 423 {
		t.Fatalf("mallory reads the owner's connections: %d %s", w.Code, w.Body.String())
	}
	if w := a.do("mallory", "PUT", "/api/connections/"+c.ID, map[string]any{"name": "x", "engine": "mysql", "host": "h.example.net", "database": "d", "user": "u"}, "Cookie", cookie); w.Code == 200 {
		t.Fatal("mallory changed the owner's connection")
	}
}
