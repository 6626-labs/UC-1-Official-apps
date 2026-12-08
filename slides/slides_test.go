package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

type tc struct {
	t   *testing.T
	h   http.Handler
	dir string
	a   *app
}

func setup(t *testing.T) tc {
	t.Helper()
	dir := t.TempDir()
	a, err := newApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	return tc{t: t, h: a.handler(), dir: dir, a: a}
}

func (c tc) do(method, target string, body []byte, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, bytes.NewReader(body))
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	return rec
}

func (c tc) json(method, target string, v any) (*httptest.ResponseRecorder, map[string]any) {
	raw, _ := json.Marshal(v)
	rec := c.do(method, target, raw, map[string]string{"Content-Type": "application/json"})
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func meta(title string, n int) map[string]string {
	m, _ := json.Marshal(DeckMeta{Title: title, Slides: n, Text: "hello world"})
	return map[string]string{"Content-Type": "application/json", "X-Deck-Meta": url.QueryEscape(string(m))}
}

func (c tc) create(title string) string {
	c.t.Helper()
	rec := c.do("POST", "/api/decks", []byte(`{"format":1,"title":"`+title+`","slides":[]}`), meta(title, 1))
	if rec.Code != http.StatusCreated {
		c.t.Fatalf("create %d %s", rec.Code, rec.Body)
	}
	var e Entry
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	return e.ID
}

func (c tc) library() libraryView {
	rec := c.do("GET", "/api/library", nil, nil)
	var v libraryView
	_ = json.Unmarshal(rec.Body.Bytes(), &v)
	return v
}

func TestCreateSaveConflict(t *testing.T) {
	c := setup(t)
	id := c.create("Plan")
	rec := c.do("GET", "/api/decks/"+id, nil, nil)
	if rec.Code != 200 || rec.Header().Get("X-Revision") != "1" || !strings.Contains(rec.Body.String(), `"Plan"`) {
		t.Fatalf("get %d %s %s", rec.Code, rec.Header(), rec.Body)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("deck must not be cached")
	}
	rec = c.do("PUT", "/api/decks/"+id+"?rev=1", []byte(`{"format":1,"title":"Plan 2"}`), meta("Plan 2", 3))
	if rec.Code != 200 {
		t.Fatalf("save %d %s", rec.Code, rec.Body)
	}
	// A window still on revision 1 must not overwrite revision 2.
	if rec := c.do("PUT", "/api/decks/"+id+"?rev=1", []byte(`{"format":1}`), meta("x", 1)); rec.Code != http.StatusConflict {
		t.Fatalf("stale save = %d", rec.Code)
	}
	if rec := c.do("PUT", "/api/decks/"+id+"?rev=1&force=1", []byte(`{"format":1,"title":"Forced"}`), meta("Forced", 1)); rec.Code != 200 {
		t.Fatalf("forced save = %d", rec.Code)
	}
	if rec := c.do("PUT", "/api/decks/"+id+"?rev=3", []byte(`not json`), meta("x", 1)); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad json = %d", rec.Code)
	}
	if rec := c.do("PUT", "/api/decks/"+id+"?rev=3", []byte(`{}`), map[string]string{"Content-Type": "text/plain"}); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("non-JSON = %d", rec.Code)
	}
	lib := c.library()
	if len(lib.Decks) != 1 || lib.Decks[0].Title != "Forced" || lib.Decks[0].Rev != 3 || lib.Decks[0].Text != "hello world" {
		t.Fatalf("library %+v", lib.Decks[0])
	}
}

func TestDeckSizeCap(t *testing.T) {
	c := setup(t)
	id := c.create("Big")
	big := append([]byte(`{"x":"`), bytes.Repeat([]byte("a"), maxDeck)...)
	big = append(big, '"', '}')
	if rec := c.do("PUT", "/api/decks/"+id+"?rev=1", big, meta("Big", 1)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("too big = %d", rec.Code)
	}
}

