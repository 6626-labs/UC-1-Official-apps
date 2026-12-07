package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
)

func init() { vault.KDF = vault.Params{Time: 1, MemoryKiB: 64, Threads: 1} }

const pass = "correct horse battery"

type client struct {
	t   *testing.T
	a   *app
	h   http.Handler
	jar map[string]*http.Cookie
}

func newClient(t *testing.T, dir string) *client {
	t.Helper()
	a, err := newApp(dir, "/")
	if err != nil {
		t.Fatal(err)
	}
	return &client{t: t, a: a, h: a.handler(), jar: map[string]*http.Cookie{}}
}

func (c *client) send(req *http.Request) *httptest.ResponseRecorder {
	for _, ck := range c.jar {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	for _, ck := range rec.Result().Cookies() {
		if ck.MaxAge < 0 {
			delete(c.jar, ck.Name)
		} else {
			c.jar[ck.Name] = ck
		}
	}
	return rec
}

func (c *client) form(target string, v url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", target, strings.NewReader(v.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	return c.send(req)
}

func (c *client) json(method, target string, body any) (*httptest.ResponseRecorder, map[string]any) {
	var r io.Reader = http.NoBody
	if body != nil {
		raw, _ := json.Marshal(body)
		r = strings.NewReader(string(raw))
	}
	req := httptest.NewRequest(method, target, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := c.send(req)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func (c *client) must(method, target string, body any, want int) map[string]any {
	c.t.Helper()
	rec, out := c.json(method, target, body)
	if rec.Code != want {
		c.t.Fatalf("%s %s = %d, want %d: %s", method, target, rec.Code, want, rec.Body.String())
	}
	return out
}

func setup(t *testing.T) *client {
	t.Helper()
	c := newClient(t, t.TempDir())
	if rec := c.form("/setup", url.Values{"passphrase": {pass}, "confirm": {pass}}); rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "./" {
		t.Fatalf("setup: %d %s", rec.Code, rec.Header().Get("Location"))
	}
	return c
}

func str(v any) string { s, _ := v.(string); return s }

func TestPagesAndHeaders(t *testing.T) {
	c := newClient(t, t.TempDir())
	rec := c.send(httptest.NewRequest("GET", "/", nil))
	if !strings.Contains(rec.Body.String(), "Set up Key Vault") {
		t.Fatal("no setup page")
	}
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'self'") || strings.Contains(csp, "unsafe-eval") {
		t.Fatalf("csp %q", csp)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("page is cacheable")
	}
	if rec := c.form("/setup", url.Values{"passphrase": {"short"}, "confirm": {"short"}}); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("short passphrase accepted: %d", rec.Code)
	}
	c.form("/setup", url.Values{"passphrase": {pass}, "confirm": {pass}})
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("X-Platform-Username", "owner")
	rec = c.send(req)
	body := rec.Body.String()
	if !strings.Contains(body, `src="app.js?v=`+c.a.js.hash+`"`) || !strings.Contains(body, `data-user="owner"`) {
		t.Fatal("app page does not load the hashed script")
	}
	// Relative URLs only.
	for _, bad := range []string{`href="/`, `src="/`, `action="/`} {
		if strings.Contains(strings.ReplaceAll(body, `href="/" target="_top"`, ""), bad) {
			t.Fatalf("absolute URL %s in page", bad)
		}
	}
	rec = c.send(httptest.NewRequest("GET", "/app.js?v=x", nil))
	if !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") || !strings.Contains(rec.Body.String(), "parseDotenv") {
		t.Fatal("bundle not served as an immutable asset")
	}
	req = httptest.NewRequest("GET", "/app.css", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	if rec = c.send(req); rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatal("css not gzipped")
	}
	// Inside the dashboard the page is marked for the shared style.
	req = httptest.NewRequest("GET", "/", nil)
	req.Header.Set("Sec-Fetch-Dest", "iframe")
	if rec = c.send(req); !strings.Contains(rec.Body.String(), "<body data-embed") {
		t.Fatal("not marked as embedded")
	}
}

