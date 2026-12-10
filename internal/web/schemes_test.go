package web

import (
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func schemeRequest(t *testing.T, cookie, dest string) *http.Request {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: SchemeCookie, Value: cookie})
	}
	if dest != "" {
		r.Header.Set("Sec-Fetch-Dest", dest)
	}
	return r
}

func TestSchemeFromRequestKnownOnly(t *testing.T) {
	for _, s := range Schemes {
		if got := SchemeFromRequest(schemeRequest(t, s, "")); got != s {
			t.Errorf("cookie %q: got %q", s, got)
		}
	}
	for _, bad := range []string{"", "neon", "Sage", "../dark"} {
		if got := SchemeFromRequest(schemeRequest(t, bad, "")); got != "" {
			t.Errorf("cookie %q should be ignored, got %q", bad, got)
		}
	}
}

// Guard puts the dashboard's scheme on <html> of every HTML page, and the
// embed marker on <body> when the page sits inside the dashboard frame.
func TestGuardMarksHTMLWithScheme(t *testing.T) {
	page := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, `<!doctype html><html lang="en"><body>hi</body></html>`)
	})
	for _, tc := range []struct {
		name, cookie, dest, want string
	}{
		{"plain", "", "", `<html lang="en"><body>hi</body>`},
		{"scheme", "sage", "", `<html data-scheme="sage" lang="en"><body>hi</body>`},
		{"scheme and embed", "dusk", "iframe", `<html data-scheme="dusk" lang="en"><body data-embed>hi</body>`},
		{"embed only", "", "iframe", `<html lang="en"><body data-embed>hi</body>`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			Guard(page).ServeHTTP(rec, schemeRequest(t, tc.cookie, tc.dest))
			if body := rec.Body.String(); !strings.Contains(body, tc.want) {
				t.Errorf("body %q does not contain %q", body, tc.want)
			}
		})
	}
}

func TestGuardLeavesOtherResponsesAlone(t *testing.T) {
	js := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"html":"<html>"}`)
	})
	rec := httptest.NewRecorder()
	Guard(js).ServeHTTP(rec, schemeRequest(t, "sage", ""))
	if got := rec.Body.String(); got != `{"html":"<html>"}` {
		t.Errorf("JSON body changed: %q", got)
	}
}

var (
	blockRE = regexp.MustCompile(`(?s):root\[data-scheme="(\w+)"\]\s*\{(.*?)\}`)
	tokenRE = regexp.MustCompile(`(--[a-z][a-z0-9-]*)\s*:`)
	fontRE  = regexp.MustCompile(`url\("uc-fonts/([^"]+)"\)`)
	// Tokens that do not change per scheme.
	fixedTokens = []string{"--page", "--radius", "--radius-sm", "--tint"}
	// Tokens a themed (non-dark) scheme must set too: its text fonts.
	fontTokens = []string{"--sans", "--display", "--mono"}
)

// baseTokens are the tokens the light :root declares.
func baseTokens(t *testing.T) []string {
	t.Helper()
	m := regexp.MustCompile(`(?s)\n:root \{(.*?)\n\}`).FindStringSubmatch(cssBase)
	if m == nil {
		t.Fatal("light :root block not found in cssBase")
	}
	var out []string
	for _, s := range tokenRE.FindAllStringSubmatch(m[1], -1) {
		out = append(out, s[1])
	}
	return out
}

// Every scheme must set every colour token the light scheme sets, and the
// themed schemes must also set their text fonts. A token added to the base
// without a value in each scheme fails here, not on a device.
func TestEverySchemeDefinesEveryToken(t *testing.T) {
	blocks := map[string]string{}
	for _, m := range blockRE.FindAllStringSubmatch(schemesCSS, -1) {
		blocks[m[1]] = m[2]
	}
	for _, s := range Schemes {
		if s == "light" {
			continue
		}
		body, ok := blocks[s]
		if !ok {
			t.Errorf("scheme %q has no :root[data-scheme=%q] block", s, s)
			continue
		}
		declared := map[string]bool{}
		for _, m := range tokenRE.FindAllStringSubmatch(body, -1) {
			declared[m[1]] = true
		}
		for _, tok := range baseTokens(t) {
			if slices.Contains(fixedTokens, tok) {
				continue
			}
			if slices.Contains(fontTokens, tok) && s == "dark" {
				continue // dark keeps the default faces
			}
			if !declared[tok] {
				t.Errorf("scheme %q does not set %s", s, tok)
			}
		}
	}
}

// Every font a scheme names is bundled, so nothing is fetched from outside.
func TestSchemeFontsAreBundled(t *testing.T) {
	for _, m := range fontRE.FindAllStringSubmatch(schemesCSS+cssBase, -1) {
		if _, err := fonts.ReadFile("fonts/" + m[1]); err != nil {
			t.Errorf("font %s is not bundled: %v", m[1], err)
		}
	}
}