func TestRenameMoveDuplicateTrash(t *testing.T) {
	c := setup(t)
	id := c.create("A")
	rec, f := c.json("POST", "/api/folders", map[string]string{"name": "Work"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("folder %d", rec.Code)
	}
	fid := f["id"].(string)
	if rec, _ := c.json("POST", "/api/decks/"+id+"/update", map[string]any{"title": "Renamed", "folder": fid}); rec.Code != 200 {
		t.Fatalf("update %d", rec.Code)
	}
	if rec, _ := c.json("POST", "/api/decks/"+id+"/update", map[string]any{"folder": "nope"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad folder %d", rec.Code)
	}
	// Media and a thumbnail come along with a duplicate.
	if rec := c.do("PUT", "/api/decks/"+id+"/media/abcdefgh12.png?offset=0&size=4", []byte("\x89PNG"), nil); rec.Code != 200 {
		t.Fatalf("media %d %s", rec.Code, rec.Body)
	}
	if rec := c.do("PUT", "/api/decks/"+id+"/thumb", []byte("jpegdata"), map[string]string{"Content-Type": "image/jpeg"}); rec.Code != 200 {
		t.Fatalf("thumb %d", rec.Code)
	}
	rec, d := c.json("POST", "/api/decks/"+id+"/duplicate", map[string]string{})
	if rec.Code != http.StatusCreated || d["title"] != "Renamed copy" || d["folder"] != fid {
		t.Fatalf("duplicate %d %v", rec.Code, d)
	}
	did := d["id"].(string)
	if rec := c.do("GET", "/api/decks/"+did+"/media/abcdefgh12.png", nil, nil); rec.Code != 200 || rec.Body.String() != "\x89PNG" {
		t.Fatalf("copied media %d", rec.Code)
	}
	if rec := c.do("GET", "/api/decks/"+did+"/thumb", nil, nil); rec.Code != 200 || rec.Body.String() != "jpegdata" {
		t.Fatalf("copied thumb %d", rec.Code)
	}
	// Trash, restore, purge.
	if rec, _ := c.json("POST", "/api/decks/"+id+"/purge", map[string]string{}); rec.Code != http.StatusBadRequest {
		t.Fatalf("purge of a live deck = %d", rec.Code)
	}
	c.json("POST", "/api/decks/"+id+"/delete", map[string]string{})
	if rec := c.do("PUT", "/api/decks/"+id+"?rev=1", []byte(`{}`), meta("x", 1)); rec.Code != http.StatusNotFound {
		t.Fatalf("save to trashed deck = %d", rec.Code)
	}
	c.json("POST", "/api/decks/"+id+"/restore", map[string]string{})
	c.json("POST", "/api/decks/"+id+"/delete", map[string]string{})
	if rec, out := c.json("POST", "/api/trash/empty", map[string]string{}); rec.Code != 200 || out["deleted"].(float64) != 1 {
		t.Fatalf("empty %d %v", rec.Code, out)
	}
	if _, err := os.Stat(filepath.Join(c.a.store.user("").deckDir(id))); !os.IsNotExist(err) {
		t.Fatal("purged deck still on disk")
	}
	// Deleting a folder keeps its decks.
	c.json("POST", "/api/folders/"+fid+"/delete", map[string]string{})
	lib := c.library()
	if len(lib.Folders) != 0 || len(lib.Decks) != 1 || lib.Decks[0].Folder != "" {
		t.Fatalf("after folder delete %+v", lib)
	}
}

func TestTrashExpires(t *testing.T) {
	c := setup(t)
	id := c.create("Old")
	c.json("POST", "/api/decks/"+id+"/delete", map[string]string{})
	c.a.store.now = func() time.Time { return time.Now().Add(31 * 24 * time.Hour) }
	if lib := c.library(); len(lib.Decks) != 0 {
		t.Fatalf("expired deck still listed: %+v", lib.Decks)
	}
}

func TestMediaChunksAndCaps(t *testing.T) {
	c := setup(t)
	id := c.create("M")
	base := "/api/decks/" + id + "/media/"
	if rec := c.do("PUT", base+"abcdefgh12.png?offset=0&size=6", []byte("abc"), nil); rec.Code != 200 || strings.Contains(rec.Body.String(), "true") {
		t.Fatalf("chunk 1 %d %s", rec.Code, rec.Body)
	}
	if rec := c.do("PUT", base+"abcdefgh12.png?offset=1&size=6", []byte("xyz"), nil); rec.Code != http.StatusConflict {
		t.Fatalf("out of order chunk = %d", rec.Code)
	}
	if rec := c.do("PUT", base+"abcdefgh12.png?offset=3&size=6", []byte("def"), nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), "true") {
		t.Fatalf("chunk 2 %d %s", rec.Code, rec.Body)
	}
	rec := c.do("GET", base+"abcdefgh12.png", nil, nil)
	if rec.Body.String() != "abcdef" || rec.Header().Get("Content-Type") != "image/png" || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("media %q %v", rec.Body, rec.Header())
	}
	// Range requests work, so videos can seek.
	req := httptest.NewRequest("GET", base+"abcdefgh12.png", nil)
	req.Header.Set("Range", "bytes=2-3")
	rr := httptest.NewRecorder()
	c.h.ServeHTTP(rr, req)
	if rr.Code != http.StatusPartialContent || rr.Body.String() != "cd" {
		t.Fatalf("range %d %q", rr.Code, rr.Body)
	}
	for _, bad := range []string{"../../x.png", "abc.png", "abcdefgh12.exe", "abcdefgh12.html"} {
		if rec := c.do("PUT", base+url.PathEscape(bad)+"?offset=0&size=1", []byte("a"), nil); rec.Code != http.StatusBadRequest && rec.Code != http.StatusNotFound {
			t.Fatalf("%s accepted: %d", bad, rec.Code)
		}
	}
	if rec := c.do("PUT", base+"abcdefgh13.png?offset=0&size="+jsonNum(maxImage+1), []byte("a"), nil); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("huge image = %d", rec.Code)
	}
	if rec := c.do("PUT", "/api/decks/nosuchdeck1/media/abcdefgh12.png?offset=0&size=1", []byte("a"), nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown deck = %d", rec.Code)
	}
}


