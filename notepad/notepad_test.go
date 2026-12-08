package main

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

func newTestApp(t *testing.T) (*app, string) {
	t.Helper()
	dir := t.TempDir()
	s, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	return &app{pads: s}, dir
}

func TestStoreSaveListSearch(t *testing.T) {
	a, dir := newTestApp(t)
	s := a.pads
	clock := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	s.now = func() time.Time { clock = clock.Add(time.Minute); return clock }

	first, err := s.save("", "", "\n  Shopping list \nmilk\neggs", false)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.save("", "Ideas", "A tiny USB computer", true)
	if err != nil {
		t.Fatal(err)
	}
	if m, _ := s.get(first); m.Title != "Shopping list" {
		t.Fatalf("title from first line: %q", m.Title)
	}
	list := s.list()
	if len(list) != 2 || list[0].ID != second {
		t.Fatalf("newest first: %+v", list)
	}
	// Editing the first moves it to the top.
	if _, err := s.save(first, "Groceries", "milk\nEGGS\nbread\n", false); err != nil {
		t.Fatal(err)
	}
	if s.list()[0].ID != first {
		t.Fatal("edited pad should be first")
	}
	m, text, err := s.read(first)
	if err != nil || text != "milk\nEGGS\nbread\n" || m.Title != "Groceries" || m.Size != len(text) {
		t.Fatalf("read: %+v %q %v", m, text, err)
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "pads", first+".txt")); string(raw) != text {
		t.Fatal("pad file content")
	}

	hits := s.search("eggs")
	if len(hits) != 1 || hits[0].ID != first || hits[0].Line != "EGGS" {
		t.Fatalf("search text: %+v", hits)
	}
	if hits := s.search("idea"); len(hits) != 1 || hits[0].ID != second || hits[0].Line != "" {
		t.Fatalf("search title: %+v", hits)
	}
	if hits := s.search("nothing like this"); len(hits) != 0 {
		t.Fatal("unexpected hit")
	}

	// The index survives a restart.
	again, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if m2, ok := again.get(first); !ok || m2.Title != "Groceries" || !m2.Updated.Equal(m.Updated) {
		t.Fatalf("reopened: %+v", m2)
	}
	if m2, _ := again.get(second); !m2.Mono {
		t.Fatal("mono lost")
	}

	if err := s.remove(first); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "pads", first+".txt")); !os.IsNotExist(err) {
		t.Fatal("file left behind")
	}
	if err := s.remove(first); err != errNotFound {
		t.Fatalf("second remove: %v", err)
	}
}

func TestStoreRejects(t *testing.T) {
	a, _ := newTestApp(t)
	if _, err := a.pads.save("", "", strings.Repeat("x", maxPad+1), false); err != errTooLarge {
		t.Fatalf("too large: %v", err)
	}
	if _, err := a.pads.save("", "", "a\x00b", false); err != errNotText {
		t.Fatalf("nul: %v", err)
	}
	if _, err := a.pads.save("", "", "\xff\xfe", false); err != errNotText {
		t.Fatalf("invalid utf-8: %v", err)
	}
	if _, err := a.pads.save("AAAAAAAAAAAAAAAA", "", "x", false); err != errNotFound {
		t.Fatalf("unknown id: %v", err)
	}
}

