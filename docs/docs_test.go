package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

const docJSON = `{"format":1,"content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Hello"}]}]}}`

func req(title, doc, text string) *saveReq {
	return &saveReq{Title: title, Doc: json.RawMessage(doc), Text: text, Words: 1, Page: "letter-portrait", Preview: json.RawMessage(`[{"s":"body","t":"Hello"}]`)}
}

func newTestApp(t *testing.T) (*app, string) {
	t.Helper()
	dir := t.TempDir()
	a, err := newApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	return a, dir
}

func TestStoreLifecycle(t *testing.T) {
	a, dir := newTestApp(t)
	s := a.docs
	clock := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	s.now = func() time.Time { clock = clock.Add(time.Minute); return clock }

	m, err := s.create(req("  Plan   for\tQ1 ", docJSON, "Hello world"))
	if err != nil {
		t.Fatal(err)
	}
	if m.Title != "Plan for Q1" || m.Rev != 1 {
		t.Fatalf("create: %+v", m)
	}
	// Save with the right base works; a stale base conflicts; force wins.
	m2, err := s.save(m.ID, &saveReq{Title: "Plan", Base: 1, Doc: json.RawMessage(docJSON), Text: "Hello again"})
	if err != nil || m2.Rev != 2 {
		t.Fatalf("save: %+v %v", m2, err)
	}
	if _, err := s.save(m.ID, &saveReq{Title: "Plan", Base: 1, Doc: json.RawMessage(docJSON)}); err != errConflict {
		t.Fatalf("stale save: %v", err)
	}
	if m3, err := s.save(m.ID, &saveReq{Title: "Plan", Base: 1, Force: true, Doc: json.RawMessage(docJSON), Text: "forced text"}); err != nil || m3.Rev != 3 {
		t.Fatalf("force: %+v %v", m3, err)
	}
	// Bad documents are refused.
	for _, bad := range []string{`not json`, `{"format":9}`, `[]`, ``} {
		if _, err := s.save(m.ID, &saveReq{Base: 3, Doc: json.RawMessage(bad)}); err == nil {
			t.Fatalf("bad doc %q accepted", bad)
		}
	}
	// The first save made an automatic version of the original content.
	vers, _ := s.versions(m.ID)
	if len(vers) != 1 || !vers[0].Auto {
		t.Fatalf("auto version: %+v", vers)
	}
	named, err := s.saveVersion(m.ID, "Draft 1")
	if err != nil || named.Name != "Draft 1" {
		t.Fatal(err)
	}
	if _, err := s.restoreVersion(m.ID, vers[0].ID); err != nil {
		t.Fatal(err)
	}
	vers, _ = s.versions(m.ID)
	if len(vers) != 3 || !strings.HasPrefix(vers[0].Name, "Before restoring") {
		t.Fatalf("restore keeps current: %+v", vers)
	}
	if err := s.deleteVersion(m.ID, named.ID); err != nil {
		t.Fatal(err)
	}
	// Search finds text and titles.
	if hits := s.search("FORCED"); len(hits) != 1 || !strings.Contains(hits[0].Snippet, "forced") {
		t.Fatalf("search text: %+v", hits)
	}
	if hits := s.search("plan"); len(hits) != 1 {
		t.Fatalf("search title: %+v", hits)
	}
	// Folders, move, duplicate.
	f, err := s.addFolder("Clients")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.move(m.ID, f.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.move(m.ID, "nosuchfolder1"); err == nil {
		t.Fatal("move to a missing folder")
	}
	name, err := s.addImage(m.ID, bytes.NewReader(append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 100)...)))
	if err != nil || !imageRe.MatchString(name) {
		t.Fatalf("image: %q %v", name, err)
	}
	if _, err := s.addImage(m.ID, strings.NewReader("<html><script>")); err != errBadInput {
		t.Fatalf("non-image accepted: %v", err)
	}
	dup, err := s.duplicate(m.ID)
	if err != nil || dup.Title != "Plan copy" || dup.Folder != f.ID {
		t.Fatalf("duplicate: %+v %v", dup, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "docs", dup.ID, "img", name)); err != nil {
		t.Fatal("duplicate lost its picture")
	}
	if err := s.deleteFolder(f.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.get(m.ID); got.Folder != "" {
		t.Fatal("documents leave a deleted folder")
	}
	// Recently deleted, restore, purge.
	if _, err := s.trash(m.ID); err != nil {
		t.Fatal(err)
	}
	_, live, deleted := s.library()
	if len(live) != 1 || len(deleted) != 1 {
		t.Fatalf("trash: %d live %d deleted", len(live), len(deleted))
	}
	if _, err := s.save(m.ID, &saveReq{Base: 99, Force: true, Doc: json.RawMessage(docJSON)}); err != errNotFound {
		t.Fatal("saving a deleted document")
	}
	if _, err := s.restore(m.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.trash(dup.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.purge(dup.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "docs", dup.ID)); !os.IsNotExist(err) {
		t.Fatal("purge left files")
	}
	if err := s.purge(m.ID); err == nil {
		t.Fatal("purged a live document")
	}

	// A second store over the same folder reads everything back.
	s2, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := s2.get(m.ID); !ok || got.Title != "Plan" || got.Rev != 4 {
		t.Fatalf("restart: %+v", got)
	}
}

func TestStoreRecovers(t *testing.T) {
	dir := t.TempDir()
	s, _ := openStore(dir)
	m, _ := s.create(req("Doc", docJSON, ""))
	d := filepath.Join(dir, "docs", m.ID)
	// A power cut: leftover temporary files and a lost meta.json.
	os.WriteFile(filepath.Join(d, "document.json.tmp"), []byte("half"), 0o600)
	os.Remove(filepath.Join(d, "meta.json"))
	// A create cut short before any content was written.
	os.MkdirAll(filepath.Join(dir, "docs", "AAAAAAAAAAAAAAAA"), 0o700)
	// Something that is not a document.
	os.MkdirAll(filepath.Join(dir, "docs", "..bad"), 0o700)
	s2, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := s2.get(m.ID); !ok || got.Title != "Recovered document" {
		t.Fatalf("recovered: %+v", got)
	}
	if _, err := os.Stat(filepath.Join(d, "document.json.tmp")); !os.IsNotExist(err) {
		t.Fatal("temporary file left")
	}
	if _, err := os.Stat(filepath.Join(dir, "docs", "AAAAAAAAAAAAAAAA")); !os.IsNotExist(err) {
		t.Fatal("empty create left")
	}
}

func TestTrashExpires(t *testing.T) {
	dir := t.TempDir()
	s, _ := openStore(dir)
	s.now = func() time.Time { return time.Now().Add(-40 * 24 * time.Hour) }
	m, _ := s.create(req("Old", docJSON, ""))
	s.trash(m.ID)
	s2, _ := openStore(dir)
	if _, ok := s2.get(m.ID); ok {
		t.Fatal("documents deleted over 30 days ago are removed at start")
	}
}

func do(t *testing.T, h http.Handler, method, target string, body any, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	var r io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		r = strings.NewReader(b)
	case []byte:
		r = bytes.NewReader(b)
	default:
		raw, _ := json.Marshal(b)
		r = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, target, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestHandlers(t *testing.T) {
	a, _ := newTestApp(t)
	h := a.handler()

	w := do(t, h, "GET", "/", nil)
	if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("index: %d %v", w.Code, w.Header())
	}
	body := w.Body.String()
	if !strings.Contains(body, `src="app.js?v=`) || strings.Contains(body, `src="/`) || strings.Contains(body, `href="/app`) {
		t.Fatal("page must load the bundle by relative, versioned URLs")
	}
	if !strings.Contains(body, "<script type=\"module\"") || strings.Contains(body, "<script>") {
		t.Fatal("no inline scripts")
	}
	w = do(t, h, "GET", "/app.js?v=x", nil, "Accept-Encoding", "gzip")
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("bundle: %d %v", w.Code, w.Header())
	}
	for name := range a.assets {
		if strings.HasPrefix(name, "chunks/") {
			if w := do(t, h, "GET", "/"+name, nil); w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") {
				t.Fatalf("chunk %s: %d", name, w.Code)
			}
		}
	}
	if w := do(t, h, "GET", "/chunks/..%2fmain.go", nil); w.Code != 404 {
		t.Fatalf("chunk traversal: %d", w.Code)
	}
	if w := do(t, h, "GET", "/LICENSES.txt", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "prosemirror-model") {
		t.Fatal("licences")
	}

	// Create, read, save, conflict.
	w = do(t, h, "POST", "/api/docs", map[string]any{"title": "Letter", "doc": json.RawMessage(docJSON), "text": "Dear Sam"})
	if w.Code != 201 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	var m meta
	json.Unmarshal(w.Body.Bytes(), &m)
	w = do(t, h, "GET", "/api/docs/"+m.ID, nil)
	var got struct {
		Meta meta            `json:"meta"`
		Doc  json.RawMessage `json:"doc"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Meta.ID != m.ID || !bytes.Contains(got.Doc, []byte("Hello")) {
		t.Fatalf("read: %v %s", err, w.Body)
	}
	if w := do(t, h, "PUT", "/api/docs/"+m.ID, map[string]any{"base": 1, "title": "Letter", "doc": json.RawMessage(docJSON)}); w.Code != 200 {
		t.Fatalf("save: %d %s", w.Code, w.Body)
	}
	if w := do(t, h, "PUT", "/api/docs/"+m.ID, map[string]any{"base": 1, "doc": json.RawMessage(docJSON)}); w.Code != 409 {
		t.Fatalf("conflict: %d", w.Code)
	}
	// Writes need JSON, a same-origin request and a valid id.
	if w := do(t, h, "PUT", "/api/docs/"+m.ID, nil); w.Code != 415 {
		t.Fatalf("no JSON: %d", w.Code)
	}
	if w := do(t, h, "POST", "/api/docs/"+m.ID+"/delete", map[string]any{}, "Sec-Fetch-Site", "cross-site"); w.Code != 403 {
		t.Fatalf("cross-site: %d", w.Code)
	}
	if w := do(t, h, "GET", "/api/docs/..%2f..%2fetc", nil); w.Code != 404 {
		t.Fatalf("bad id: %d", w.Code)
	}
	big := `{"format":1,"x":"` + strings.Repeat("a", maxSave) + `"}`
	if w := do(t, h, "PUT", "/api/docs/"+m.ID, map[string]any{"base": 2, "doc": json.RawMessage(big)}); w.Code != 413 {
		t.Fatalf("too large: %d", w.Code)
	}

	// Pictures: stored, served with a sandbox, refused when not a picture.
	img := append([]byte("GIF89a"), make([]byte, 40)...)
	rq := httptest.NewRequest("POST", "/api/docs/"+m.ID+"/images", bytes.NewReader(img))
	rq.Header.Set("Content-Type", "image/gif")
	rw := httptest.NewRecorder()
	h.ServeHTTP(rw, rq)
	if rw.Code != 201 {
		t.Fatalf("image: %d %s", rw.Code, rw.Body)
	}
	var src struct{ Src string }
	json.Unmarshal(rw.Body.Bytes(), &src)
	w = do(t, h, "GET", "/api/docs/"+m.ID+"/"+src.Src, nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "image/gif" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("serve image: %d %v", w.Code, w.Header())
	}
	rq = httptest.NewRequest("POST", "/api/docs/"+m.ID+"/images", strings.NewReader("<svg onload=x>"))
	rq.Header.Set("Content-Type", "text/html")
	rw = httptest.NewRecorder()
	h.ServeHTTP(rw, rq)
	if rw.Code != 415 {
		t.Fatalf("html as image: %d", rw.Code)
	}
	if w := do(t, h, "GET", "/api/docs/"+m.ID+"/img/..%2fmeta.json", nil); w.Code != 404 {
		t.Fatalf("image traversal: %d", w.Code)
	}

	// Library, rename, versions, folders, trash.
	if w := do(t, h, "POST", "/api/docs/"+m.ID+"/rename", map[string]string{"title": "Letter to Sam"}); w.Code != 200 {
		t.Fatal("rename")
	}
	if w := do(t, h, "POST", "/api/docs/"+m.ID+"/versions", map[string]string{"name": "Sent"}); w.Code != 201 {
		t.Fatalf("version: %d", w.Code)
	}
	w = do(t, h, "GET", "/api/docs/"+m.ID+"/versions", nil)
	var vl struct{ Versions []version }
	json.Unmarshal(w.Body.Bytes(), &vl)
	if len(vl.Versions) < 2 {
		t.Fatalf("versions: %s", w.Body)
	}
	if w := do(t, h, "GET", "/api/docs/"+m.ID+"/versions/"+vl.Versions[0].ID, nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"format":1`) {
		t.Fatal("read version")
	}
	if w := do(t, h, "POST", "/api/folders", map[string]string{"name": "Letters"}); w.Code != 201 {
		t.Fatal("folder")
	}
	if w := do(t, h, "GET", "/api/search?q=sam", nil); !strings.Contains(w.Body.String(), "Letter to Sam") {
		t.Fatalf("search: %s", w.Body)
	}
	if w := do(t, h, "POST", "/api/docs/"+m.ID+"/delete", map[string]any{}); w.Code != 200 {
		t.Fatal("trash")
	}
	w = do(t, h, "GET", "/api/library", nil)
	var lib struct {
		Folders []folder
		Docs    []meta
		Deleted []meta
	}
	json.Unmarshal(w.Body.Bytes(), &lib)
	if len(lib.Folders) != 1 || len(lib.Docs) != 0 || len(lib.Deleted) != 1 {
		t.Fatalf("library: %s", w.Body)
	}
	if w := do(t, h, "POST", "/api/trash/empty", map[string]any{}); w.Code != 200 || !strings.Contains(w.Body.String(), `"removed":1`) {
		t.Fatal("empty trash")
	}
	if w := do(t, h, "GET", "/api/me", nil, "X-Platform-Username", "félix"); !strings.Contains(w.Body.String(), "félix") {
		t.Fatal("me")
	}
	if w := do(t, h, "GET", "/healthz", nil); w.Code != 200 {
		t.Fatal("healthz")
	}
}

