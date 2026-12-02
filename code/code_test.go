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
	a, err := newApp(dir)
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
