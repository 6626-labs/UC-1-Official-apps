package main

import (
	"bytes"
	"compress/gzip"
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
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

func gz(t *testing.T, s string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	_, _ = w.Write([]byte(s))
	_ = w.Close()
	return b.Bytes()
}

func newLib(t *testing.T) (*store, *lib, string) {
	t.Helper()
	dir := t.TempDir()
	s, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	l, err := s.lib("owner")
	if err != nil {
		t.Fatal(err)
	}
	return s, l, dir
}

func uploadSnap(t *testing.T, l *lib, id string, gen, rev int64, data []byte, parts int) Book {
	t.Helper()
	uid := web.NewID()
	size := (len(data) + parts - 1) / parts
	var b Book
	for i := 0; i < parts; i++ {
		end := min((i+1)*size, len(data))
		var done bool
		var err error
		b, done, err = l.putPart(id, uid, gen, rev, i, parts, bytes.NewReader(data[i*size:end]))
		if err != nil {
			t.Fatalf("part %d: %v", i, err)
		}
		if done != (i == parts-1) {
			t.Fatalf("part %d done=%v", i, done)
		}
	}
	return b
}

func readAll(t *testing.T, l *lib, id, which string) string {
	t.Helper()
	f, _, err := l.open(id, which)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	raw, _ := io.ReadAll(f)
	return string(raw)
}

func TestStoreLifecycle(t *testing.T) {
	s, l, dir := newLib(t)
	clock := time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)
	l.now = func() time.Time { clock = clock.Add(time.Minute); return clock }

	f, err := l.addFolder("Finance")
	if err != nil {
		t.Fatal(err)
	}
	b, err := l.create("  Budget   2027 ", f.ID)
	if err != nil || b.Name != "Budget 2027" || b.Folder != f.ID || b.Gen != 1 {
		t.Fatalf("create: %+v %v", b, err)
	}
	if _, err := l.create("x", "nope"); err == nil {
		t.Fatal("unknown folder accepted")
	}
	// First snapshot in three parts, then patches.
	snap := gz(t, `{"format":1,"sheets":[]}`)
	b = uploadSnap(t, l, b.ID, 1, 0, snap, 3)
	if b.Snap != "snap-0.gz" || b.SnapRev != 0 {
		t.Fatalf("snapshot: %+v", b)
	}
	for i := int64(0); i < 3; i++ {
		b, err = l.appendPatch(b.ID, 1, i, []byte(`{"cells":[[1,0,0,[`+string(rune('1'+i))+`]]]}`))
		if err != nil || b.Rev != i+1 {
			t.Fatalf("patch %d: %+v %v", i, b, err)
		}
	}
	if _, err := l.appendPatch(b.ID, 1, 1, []byte(`{}`)); err != errConflict {
		t.Fatalf("stale rev: %v", err)
	}
	if _, err := l.appendPatch(b.ID, 1, 3, []byte(`{not json`)); err != errBadInput {
		t.Fatalf("bad json: %v", err)
	}
	if j := readAll(t, l, b.ID, "journal"); strings.Count(j, "\n") != 3 || !strings.HasPrefix(j, `{"rev":1,"p":{"cells"`) {
		t.Fatalf("journal: %q", j)
	}
	// Compaction at rev 2 keeps only rev 3.
	b = uploadSnap(t, l, b.ID, 1, 3, gz(t, `{"format":1,"v":2}`), 1)
	if b.SnapRev != 3 || b.Journal != 0 {
		t.Fatalf("compact: %+v", b)
	}
	b, _ = l.appendPatch(b.ID, 1, 3, []byte(`{"cells":[]}`))
	if j := readAll(t, l, b.ID, "journal"); !strings.HasPrefix(j, `{"rev":4,`) {
		t.Fatalf("after compact: %q", j)
	}
	if _, err := os.Stat(filepath.Join(l.bookDir(b.ID), "snap-0.gz")); !os.IsNotExist(err) {
		t.Fatal("old snapshot kept")
	}
	// Not gzip, wrong order, too large.
	if _, _, err := l.putPart(b.ID, web.NewID(), 1, 4, 0, 1, strings.NewReader("plain")); err != errBadInput {
		t.Fatalf("plain snapshot: %v", err)
	}
	if _, _, err := l.putPart(b.ID, web.NewID(), 1, 4, 1, 2, strings.NewReader("x")); err != errBadInput {
		t.Fatalf("out of order: %v", err)
	}
	if _, _, err := l.putPart(b.ID, web.NewID(), 1, 4, 0, 1, bytes.NewReader(make([]byte, maxPart+10))); err != errTooLarge {
		t.Fatalf("too large: %v", err)
	}

	// Versions: a named one, then restore it.
	v, err := l.addVersion(b.ID, "Before changes", false)
	if err != nil || v == nil {
		t.Fatal(err)
	}
	b, _ = l.appendPatch(b.ID, 1, 4, []byte(`{"cells":[[1,5,5,[9]]]}`))
	if auto, _ := l.addVersion(b.ID, "", true); auto == nil {
		t.Fatal("auto version not taken")
	}
	if again, _ := l.addVersion(b.ID, "", true); again != nil {
		t.Fatal("auto version taken twice within 15 minutes")
	}
	b, err = l.restoreVersion(b.ID, v.ID)
	if err != nil || b.Gen != 2 || b.Rev != 4 {
		t.Fatalf("restore: %+v %v", b, err)
	}
	if vs, _ := l.versions(b.ID); len(vs) != 3 || !strings.HasPrefix(vs[0].Name, "Before restoring") {
		t.Fatalf("versions: %+v", vs)
	}
	if _, err := l.appendPatch(b.ID, 1, 4, []byte(`{}`)); err != errConflict {
		t.Fatal("old generation accepted")
	}

	// Duplicate, rename, move, trash, restore, purge.
	d, err := l.duplicate(b.ID, "")
	if err != nil || d.Name != "Budget 2027 copy" || readAll(t, l, d.ID, "snapshot") != readAll(t, l, b.ID, "snapshot") {
		t.Fatalf("duplicate: %+v %v", d, err)
	}
	name, none := "Plan", ""
	if u, err := l.update(d.ID, &name, &none); err != nil || u.Name != "Plan" || u.Folder != "" {
		t.Fatalf("update: %+v %v", u, err)
	}
	if err := l.trash(d.ID, true); err != nil {
		t.Fatal(err)
	}
	lib := l.list()
	if len(lib.Books) != 1 || len(lib.Deleted) != 1 {
		t.Fatalf("list: %+v", lib)
	}
	if _, err := l.get(d.ID); err != errNotFound {
		t.Fatal("deleted book still opens")
	}
	if err := l.trash(d.ID, false); err != nil {
		t.Fatal(err)
	}
	if err := l.purge(d.ID); err != errNotFound {
		t.Fatal("purge of a live book")
	}
	_ = l.trash(d.ID, true)
	if err := l.purge(d.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(l.bookDir(d.ID)); !os.IsNotExist(err) {
		t.Fatal("purged files kept")
	}
	// Old deletions expire.
	e, _ := l.create("Old", "")
	_ = l.trash(e.ID, true)
	clock = clock.Add(31 * 24 * time.Hour)
	if lib := l.list(); len(lib.Deleted) != 0 {
		t.Fatal("30-day purge")
	}
	if err := l.deleteFolder(f.ID); err != nil {
		t.Fatal(err)
	}
	if g, _ := l.get(b.ID); g.Folder != "" {
		t.Fatal("folder delete keeps books")
	}

	// A power cut leaves temporary files: a restart cleans them and
	// reads the same index.
	bd := l.bookDir(b.ID)
	_ = os.WriteFile(filepath.Join(bd, "abc.part"), []byte("x"), 0o600)
	_ = os.WriteFile(filepath.Join(bd, "snap-99.gz"), []byte("x"), 0o600)
	_ = os.MkdirAll(filepath.Join(dir, "users", userKey("owner"), "books", "orphanbook1"), 0o700)
	s2, _ := openStore(dir)
	l2, err := s2.lib("owner")
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := l2.get(b.ID); got.Rev != b.Rev || got.Snap != b.Snap {
		t.Fatalf("restart: %+v", got)
	}
	for _, p := range []string{filepath.Join(bd, "abc.part"), filepath.Join(bd, "snap-99.gz"), filepath.Join(dir, "users", userKey("owner"), "books", "orphanbook1")} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("leftover %s", p)
		}
	}
	_ = s
}