func TestSecretsFlow(t *testing.T) {
	c := setup(t)
	secret := "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
	out := c.must("POST", "/api/items", map[string]any{
		"name": "Deploy bot", "provider": "aws", "project": "shop", "environment": "production", "tags": []string{"CI", "#ci", "deploy"}, "expires": "2027-01-15",
		"fields": []map[string]any{
			{"label": "Access key ID", "value": "AKIAIOSFODNN7EXAMPLE", "envVar": "AWS_ACCESS_KEY_ID", "secret": false, "keep": -1},
			{"label": "Secret access key", "value": secret, "envVar": "AWS_SECRET_ACCESS_KEY", "secret": true, "keep": -1},
		},
	}, http.StatusCreated)
	item := out["item"].(map[string]any)
	id := str(item["id"])
	if tags := item["tags"].([]any); len(tags) != 2 || tags[0] != "ci" {
		t.Fatalf("tags not cleaned: %v", tags)
	}

	// The state never carries the secret, only plain values.
	rec, _ := c.json("GET", "/api/state", nil)
	if strings.Contains(rec.Body.String(), secret) || !strings.Contains(rec.Body.String(), "AKIAIOSFODNN7EXAMPLE") {
		t.Fatalf("state leaks or hides wrongly: %s", rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("state cacheable")
	}
	// The page itself holds no item data.
	if page := c.send(httptest.NewRequest("GET", "/", nil)).Body.String(); strings.Contains(page, "Deploy bot") {
		t.Fatal("item in page HTML")
	}

	// Reveal and copy hand out the value and are logged.
	v := c.must("POST", "/api/items/"+id+"/value", map[string]any{"field": 1, "purpose": "reveal"}, http.StatusOK)
	if v["value"] != secret {
		t.Fatalf("reveal = %v", v)
	}
	c.must("POST", "/api/items/"+id+"/value", map[string]any{"field": 1, "purpose": "copy"}, http.StatusOK)
	act := c.must("GET", "/api/activity", nil, http.StatusOK)
	entries := act["entries"].([]any)
	if len(entries) < 3 || entries[0].(map[string]any)["action"] != "copied" || entries[1].(map[string]any)["action"] != "revealed" {
		t.Fatalf("activity %v", entries)
	}
	if strings.Contains(c.must("GET", "/api/activity", nil, http.StatusOK)["entries"].([]any)[0].(map[string]any)["detail"].(string), secret) {
		t.Fatal("activity holds the secret")
	}

	// Editing without a value keeps the stored secret.
	c.must("PUT", "/api/items/"+id, map[string]any{
		"name": "Deploy bot 2", "provider": "aws", "project": "shop", "environment": "staging",
		"fields": []map[string]any{
			{"label": "Access key ID", "value": "AKIAIOSFODNN7EXAMPLE", "envVar": "AWS_ACCESS_KEY_ID", "secret": false, "keep": 0},
			{"label": "Secret access key", "envVar": "AWS_SECRET_ACCESS_KEY", "secret": true, "keep": 1},
			{"label": "Region", "value": "eu-west-1", "envVar": "AWS_REGION", "secret": false, "keep": -1},
		},
	}, http.StatusOK)
	v = c.must("POST", "/api/items/"+id+"/value", map[string]any{"field": 1, "purpose": "reveal"}, http.StatusOK)
	if v["value"] != secret {
		t.Fatal("edit lost the secret")
	}

	// Bad input is refused with a sentence.
	_, bad := c.json("POST", "/api/items", map[string]any{"name": "x", "fields": []map[string]any{{"label": "k", "value": "v", "envVar": "1BAD", "keep": -1}}})
	if !strings.Contains(str(bad["error"]), "environment variable") {
		t.Fatalf("bad env var: %v", bad)
	}
	_, bad = c.json("POST", "/api/items", map[string]any{"name": "x", "environment": "prod", "fields": []map[string]any{{"value": "v", "keep": -1}}})
	if bad["error"] == nil {
		t.Fatal("bad environment accepted")
	}

	// Favourite, then delete.
	fav := c.must("POST", "/api/items/"+id+"/favourite", map[string]any{"favourite": true}, http.StatusOK)
	if fav["item"].(map[string]any)["favourite"] != true {
		t.Fatal("favourite")
	}
	c.must("DELETE", "/api/items/"+id, nil, http.StatusNoContent)
	if items := c.must("GET", "/api/state", nil, http.StatusOK)["items"].([]any); len(items) != 0 {
		t.Fatal("not deleted")
	}
}

func TestWritesNeedJSONAndSameSite(t *testing.T) {
	c := setup(t)
	req := httptest.NewRequest("POST", "/api/items", strings.NewReader(`name=x`))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if rec := c.send(req); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("form post to API = %d", rec.Code)
	}
	req = httptest.NewRequest("POST", "/api/items", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	if rec := c.send(req); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site write = %d", rec.Code)
	}
	req = httptest.NewRequest("POST", "/erase", strings.NewReader(`confirm=ERASE`))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Sec-Fetch-Site", "same-site")
	if rec := c.send(req); rec.Code != http.StatusForbidden || !c.a.store.Exists() {
		t.Fatal("same-site erase allowed")
	}
}

