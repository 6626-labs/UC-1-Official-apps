package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
)

func init() { vault.KDF = vault.Params{Time: 1, MemoryKiB: 64, Threads: 1} }

type client struct {
	t       *testing.T
	h       http.Handler
	cookies []*http.Cookie
}

func (c *client) do(method, target string, form url.Values) *httptest.ResponseRecorder {
	var body *strings.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	} else {
		body = strings.NewReader("")
	}
	req := httptest.NewRequest(method, target, body)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for _, ck := range c.cookies {
		req.AddCookie(ck)
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	for _, ck := range rec.Result().Cookies() {
		c.cookies = append(c.cookies, ck)
	}
	return rec
}

func TestFlow(t *testing.T) {
	a := newApp(filepath.Join(t.TempDir(), "vault.json"), "/")
	c := &client{t: t, h: a.handler()}
	if rec := c.do("GET", "/", nil); !strings.Contains(rec.Body.String(), "Create your authenticator") {
		t.Fatal("no setup page")
	}
	c.do("POST", "/setup", url.Values{"passphrase": {"correct horse"}, "confirm": {"correct horse"}})
	secret := b32("12345678901234567890")
	rec := c.do("POST", "/add", url.Values{"tab": {"uri"}, "uri": {"otpauth://totp/Example:alice?secret=" + secret + "&issuer=Example"}})
	if !strings.Contains(rec.Body.String(), "1 account(s) added") {
		t.Fatalf("add: %s", rec.Body.String())
	}
	rec = c.do("GET", "/codes", nil)
	if strings.Contains(rec.Body.String(), secret) {
		t.Fatal("codes response leaks the secret")
	}
	var out struct {
		Codes []codeJSON `json:"codes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Codes) != 1 || len(out.Codes[0].Code) != 6 {
		t.Fatalf("codes %s", rec.Body.String())
	}
	// Duplicate secrets are skipped.
	rec = c.do("POST", "/add", url.Values{"tab": {"uri"}, "uri": {"otpauth://totp/Other?secret=" + secret}})
	if !strings.Contains(rec.Body.String(), "already here") {
		t.Fatal("duplicate added")
	}
	// Lock ends access.
	c.do("POST", "/lock", url.Values{})
	c.cookies = c.cookies[len(c.cookies)-1:]
	if rec := c.do("GET", "/codes", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("locked codes = %d", rec.Code)
	}
	if rec := c.do("POST", "/unlock", url.Values{"passphrase": {"wrong passphrase"}}); !strings.Contains(rec.Body.String(), "does not open") {
		t.Fatal("wrong passphrase accepted")
	}
}

func TestClockFallback(t *testing.T) {
	a := newApp(filepath.Join(t.TempDir(), "v"), "/")
	a.now = func() time.Time { return time.Date(1970, 1, 2, 0, 0, 0, 0, time.UTC) }
	host := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
	r := httptest.NewRequest("GET", "/codes?t="+strconv.FormatInt(host.UnixMilli(), 10), nil)
	got, note := a.clock(r)
	if !got.Equal(host) || note == "" {
		t.Fatalf("unsynced device should use host clock: %v %q", got, note)
	}
	a.now = func() time.Time { return host }
	r = httptest.NewRequest("GET", "/codes?t="+strconv.FormatInt(host.Add(time.Hour).UnixMilli(), 10), nil)
	got, note = a.clock(r)
	if !got.Equal(host) || note == "" {
		t.Fatalf("synced device must keep its own clock: %v %q", got, note)
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "authenticator")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("the authenticator must have no network access")
	}
}