func TestPeopleAreSeparate(t *testing.T) {
	s, a, _ := newLib(t)
	b, _ := a.create("Mine", "")
	other, _ := s.lib("someone-else")
	if _, err := other.get(b.ID); err != errNotFound {
		t.Fatal("another person sees the book")
	}
	if !validID(b.ID) || validID("../../etc") || validID("a/b") {
		t.Fatal("validID")
	}
}

func do(t *testing.T, h http.Handler, method, path, ctype string, body []byte, hdr ...string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestHandlers(t *testing.T) {
	a, err := newApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	w := do(t, h, "GET", "/", "", nil)
	if w.Code != 200 || w.Header().Get("Content-Security-Policy") != web.SelfScript || !strings.Contains(w.Body.String(), `src="static/sheets.js?v=`) {
		t.Fatalf("page: %d %s", w.Code, w.Body)
	}
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("headers")
	}
	if w := do(t, h, "GET", "/", "", nil, "Sec-Fetch-Dest", "iframe"); !strings.Contains(w.Body.String(), "<body data-embed") {
		t.Fatal("embed")
	}
	js := a.assets["sheets.js"]
	w = do(t, h, "GET", "/static/sheets.js?v="+js.hash, "", nil, "Accept-Encoding", "gzip")
	if w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") || w.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("asset: %d %v", w.Code, w.Header())
	}
	if w := do(t, h, "GET", "/static/..%2fmain.go", "", nil); w.Code != 404 {
		t.Fatalf("traversal: %d", w.Code)
	}

	w = do(t, h, "POST", "/api/books", "application/json", []byte(`{"name":"Q1"}`))
	if w.Code != 201 {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	var b Book
	_ = json.Unmarshal(w.Body.Bytes(), &b)
	// Writes need JSON and same-origin.
	if w := do(t, h, "POST", "/api/books", "text/plain", []byte(`{"name":"x"}`)); w.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("plain create: %d", w.Code)
	}
	if w := do(t, h, "POST", "/api/books/"+b.ID+"/delete", "application/json", nil, "Sec-Fetch-Site", "cross-site"); w.Code != 403 {
		t.Fatalf("cross-site: %d", w.Code)
	}
	// Empty workbook: 204 with the revision.
	if w := do(t, h, "GET", "/api/books/"+b.ID+"/snapshot", "", nil); w.Code != 204 || w.Header().Get("X-Gen") != "1" {
		t.Fatalf("empty snapshot: %d", w.Code)
	}
	snap := gz(t, `{"format":1}`)
	w = do(t, h, "PUT", "/api/books/"+b.ID+"/snapshot?gen=1&rev=0&part=0&parts=1&upload="+web.NewID(), "application/octet-stream", snap)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"done":true`) {
		t.Fatalf("put snapshot: %d %s", w.Code, w.Body)
	}
	w = do(t, h, "GET", "/api/books/"+b.ID+"/snapshot", "", nil)
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "gzip" || !bytes.Equal(w.Body.Bytes(), snap) || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("get snapshot: %d %v", w.Code, w.Header())
	}
	w = do(t, h, "POST", "/api/books/"+b.ID+"/patch?gen=1&rev=0", "application/json", []byte(`{"cells":[]}`))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"rev":1`) {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	if w := do(t, h, "POST", "/api/books/"+b.ID+"/patch?gen=1&rev=0", "application/json", []byte(`{}`)); w.Code != 409 {
		t.Fatalf("conflict: %d", w.Code)
	}
	if w := do(t, h, "PUT", "/api/books/"+b.ID+"/thumb", "image/png", []byte("\x89PNG\r\n\x1a\nxx")); w.Code != 200 {
		t.Fatalf("thumb: %d", w.Code)
	}
	if w := do(t, h, "PUT", "/api/books/"+b.ID+"/thumb", "image/png", []byte("<svg>")); w.Code != 400 {
		t.Fatalf("bad thumb: %d", w.Code)
	}
	if w := do(t, h, "POST", "/api/books/"+b.ID+"/versions", "application/json", []byte(`{"name":"v1"}`)); w.Code != 200 {
		t.Fatalf("version: %d %s", w.Code, w.Body)
	}
	if w := do(t, h, "GET", "/api/library", "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"Q1"`) {
		t.Fatalf("library: %s", w.Body)
	}
	if w := do(t, h, "POST", "/api/books/"+b.ID+"/delete", "application/json", nil); w.Code != 200 {
		t.Fatalf("delete: %d", w.Code)
	}
	if w := do(t, h, "GET", "/api/books/"+b.ID+"/snapshot", "", nil); w.Code != 404 {
		t.Fatalf("deleted snapshot: %d", w.Code)
	}
	if w := do(t, h, "GET", "/healthz", "", nil); w.Code != 200 {
		t.Fatal("healthz")
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "sheets")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("sheets must have no network access")
	}
	if c := m.Containers["web"]; c.Env["SHEETS_STATE"] != "/data" || c.Env["SHEETS_LISTEN"] != "0.0.0.0:8080" || c.MemoryLimitMiB != 48 {
		t.Fatalf("env: %+v", c)
	}
}