func TestLockUnlockAndRestart(t *testing.T) {
	dir := t.TempDir()
	c := newClient(t, dir)
	c.form("/setup", url.Values{"passphrase": {pass}, "confirm": {pass}})
	c.must("POST", "/api/items", map[string]any{"name": "Key", "provider": "openai", "fields": []map[string]any{{"label": "API key", "value": "sk-proj-abc", "secret": true, "keep": -1}}}, http.StatusCreated)
	c.must("POST", "/api/lock", map[string]any{}, http.StatusNoContent)
	if rec, _ := c.json("GET", "/api/state", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("locked state = %d", rec.Code)
	}
	if rec := c.form("/unlock", url.Values{"passphrase": {"wrong passphrase"}}); !strings.Contains(rec.Body.String(), "does not open") {
		t.Fatal("wrong passphrase accepted")
	}
	// A second app over the same folder (a restart) reads the vault; a
	// leftover temporary file from a power cut is removed.
	if err := os.WriteFile(filepath.Join(dir, "vault.json.tmp"), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	c2 := newClient(t, dir)
	if _, err := os.Stat(filepath.Join(dir, "vault.json.tmp")); !os.IsNotExist(err) {
		t.Fatal("leftover .tmp kept")
	}
	if rec := c2.form("/unlock", url.Values{"passphrase": {pass}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("unlock after restart = %d %s", rec.Code, rec.Body.String())
	}
	items := c2.must("GET", "/api/state", nil, http.StatusOK)["items"].([]any)
	if len(items) != 1 {
		t.Fatal("item lost across restart")
	}
}

func TestSettingsAutoLock(t *testing.T) {
	c := setup(t)
	if c.a.currentSessions().Idle != 10*time.Minute {
		t.Fatal("default idle")
	}
	c.must("PUT", "/api/settings", map[string]any{"autoLockMinutes": 3}, http.StatusOK)
	if c.a.currentSessions().Idle != 3*time.Minute {
		t.Fatal("setting not applied")
	}
	// This browser moved to the new table and stays unlocked.
	c.must("GET", "/api/state", nil, http.StatusOK)
	c.must("PUT", "/api/settings", map[string]any{"autoLockMinutes": 0}, http.StatusUnprocessableEntity)
	// A fresh start learns the setting at unlock.
	c2 := newClient(t, filepath.Dir(c.a.store.Path))
	c2.form("/unlock", url.Values{"passphrase": {pass}})
	if c2.a.currentSessions().Idle != 3*time.Minute {
		t.Fatal("setting not read at unlock")
	}
}

func TestSSHKeys(t *testing.T) {
	c := setup(t)
	types := []string{"ed25519", "ecdsa", "rsa3072"}
	if !testing.Short() {
		types = append(types, "rsa4096")
	}
	for _, typ := range types {
		out := c.must("POST", "/api/ssh/generate", map[string]any{"name": "Key " + typ, "type": typ, "comment": "me@laptop"}, http.StatusCreated)
		it := out["item"].(map[string]any)
		k := it["ssh"].(map[string]any)
		pub, comment, _, _, err := ssh.ParseAuthorizedKey([]byte(str(k["public"]) + " " + str(k["comment"])))
		if err != nil || comment != "me@laptop" {
			t.Fatalf("%s public key: %v", typ, err)
		}
		if ssh.FingerprintSHA256(pub) != k["fingerprint"] {
			t.Fatalf("%s fingerprint mismatch", typ)
		}
		if strings.Contains(c.must("GET", "/api/state", nil, http.StatusOK)["items"].([]any)[0].(map[string]any)["ssh"].(map[string]any)["public"].(string), "PRIVATE") {
			t.Fatal("private key in state")
		}
		if typ != "ed25519" {
			continue
		}
		id := str(it["id"])
		// Export needs the vault passphrase.
		_, bad := c.json("POST", "/api/items/"+id+"/private", map[string]any{"vaultPassphrase": "nope nope", "passphrase": "file pass 123"})
		if !strings.Contains(str(bad["error"]), "not the vault passphrase") {
			t.Fatalf("export without passphrase: %v", bad)
		}
		time.Sleep(2100 * time.Millisecond) // the throttle after a failure
		exp := c.must("POST", "/api/items/"+id+"/private", map[string]any{"vaultPassphrase": pass, "passphrase": "file pass 123"}, http.StatusOK)
		if _, err := ssh.ParseRawPrivateKey([]byte(str(exp["content"]))); err == nil {
			t.Fatal("encrypted export opens without passphrase")
		}
		key, err := ssh.ParseRawPrivateKeyWithPassphrase([]byte(str(exp["content"])), []byte("file pass 123"))
		if err != nil {
			t.Fatal(err)
		}
		signer, _ := ssh.NewSignerFromKey(key)
		if ssh.FingerprintSHA256(signer.PublicKey()) != k["fingerprint"] {
			t.Fatal("exported a different key")
		}
		if exp["filename"] != "id_ed25519_key_ed25519" {
			t.Fatalf("file name %v", exp["filename"])
		}
		plain := c.must("POST", "/api/items/"+id+"/private", map[string]any{"vaultPassphrase": pass, "plain": true}, http.StatusOK)
		if _, err := ssh.ParseRawPrivateKey([]byte(str(plain["content"]))); err != nil {
			t.Fatal("plain export unreadable")
		}
		// Copying an SSH key gives the public line only.
		v := c.must("POST", "/api/items/"+id+"/value", map[string]any{"field": 0, "purpose": "copy"}, http.StatusOK)
		if !strings.HasPrefix(str(v["value"]), "ssh-ed25519 ") {
			t.Fatal("copy of SSH key")
		}
		c.must("POST", "/api/items/"+id+"/value", map[string]any{"field": 0, "purpose": "reveal"}, http.StatusUnprocessableEntity)
	}
	c.must("POST", "/api/ssh/generate", map[string]any{"name": "x", "type": "dsa"}, http.StatusUnprocessableEntity)
}

func TestImportKey(t *testing.T) {
	c := setup(t)
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	block, _ := ssh.MarshalPrivateKeyWithPassphrase(priv, "laptop@home", []byte("old key pass"))
	enc := string(pem.EncodeToMemory(block))
	_, out := c.json("POST", "/api/ssh/import", map[string]any{"name": "Old", "pem": enc})
	if out["needPassphrase"] != true {
		t.Fatalf("no passphrase prompt: %v", out)
	}
	_, out = c.json("POST", "/api/ssh/import", map[string]any{"name": "Old", "pem": enc, "passphrase": "wrong"})
	if out["needPassphrase"] != true || !strings.Contains(str(out["error"]), "does not decrypt") {
		t.Fatalf("wrong key passphrase: %v", out)
	}
	ok := c.must("POST", "/api/ssh/import", map[string]any{"name": "Old", "pem": enc, "passphrase": "old key pass", "comment": "laptop@home"}, http.StatusCreated)
	if ok["item"].(map[string]any)["ssh"].(map[string]any)["type"] != "ed25519" {
		t.Fatal("type")
	}
	// The same key again is refused.
	c.must("POST", "/api/ssh/import", map[string]any{"name": "Again", "pem": enc, "passphrase": "old key pass"}, http.StatusConflict)
	// A public key is explained.
	_, out = c.json("POST", "/api/ssh/import", map[string]any{"name": "Pub", "pem": "ssh-ed25519 AAAA me"})
	if !strings.Contains(str(out["error"]), "public key") {
		t.Fatalf("public key: %v", out)
	}
}

func TestOpenSSHComment(t *testing.T) {
	for _, gen := range []string{"ed25519", "ecdsa", "rsa3072"} {
		k, err := generateKey(gen)
		if err != nil {
			t.Fatal(err)
		}
		block, _ := ssh.MarshalPrivateKey(k, "alice@example")
		raw := pem.EncodeToMemory(block)
		if got := opensshComment(raw); got != "alice@example" {
			t.Fatalf("%s comment %q", gen, got)
		}
		_, comment, err := parsePrivateKey(string(raw), "")
		if err != nil || comment != "alice@example" {
			t.Fatalf("%s parse: %v %q", gen, err, comment)
		}
	}
	if opensshComment([]byte("garbage")) != "" {
		t.Fatal("garbage comment")
	}
}

func TestExportAndImportEnv(t *testing.T) {
	c := setup(t)
	c.must("POST", "/api/import", map[string]any{
		"project": "shop", "environment": "production",
		"items": []map[string]any{
			{"name": "OpenAI", "provider": "openai", "fields": []map[string]any{{"label": "API key", "value": "sk-proj-1", "envVar": "OPENAI_API_KEY", "secret": true, "keep": -1}}},
			{"name": "Weird", "provider": "generic", "fields": []map[string]any{{"label": "Key", "value": "a\"b$c\\d\nline2 it's", "envVar": "WEIRD", "secret": true, "keep": -1}}},
			{"name": "Twin", "provider": "generic", "fields": []map[string]any{{"label": "Key", "value": "two", "envVar": "OPENAI_API_KEY", "secret": true, "keep": -1}}},
		},
	}, http.StatusCreated)
	c.must("POST", "/api/items", map[string]any{"name": "Other", "project": "shop", "environment": "staging", "fields": []map[string]any{{"value": "x", "keep": -1}}}, http.StatusCreated)

	env := c.must("POST", "/api/export", map[string]any{"project": "shop", "environment": "production", "format": "env"}, http.StatusOK)
	got := str(env["content"])
	for _, want := range []string{`OPENAI_API_KEY="sk-proj-1"`, `WEIRD="a\"b\$c\\d\nline2 it's"`, `OPENAI_API_KEY_2="two"`} {
		if !strings.Contains(got, want) {
			t.Fatalf(".env lacks %s:\n%s", want, got)
		}
	}
	if strings.Contains(got, "Other") || env["filename"] != "shop.production.env" {
		t.Fatalf("export picked the wrong items: %v", env["filename"])
	}
	sh := str(c.must("POST", "/api/export", map[string]any{"project": "shop", "environment": "production", "format": "shell"}, http.StatusOK)["content"])
	if !strings.Contains(sh, `export WEIRD='a"b$c\d`+"\n"+`line2 it'\''s'`) {
		t.Fatalf("shell:\n%s", sh)
	}
	js := str(c.must("POST", "/api/export", map[string]any{"project": "shop", "environment": "*", "format": "json"}, http.StatusOK)["content"])
	var m map[string]string
	if err := json.Unmarshal([]byte(js), &m); err != nil || m["WEIRD"] != "a\"b$c\\d\nline2 it's" || m["OTHER"] != "x" {
		t.Fatalf("json %v %v", err, m)
	}
	c.must("POST", "/api/export", map[string]any{"project": "none", "environment": "*", "format": "env"}, http.StatusUnprocessableEntity)
	act := c.must("GET", "/api/activity", nil, http.StatusOK)["entries"].([]any)
	if act[0].(map[string]any)["action"] != "exported" {
		t.Fatal("export not logged")
	}
}

func TestEnvName(t *testing.T) {
	for in, want := range map[string]string{"My key": "MY_KEY", "  ": "SECRET", "3scale token": "_3SCALE_TOKEN", "café api": "CAF_API"} {
		if got := envName(in); got != want {
			t.Errorf("envName(%q) = %q, want %q", in, got, want)
		}
	}
	if keyMode("sk_live_abc") != "live" || keyMode("pk_test_abc") != "test" || keyMode("sk-proj-x") != "" {
		t.Fatal("keyMode")
	}
}

func TestPassphraseBackupRestoreErase(t *testing.T) {
	c := setup(t)
	c.must("POST", "/api/items", map[string]any{"name": "Before", "fields": []map[string]any{{"value": "secret-value-one", "secret": true, "keep": -1}}}, http.StatusCreated)
	backup := str(c.must("POST", "/api/backup", map[string]any{}, http.StatusOK)["content"])
	if strings.Contains(backup, "secret-value-one") || strings.Contains(backup, "Before") {
		t.Fatal("backup is not encrypted")
	}
	c.must("POST", "/api/passphrase", map[string]any{"current": pass, "new": "new passphrase", "confirm": "new passphrase"}, http.StatusNoContent)
	c.must("POST", "/api/items", map[string]any{"name": "After", "fields": []map[string]any{{"value": "v2", "keep": -1}}}, http.StatusCreated)
	// The old passphrase no longer opens it, the new one does.
	c.must("POST", "/api/lock", map[string]any{}, http.StatusNoContent)
	if rec := c.form("/unlock", url.Values{"passphrase": {pass}}); rec.Code == http.StatusSeeOther {
		t.Fatal("old passphrase still works")
	}
	time.Sleep(2100 * time.Millisecond)
	c.form("/unlock", url.Values{"passphrase": {"new passphrase"}})
	// Restore takes the backup's passphrase and contents.
	c.must("POST", "/api/restore", map[string]any{"backup": backup, "passphrase": pass}, http.StatusOK)
	items := c.must("GET", "/api/state", nil, http.StatusOK)["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["name"] != "Before" {
		t.Fatalf("restore: %v", items)
	}
	// Another app's vault is refused.
	other := filepath.Join(t.TempDir(), "other.json")
	k, _ := vault.Store{Path: other}.Create(pass, map[string]any{"accounts": []any{}})
	vault.Zero(k)
	raw, _ := os.ReadFile(other)
	_, out := c.json("POST", "/api/restore", map[string]any{"backup": string(raw), "passphrase": pass})
	if !strings.Contains(str(out["error"]), "another app") {
		t.Fatalf("foreign vault: %v", out)
	}
	c.must("POST", "/api/erase", map[string]any{"confirm": "erase"}, http.StatusUnprocessableEntity)
	c.must("POST", "/api/erase", map[string]any{"confirm": "ERASE"}, http.StatusNoContent)
	if c.a.store.Exists() {
		t.Fatal("not erased")
	}
	if rec, _ := c.json("GET", "/api/state", nil); rec.Code != http.StatusUnauthorized {
		t.Fatal("session survived erase")
	}
}

func TestDataCheck(t *testing.T) {
	d := data{App: appMarker, Format: formatVersion + 1}
	if d.check() == nil {
		t.Fatal("newer format accepted")
	}
	d = data{App: appMarker}
	if d.check() != nil || d.Settings.AutoLockMinutes != defaultAutoLock || d.Items == nil {
		t.Fatal("defaults not filled")
	}
	for i := 0; i < maxActivity+10; i++ {
		d.log(time.Now(), "copied", nil, "")
	}
	if len(d.Activity) != maxActivity {
		t.Fatal("activity not capped")
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "keyvault")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("Key Vault must have no network access")
	}
}

func TestEmptyOptionalValuesDropped(t *testing.T) {
	c := setup(t)
	out := c.must("POST", "/api/items", map[string]any{"name": "Stripe", "provider": "stripe", "fields": []map[string]any{
		{"label": "Secret key", "value": "sk_test_abcdefghijklmnop", "envVar": "STRIPE_SECRET_KEY", "secret": true, "keep": -1},
		{"label": "Webhook signing secret", "value": "", "envVar": "STRIPE_WEBHOOK_SECRET", "secret": true, "keep": -1},
	}}, http.StatusCreated)
	it := out["item"].(map[string]any)
	if len(it["fields"].([]any)) != 1 || it["mode"] != "test" {
		t.Fatalf("item %v", it)
	}
	c.must("POST", "/api/items", map[string]any{"name": "Empty", "fields": []map[string]any{{"value": "", "keep": -1}}}, http.StatusUnprocessableEntity)
}