func jsonNum(n int) string { b, _ := json.Marshal(n); return string(b) }

func TestVersions(t *testing.T) {
	c := setup(t)
	id := c.create("V1")
	// The first save keeps the original as an automatic snapshot.
	c.do("PUT", "/api/decks/"+id+"?rev=1", []byte(`{"title":"V2"}`), meta("V2", 2))
	rec, v := c.json("POST", "/api/decks/"+id+"/versions", map[string]string{"name": "Before review"})
	if rec.Code != http.StatusCreated || v["name"] != "Before review" {
		t.Fatalf("named %d %v", rec.Code, v)
	}
	c.do("PUT", "/api/decks/"+id+"?rev=2", []byte(`{"title":"V3"}`), meta("V3", 3))
	var vs []Version
	_ = json.Unmarshal(c.do("GET", "/api/decks/"+id+"/versions", nil, nil).Body.Bytes(), &vs)
	if len(vs) != 2 || !vs[0].Auto || vs[1].Name != "Before review" {
		t.Fatalf("versions %+v", vs)
	}
	if body := c.do("GET", "/api/decks/"+id+"/versions/"+vs[0].ID, nil, nil).Body.String(); !strings.Contains(body, "V1") {
		t.Fatalf("auto snapshot %s", body)
	}
	if rec, _ := c.json("POST", "/api/decks/"+id+"/versions/"+vs[1].ID+"/restore", map[string]string{}); rec.Code != 200 {
		t.Fatalf("restore %d", rec.Code)
	}
	if body := c.do("GET", "/api/decks/"+id, nil, nil).Body.String(); !strings.Contains(body, "V2") {
		t.Fatalf("after restore %s", body)
	}
	if rec, _ := c.json("POST", "/api/decks/"+id+"/versions/"+vs[1].ID+"/delete", map[string]string{}); rec.Code != 200 {
		t.Fatalf("delete version %d", rec.Code)
	}
	if rec := c.do("GET", "/api/decks/"+id+"/versions/../../library", nil, nil); rec.Code == 200 {
		t.Fatal("traversal through version id")
	}
}