func TestEmbedded(t *testing.T) {
	a, _ := newTestApp(t)
	w := do(t, a.handler(), "GET", "/", nil, "Sec-Fetch-Dest", "iframe")
	if !strings.Contains(w.Body.String(), "<body data-embed") {
		t.Fatal("embedded page not marked")
	}
}

func TestSniffImage(t *testing.T) {
	cases := map[string]string{
		"\x89PNG\r\n\x1a\nxxxx":            "png",
		"\xff\xd8\xff\xe0":                 "jpg",
		"GIF87a":                           "gif",
		"RIFF\x00\x00\x00\x00WEBPVP8 ":     "webp",
		"  <svg xmlns='x'></svg>":          "svg",
		"<?xml version='1.0'?><svg></svg>": "svg",
		"<html>":                           "",
		"%PDF-1.7":                         "",
	}
	for in, want := range cases {
		if got := sniffImage([]byte(in)); got != want {
			t.Errorf("sniff %q = %q, want %q", in, got, want)
		}
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "docs")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("docs must have no network access")
	}
	if c := m.Containers["web"]; c.Env["DOCS_STATE"] != "/data" || c.Env["DOCS_LISTEN"] != "0.0.0.0:8080" {
		t.Fatalf("env: %+v", c.Env)
	}
}
