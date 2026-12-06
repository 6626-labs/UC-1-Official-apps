package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

type tc struct {
	t *testing.T
	h http.Handler
}

func (c tc) call(method, target string, body any) (*httptest.ResponseRecorder, map[string]any) {
	var rd *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rd = bytes.NewReader(raw)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, target, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func setup(t *testing.T) (tc, string) {
	dir := t.TempDir()
	a, err := newApp(dir, filepath.Join(dir, "no-link.sock"))
	if err != nil {
		t.Fatal(err)
	}
	c := tc{t: t, h: a.handler()}
	if rec, _ := c.call("POST", "/api/projects", map[string]string{"name": "site"}); rec.Code != http.StatusCreated {
		t.Fatalf("project %d", rec.Code)
	}
	return c, dir
}

func TestEditSaveConflict(t *testing.T) {
	c, _ := setup(t)
	if rec, _ := c.call("POST", "/api/new", map[string]string{"path": "site/src/main.go"}); rec.Code != http.StatusCreated {
		t.Fatalf("new %d %s", rec.Code, rec.Body)
	}
	_, f := c.call("GET", "/api/file?path=site/src/main.go", nil)
	base := f["mtime"].(string)
	rec, saved := c.call("PUT", "/api/file?path=site/src/main.go", map[string]string{"content": "package main\n", "base": base})
	if rec.Code != 200 {
		t.Fatalf("save %d %s", rec.Code, rec.Body)
	}
	// A second editor still holding the old stamp must not overwrite.
	if rec, _ := c.call("PUT", "/api/file?path=site/src/main.go", map[string]string{"content": "stale", "base": base}); rec.Code != http.StatusConflict {
		t.Fatalf("stale save = %d", rec.Code)
	}
	if rec, _ := c.call("PUT", "/api/file?path=site/src/main.go", map[string]string{"content": "package main // v2\n", "base": saved["mtime"].(string)}); rec.Code != 200 {
		t.Fatalf("fresh save = %d", rec.Code)
	}
	_, f = c.call("GET", "/api/file?path=site/src/main.go", nil)
	if f["content"] != "package main // v2\n" {
		t.Fatalf("content %q", f["content"])
	}
	_, list := c.call("GET", "/api/search?path=site&q=V2", nil)
	if m := list["matches"].([]any); len(m) != 1 {
		t.Fatalf("search %v", list)
	}
}

func TestPathEscapes(t *testing.T) {
	c, dir := setup(t)
	outside := filepath.Join(filepath.Dir(dir), "secret.txt")
	_ = os.WriteFile(outside, []byte("secret"), 0o600)
	defer os.Remove(outside)
	_ = os.Symlink(outside, filepath.Join(dir, "site", "link"))
	_ = os.Symlink(filepath.Dir(dir), filepath.Join(dir, "site", "up"))
	for _, p := range []string{"../secret.txt", "site/../../secret.txt", "/etc/passwd", "site/link", "site/up/secret.txt", "site\\..\\x"} {
		rec, _ := c.call("GET", "/api/file?path="+p, nil)
		if rec.Code == 200 || strings.Contains(rec.Body.String(), "secret") {
			t.Errorf("%q escaped: %d %s", p, rec.Code, rec.Body)
		}
	}
	if rec, _ := c.call("PUT", "/api/file?path=site/up/pwn.txt", map[string]string{"content": "x"}); rec.Code == 200 {
		t.Error("write through symlink escaped")
	}
	if rec, _ := c.call("POST", "/api/rename", map[string]string{"from": "site", "to": "site/inner"}); rec.Code == 200 {
		t.Error("project root renamed into itself")
	}
}

func TestBinaryAndUploadAndZip(t *testing.T) {
	c, _ := setup(t)
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("file", "../../logo.png")
	fw.Write([]byte{0x89, 'P', 'N', 'G', 0, 0})
	fw, _ = mw.CreateFormFile("file", "notes.txt")
	fw.Write([]byte("hello"))
	mw.Close()
	req := httptest.NewRequest("POST", "/api/upload?dir=site", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"count":2`) {
		t.Fatalf("upload %d %s", rec.Code, rec.Body)
	}
	if rec, _ := c.call("GET", "/api/file?path=site/logo.png", nil); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("binary open = %d", rec.Code)
	}
	rec, _ = c.call("GET", "/api/download?path=site", nil)
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, f := range zr.File {
		names = append(names, f.Name)
	}
	if strings.Join(names, ",") != "site/logo.png,site/notes.txt" {
		t.Fatalf("zip entries %v", names)
	}
}

func TestBundleServed(t *testing.T) {
	c, _ := setup(t)
	rec, _ := c.call("GET", "/", nil)
	if !strings.Contains(rec.Body.String(), `src="editor.js?v=`) || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "script-src 'self'") {
		t.Fatal("index page")
	}
	req := httptest.NewRequest("GET", "/editor.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	r := httptest.NewRecorder()
	c.h.ServeHTTP(r, req)
	if r.Header().Get("Content-Encoding") != "gzip" || r.Body.Len() > 500<<10 {
		t.Fatalf("bundle %v %d bytes", r.Header(), r.Body.Len())
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "code")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("the editor needs no network")
	}
}

func TestSearchOptionsAndReplace(t *testing.T) {
	c, _ := setup(t)
	write := func(p, s string) {
		if rec, _ := c.call("PUT", "/api/file?path="+p, map[string]string{"content": s}); rec.Code != 200 {
			t.Fatalf("write %s: %d %s", p, rec.Code, rec.Body)
		}
	}
	write("site/a.go", "func Foo() {}\nfoo := Foobar\n")
	write("site/b.txt", "foo\r\nFOO\r\n")
	c.call("POST", "/api/new", map[string]string{"path": "site/vendor/c.go"})
	write("site/vendor/c.go", "foo\n")
	count := func(query string) int {
		rec, out := c.call("GET", "/api/search?path=site&"+query, nil)
		if rec.Code != 200 {
			t.Fatalf("search %s: %d %s", query, rec.Code, rec.Body)
		}
		return len(out["matches"].([]any))
	}
	cases := map[string]int{
		"q=foo":                             5, // matching lines, case-insensitive
		"q=foo&case=1":                      3,
		"q=foo&word=1":                      5, // not Foobar
		"q=F.o%5Cb&regex=1&case=1":          1, // Foo( only: Foobar has no word end, foo is lowercase
		"q=%5Efoo&regex=1":                  4, // anchored lines
		"q=foo&include=*.go":                3,
		"q=foo&exclude=vendor":              4,
		"q=foo&include=vendor/&case=1":      1,
		"q=foo&include=*.txt&exclude=b.txt": 0,
	}
	for query, want := range cases {
		if got := count(query); got != want {
			t.Errorf("%s: %d matches, want %d", query, got, want)
		}
	}
	if rec, _ := c.call("GET", "/api/search?path=site&q=(&regex=1", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("bad regex = %d", rec.Code)
	}

	rec, out := c.call("POST", "/api/replace", map[string]any{
		"path": "site", "q": "foo(\\w*)", "regex": true, "replace": "bar$1", "files": []string{"site/a.go", "site/b.txt"},
	})
	if rec.Code != 200 || out["files"].(float64) != 2 || out["replacements"].(float64) != 5 {
		t.Fatalf("replace %d %v", rec.Code, out)
	}
	_, f := c.call("GET", "/api/file?path=site/a.go", nil)
	if f["content"] != "func bar() {}\nbar := barbar\n" {
		t.Errorf("a.go = %q", f["content"])
	}
	_, f = c.call("GET", "/api/file?path=site/b.txt", nil)
	if f["content"] != "bar\r\nbar\r\n" {
		t.Errorf("b.txt = %q (line endings must survive)", f["content"])
	}
	_, f = c.call("GET", "/api/file?path=site/vendor/c.go", nil)
	if f["content"] != "foo\n" {
		t.Errorf("unlisted file changed: %q", f["content"])
	}
	// Literal replace does not expand $.
	c.call("POST", "/api/replace", map[string]any{"path": "site", "q": "bar", "case": true, "replace": "$1", "files": []string{"site/b.txt"}})
	if _, f = c.call("GET", "/api/file?path=site/b.txt", nil); f["content"] != "$1\r\n$1\r\n" {
		t.Errorf("literal replace = %q", f["content"])
	}
	if rec, _ := c.call("POST", "/api/replace", map[string]any{"path": "site", "q": "x", "replace": "y", "files": []string{"other/a.go"}}); rec.Code != http.StatusBadRequest {
		t.Errorf("replace outside the project = %d", rec.Code)
	}
}

func TestStatAndRaw(t *testing.T) {
	c, dir := setup(t)
	c.call("PUT", "/api/file?path=site/x.txt", map[string]string{"content": "one"})
	_, f := c.call("GET", "/api/file?path=site/x.txt", nil)
	_, st := c.call("GET", "/api/stat?path=site/x.txt", nil)
	if st["mtime"] != f["mtime"] {
		t.Fatalf("stat %v vs %v", st, f)
	}
	_ = os.WriteFile(filepath.Join(dir, "site", "logo.svg"), []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), 0o644)
	rec, _ := c.call("GET", "/api/raw?path=site/logo.svg", nil)
	if rec.Code != 200 || rec.Header().Get("Content-Type") != "image/svg+xml" || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("raw svg %d %v", rec.Code, rec.Header())
	}
	if rec, _ := c.call("GET", "/api/raw?path=site/x.txt", nil); rec.Code == 200 {
		t.Error("raw served a non-image")
	}
	req := httptest.NewRequest("GET", "/editor.css", nil)
	r := httptest.NewRecorder()
	c.h.ServeHTTP(r, req)
	if r.Code != 200 || !strings.HasPrefix(r.Header().Get("Content-Type"), "text/css") {
		t.Fatalf("editor.css %d", r.Code)
	}
}