func TestAutoSnapshotsArePruned(t *testing.T) {
	c := setup(t)
	id := c.create("P")
	now := time.Now()
	for i := 0; i < maxAutoVers+5; i++ {
		now = now.Add(autoEvery + time.Second)
		t0 := now
		c.a.store.now = func() time.Time { return t0 }
		c.do("PUT", "/api/decks/"+id+"?rev="+jsonNum(i+1)+"&force=1", []byte(`{"n":1}`), meta("P", 1))
	}
	vs, _ := c.a.store.user("").Versions(id)
	if len(vs) != maxAutoVers {
		t.Fatalf("%d automatic versions kept", len(vs))
	}
	files, _ := os.ReadDir(filepath.Join(c.a.store.user("").deckDir(id), "versions"))
	if len(files) != maxAutoVers+1 { // + versions.json
		t.Fatalf("%d files in versions", len(files))
	}
}

func TestMediaGC(t *testing.T) {
	c := setup(t)
	id := c.create("G")
	c.do("PUT", "/api/decks/"+id+"/media/keepkeep12.png?offset=0&size=1", []byte("a"), nil)
	c.do("PUT", "/api/decks/"+id+"/media/dropdrop12.png?offset=0&size=1", []byte("b"), nil)
	c.do("PUT", "/api/decks/"+id+"?rev=1", []byte(`{"media":"keepkeep12.png"}`), meta("G", 1))
	later := time.Now().Add(3 * time.Hour)
	c.a.store.now = func() time.Time { return later }
	c.do("PUT", "/api/decks/"+id+"?rev=2", []byte(`{"media":"keepkeep12.png"}`), meta("G", 1))
	dir := filepath.Join(c.a.store.user("").deckDir(id), "media")
	if _, err := os.Stat(filepath.Join(dir, "keepkeep12.png")); err != nil {
		t.Fatal("used media removed")
	}
	if _, err := os.Stat(filepath.Join(dir, "dropdrop12.png")); !os.IsNotExist(err) {
		t.Fatal("unused media kept")
	}
}