func TestStoreRecovers(t *testing.T) {
	a, dir := newTestApp(t)
	id, _ := a.pads.save("", "Kept", "kept", false)
	// A pad written just before a power loss, before the index caught up,
	// a leftover temporary file, and an index entry whose file is gone.
	orphan := web.NewID()
	if err := os.WriteFile(filepath.Join(dir, "pads", orphan+".txt"), []byte("\nRecovered\ntext"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pads", orphan+".txt.tmp"), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	gone, _ := a.pads.save("", "Gone", "gone", false)
	_ = os.Remove(filepath.Join(dir, "pads", gone+".txt"))
	_ = os.WriteFile(filepath.Join(dir, "pads", "../escape.txt"), []byte("x"), 0o600)

	s, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if m, ok := s.get(orphan); !ok || m.Title != "Recovered" {
		t.Fatalf("orphan: %+v %v", m, ok)
	}
	if _, ok := s.get(gone); ok {
		t.Fatal("missing file still listed")
	}
	if _, ok := s.get(id); !ok {
		t.Fatal("kept pad lost")
	}
	if _, err := os.Stat(filepath.Join(dir, "pads", orphan+".txt.tmp")); !os.IsNotExist(err) {
		t.Fatal("tmp left")
	}
	if len(s.list()) != 2 {
		t.Fatalf("list: %+v", s.list())
	}
}

func TestValidID(t *testing.T) {
	if !validID(web.NewID()) {
		t.Fatal("NewID must be valid")
	}
	for _, bad := range []string{"", "short", "../../etc/passwd", "AAAAAAAAAAAAAAA/", "AAAAAAAAAAAAAAA.", "AAAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAA\x00", "ÀAAAAAAAAAAAAAA"} {
		if validID(bad) {
			t.Fatalf("%q accepted", bad)
		}
	}
}

func TestCountsTitlesNames(t *testing.T) {
	for in, want := range map[string]counts{
		"":              {0, 0, 0},
		"one":           {1, 3, 1},
		"one two\n":     {2, 8, 1},
		"a\n\nb":        {2, 4, 3},
		"héllo wörld\n": {2, 12, 1},
	} {
		if got := count(in); got != want {
			t.Errorf("count(%q) = %+v, want %+v", in, got, want)
		}
	}
	if got := titleFrom("  a   b ", "ignored"); got != "a b" {
		t.Fatal(got)
	}
	if got := titleFrom("", "\n\n"); got != "Untitled" {
		t.Fatal(got)
	}
	if got := titleFrom(strings.Repeat("é", 200), ""); len([]rune(got)) != maxTitle {
		t.Fatalf("long title: %d runes", len([]rune(got)))
	}
	if got := fileName(`a/b:c "d"`); got != "a-b-c -d-.txt" {
		t.Fatal(got)
	}
	if got := fileName("notes.TXT"); got != "notes.TXT" {
		t.Fatal(got)
	}
	if got := fileName(" .. "); got != "pad.txt" {
		t.Fatal(got)
	}
}

func do(t *testing.T, h http.Handler, method, target string, body io.Reader, ctype string, hdr ...string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, target, body)
	if ctype != "" {
		r.Header.Set("Content-Type", ctype)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		r.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func post(t *testing.T, h http.Handler, target string, form url.Values, hdr ...string) *httptest.ResponseRecorder {
	return do(t, h, "POST", target, strings.NewReader(form.Encode()), "application/x-www-form-urlencoded", hdr...)
}

func idFrom(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	if w.Code != http.StatusSeeOther {
		t.Fatalf("want redirect, got %d: %s", w.Code, w.Body)
	}
	u, err := url.Parse(w.Header().Get("Location"))
	if err != nil || u.IsAbs() || strings.HasPrefix(u.Path, "/") {
		t.Fatalf("redirect must be relative: %q", w.Header().Get("Location"))
	}
	return u.Query().Get("id")
}

func TestHandlers(t *testing.T) {
	a, _ := newTestApp(t)
	h := a.handler()

	w := do(t, h, "GET", "/", nil, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "No pads here yet") {
		t.Fatalf("empty list: %d %s", w.Code, w.Body)
	}
	if csp := w.Header().Get("Content-Security-Policy"); csp != web.SelfScript {
		t.Fatalf("csp: %q", csp)
	}
	if w := do(t, h, "GET", "/pad", nil, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "Not saved yet") {
		t.Fatalf("new pad page: %d", w.Code)
	}

	// Create, with CRLF from the browser.
	id := idFrom(t, post(t, h, "/save", url.Values{"title": {"<b>Plan</b>"}, "text": {"\r\nfirst\r\nsecond <script>"}}))
	if !validID(id) {
		t.Fatalf("id %q", id)
	}
	w = do(t, h, "GET", "/pad?id="+id+"&m=saved", nil, "")
	body := w.Body.String()
	for _, want := range []string{"Saved.", "&lt;b&gt;Plan&lt;/b&gt;", "\n\nfirst\nsecond &lt;script&gt;</textarea>", "3 words", "22 characters", "3 lines", `href="download?id=` + id} {
		if !strings.Contains(body, want) {
			t.Fatalf("pad page lacks %q:\n%s", want, body)
		}
	}

	// Edit (rename too).
	idFrom(t, post(t, h, "/save", url.Values{"id": {id}, "title": {"Renamed"}, "text": {"hello world"}, "mono": {"yes"}}))
	if m, text, _ := a.pads.read(id); m.Title != "Renamed" || text != "hello world" || !m.Mono {
		t.Fatalf("after edit: %+v %q", m, text)
	}
	if w := post(t, h, "/save", url.Values{"id": {"../../etc/passwd"}, "text": {"x"}}); w.Code != 404 {
		t.Fatalf("bad id save: %d", w.Code)
	}
	if w := post(t, h, "/save", url.Values{"id": {id}, "text": {"a\x00"}}); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "not plain text") {
		t.Fatalf("nul save: %d", w.Code)
	}

	// Search.
	w = do(t, h, "GET", "/?q=WORLD", nil, "")
	if !strings.Contains(w.Body.String(), "1 pad matches") || !strings.Contains(w.Body.String(), "hello world") {
		t.Fatalf("search: %s", w.Body)
	}
	if w := do(t, h, "GET", "/?q=zzz", nil, ""); !strings.Contains(w.Body.String(), "Nothing found") {
		t.Fatal("empty search")
	}

	// Download.
	w = do(t, h, "GET", "/download?id="+id, nil, "")
	if w.Code != 200 || w.Body.String() != "hello world" || !strings.Contains(w.Header().Get("Content-Disposition"), `filename="Renamed.txt"`) {
		t.Fatalf("download: %d %q %q", w.Code, w.Body, w.Header().Get("Content-Disposition"))
	}
	for _, bad := range []string{"/download?id=../index.json", "/download?id=", "/pad?id=../../x", "/delete?id=nope"} {
		if w := do(t, h, "GET", bad, nil, ""); w.Code != 404 {
			t.Fatalf("%s: %d", bad, w.Code)
		}
	}

	// Upload.
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", "Meeting notes.txt")
	_, _ = fw.Write([]byte("\ufeffline one\r\nline two\r\n"))
	_ = mw.Close()
	up := idFrom(t, do(t, h, "POST", "/upload", &buf, mw.FormDataContentType()))
	if m, text, _ := a.pads.read(up); m.Title != "Meeting notes" || text != "line one\nline two\n" {
		t.Fatalf("upload: %+v %q", m, text)
	}
	buf.Reset()
	mw = multipart.NewWriter(&buf)
	fw, _ = mw.CreateFormFile("file", "photo.jpg")
	_, _ = fw.Write([]byte{0xff, 0xd8, 0xff, 0x00})
	_ = mw.Close()
	if w := do(t, h, "POST", "/upload", &buf, mw.FormDataContentType()); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "not plain text") {
		t.Fatalf("binary upload: %d", w.Code)
	}
	buf.Reset()
	mw = multipart.NewWriter(&buf)
	fw, _ = mw.CreateFormFile("file", "big.txt")
	_, _ = fw.Write(bytes.Repeat([]byte("x"), maxPad+10))
	_ = mw.Close()
	if w := do(t, h, "POST", "/upload", &buf, mw.FormDataContentType()); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "1 MB") {
		t.Fatalf("big upload: %d", w.Code)
	}

	// Cross-site posts are refused.
	if w := post(t, h, "/delete", url.Values{"id": {id}}, "Sec-Fetch-Site", "cross-site"); w.Code != http.StatusForbidden {
		t.Fatalf("cross-site: %d", w.Code)
	}

	// Delete asks first, then deletes.
	if w := do(t, h, "GET", "/delete?id="+id, nil, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "cannot be undone") {
		t.Fatalf("confirm: %d", w.Code)
	}
	w = post(t, h, "/delete", url.Values{"id": {id}}, "Sec-Fetch-Site", "same-origin")
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "./?m=deleted" {
		t.Fatalf("delete: %d %q", w.Code, w.Header().Get("Location"))
	}
	if _, ok := a.pads.get(id); ok {
		t.Fatal("still there")
	}
	if w := post(t, h, "/delete", url.Values{"id": {id}}); w.Code != 404 {
		t.Fatalf("delete twice: %d", w.Code)
	}

	// The script is served from the app itself.
	if w := do(t, h, "GET", "/static/notepad.js", nil, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "requestSubmit") {
		t.Fatalf("script: %d", w.Code)
	}
	if w := do(t, h, "GET", "/healthz", nil, ""); w.Code != 200 {
		t.Fatal("healthz")
	}
}

func TestEmbedded(t *testing.T) {
	a, _ := newTestApp(t)
	w := do(t, a.handler(), "GET", "/", nil, "", "Sec-Fetch-Dest", "iframe")
	if !strings.Contains(w.Body.String(), "<body data-embed>") {
		t.Fatal("embedded page not marked")
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "notepad")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("notepad must have no network access")
	}
	if c := m.Containers["web"]; c.Env["NOTEPAD_STATE"] != "/data" || c.Env["NOTEPAD_LISTEN"] != "0.0.0.0:8080" {
		t.Fatalf("env: %+v", c.Env)
	}
}