func TestArchiveExportImport(t *testing.T) {
	c := setup(t)
	id := c.create("Travel")
	c.do("PUT", "/api/decks/"+id+"/media/abcdefgh12.png?offset=0&size=3", []byte("png"), nil)
	c.do("PUT", "/api/decks/"+id+"/thumb", []byte("thumb"), map[string]string{"Content-Type": "image/png"})
	rec := c.do("GET", "/api/decks/"+id+"/export", nil, nil)
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Disposition"), "Travel.uc1slides") {
		t.Fatalf("export %d %v", rec.Code, rec.Header())
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, f := range zr.File {
		names[f.Name] = true
	}
	for _, n := range []string{"deck.json", "meta.json", "thumb.png", "media/abcdefgh12.png"} {
		if !names[n] {
			t.Fatalf("archive misses %s: %v", n, names)
		}
	}
	archive := rec.Body.Bytes()
	_, start := c.json("POST", "/api/import", map[string]string{})
	tok := start["token"].(string)
	half := len(archive) / 2
	c.do("PUT", "/api/import/"+tok+"?offset=0&size="+jsonNum(len(archive)), archive[:half], nil)
	if rec := c.do("PUT", "/api/import/"+tok+"?offset="+jsonNum(half)+"&size="+jsonNum(len(archive)), archive[half:], nil); !strings.Contains(rec.Body.String(), "true") {
		t.Fatalf("last chunk %s", rec.Body)
	}
	rec, e := c.json("POST", "/api/import/"+tok+"/done", map[string]string{})
	if rec.Code != http.StatusCreated || e["title"] != "Travel" {
		t.Fatalf("import %d %v", rec.Code, e)
	}
	nid := e["id"].(string)
	if rec := c.do("GET", "/api/decks/"+nid+"/media/abcdefgh12.png", nil, nil); rec.Body.String() != "png" {
		t.Fatalf("imported media %q", rec.Body)
	}
	// An archive with a path-escaping entry imports only what is valid.
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("deck.json")
	_, _ = w.Write([]byte(`{"format":1}`))
	w, _ = zw.Create("media/../../../evil.png")
	_, _ = w.Write([]byte("x"))
	_ = zw.Close()
	_, start = c.json("POST", "/api/import", map[string]string{})
	tok = start["token"].(string)
	c.do("PUT", "/api/import/"+tok+"?offset=0&size="+jsonNum(buf.Len()), buf.Bytes(), nil)
	if rec, _ := c.json("POST", "/api/import/"+tok+"/done", map[string]string{}); rec.Code != http.StatusCreated {
		t.Fatalf("import with junk %d", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(c.dir, "evil.png")); !os.IsNotExist(err) {
		t.Fatal("zip slip")
	}
}

func TestPerUserSeparation(t *testing.T) {
	c := setup(t)
	req := httptest.NewRequest("POST", "/api/decks", strings.NewReader(`{"title":"mine"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Platform-User-Id", "alice")
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	var e Entry
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	req = httptest.NewRequest("GET", "/api/decks/"+e.ID, nil)
	req.Header.Set("X-Platform-User-Id", "bob")
	rec = httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("bob read alice's deck: %d", rec.Code)
	}
}

func TestCrossSiteRefused(t *testing.T) {
	c := setup(t)
	req := httptest.NewRequest("POST", "/api/decks", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site POST = %d", rec.Code)
	}
	// A plain form post (no JSON type) never reaches a handler either.
	if rec := c.do("POST", "/api/trash/empty", []byte("a=b"), map[string]string{"Content-Type": "application/x-www-form-urlencoded"}); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("form post = %d", rec.Code)
	}
}

func TestPageAndBundle(t *testing.T) {
	c := setup(t)
	rec := c.do("GET", "/", nil, nil)
	csp := rec.Header().Get("Content-Security-Policy")
	if rec.Code != 200 || !strings.Contains(csp, "frame-ancestors 'self'") || strings.Contains(csp, "unsafe-eval") || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("page %d %v", rec.Code, rec.Header())
	}
	body := rec.Body.String()
	if !strings.Contains(body, `src="slides.js?v=`) || strings.Contains(body, `src="/`) || strings.Contains(body, `href="/slides`) {
		t.Fatalf("page must use relative URLs: %s", body)
	}
	rec = c.do("GET", "/slides.js", nil, map[string]string{"Accept-Encoding": "gzip"})
	if rec.Code != 200 || rec.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("bundle %d %v", rec.Code, rec.Header())
	}
	var chunk string
	for name := range c.a.assets {
		if strings.HasPrefix(name, "chunks/pptx-export") {
			chunk = name
		}
	}
	if chunk == "" {
		t.Fatal("no export chunk")
	}
	rec = c.do("GET", "/"+chunk, nil, nil)
	raw, _ := io.ReadAll(rec.Body)
	if rec.Code != 200 || len(raw) < 1000 {
		t.Fatalf("chunk %d %d", rec.Code, len(raw))
	}
	if rec := c.do("GET", "/chunks/..%2fmain.go", nil, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("chunk traversal %d", rec.Code)
	}
	if rec := c.do("GET", "/LICENSES.txt", nil, nil); !strings.Contains(rec.Body.String(), "pptxgenjs") {
		t.Fatal("licences missing")
	}
}

func TestRestartAndLeftovers(t *testing.T) {
	c := setup(t)
	id := c.create("Persist")
	part := filepath.Join(c.a.store.user("").deckDir(id), "media", "abcdefgh12.png.part")
	_ = os.WriteFile(part, []byte("half"), 0o600)
	tmp := filepath.Join(c.a.store.user("").deckDir(id), "deck.json.tmp")
	_ = os.WriteFile(tmp, []byte("{"), 0o600)
	a2, err := newApp(c.dir)
	if err != nil {
		t.Fatal(err)
	}
	c2 := tc{t: t, h: a2.handler(), dir: c.dir, a: a2}
	if lib := c2.library(); len(lib.Decks) != 1 || lib.Decks[0].Title != "Persist" {
		t.Fatalf("after restart %+v", lib)
	}
	for _, p := range []string{part, tmp} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("%s left behind", p)
		}
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "slides")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("slides must have no network access")
	}
	if c := m.Containers["web"]; c.Env["SLIDES_STATE"] != "/data" || c.Env["SLIDES_LISTEN"] != "0.0.0.0:8080" {
		t.Fatalf("env: %+v", c.Env)
	}
}
