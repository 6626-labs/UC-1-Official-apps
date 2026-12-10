package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// makeEPUB writes a small EPUB 3 with a nav document, an NCX, a cover image,
// two chapters that link to each other, and a script tag to be removed.
func makeEPUB(t *testing.T, dir, name string, title string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	add := func(n, body string) {
		w, err := zw.Create(n)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(w, body)
	}
	add("mimetype", "application/epub+zip")
	add("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)
	add("OEBPS/content.opf", fmt.Sprintf(`<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:test:1</dc:identifier>
<dc:title>%s</dc:title>
<dc:creator>Ada Writer</dc:creator>
<dc:creator>Bo Editor</dc:creator>
<dc:language>en</dc:language>
<dc:description>&lt;p&gt;A short &lt;b&gt;test&lt;/b&gt; book.&lt;/p&gt;</dc:description>
<meta name="cover" content="cov"/>
</metadata>
<manifest>
<item id="nav" href="text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
<item id="cov" href="images/cover.png" media-type="image/png"/>
</manifest>
<spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`, title))
	add("OEBPS/toc.ncx", `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
<navPoint id="p1"><navLabel><text>Start here</text></navLabel><content src="text/ch1.xhtml"/>
<navPoint id="p1b"><navLabel><text>Sub part</text></navLabel><content src="text/ch2.xhtml#sec"/></navPoint></navPoint>
</navMap></ncx>`)
	add("OEBPS/text/nav.xhtml", `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
<nav epub:type="toc"><ol><li><a href="ch1.xhtml">Chapter one</a><ol><li><a href="ch2.xhtml#sec">Section two</a></li></ol></li></ol></nav></body></html>`)
	add("OEBPS/text/ch1.xhtml", `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><script>alert(1)</script><style>p{}</style></head>
<body><h1 id="top">One</h1><p onclick="x()">Hello <em>world</em>. <a href="ch2.xhtml#sec">Go on</a> and <a href="https://example.com/">outside</a>.</p>
<p><img src="../images/cover.png" alt="cover"/><img src="http://evil.example/x.png" alt="remote"/></p>
<script>steal()</script><iframe src="x"></iframe></body></html>`)
	add("OEBPS/text/ch2.xhtml", `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><body>
<h2 id="sec">Two</h2><p>Second chapter text with a note.</p><p><a href="ch1.xhtml">Back</a></p>
<svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="../images/cover.png" width="10" height="10"/></svg></body></html>`)
	add("OEBPS/images/cover.png", "\x89PNG\r\n\x1a\nfake")
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestReadEPUB(t *testing.T) {
	dir := t.TempDir()
	path := makeEPUB(t, dir, "a.epub", "Test Book")
	info, err := readEPUB(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Title != "Test Book" || info.Author != "Ada Writer, Bo Editor" || info.Language != "en" {
		t.Fatalf("metadata: %+v", info)
	}
	if info.Description != "A short test book." {
		t.Fatalf("description %q", info.Description)
	}
	if info.Cover != "OEBPS/images/cover.png" {
		t.Fatalf("cover %q", info.Cover)
	}
	if len(info.Spine) != 2 || info.Spine[0] != "OEBPS/text/ch1.xhtml" {
		t.Fatalf("spine %v", info.Spine)
	}
	if len(info.TOC) != 2 || info.TOC[1].Depth != 1 || info.TOC[1].Href != "OEBPS/text/ch2.xhtml#sec" {
		t.Fatalf("toc %+v", info.TOC)
	}
}

func TestReadEPUBRejectsOtherFiles(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.epub")
	if err := os.WriteFile(bad, []byte("not a zip"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readEPUB(bad); err == nil {
		t.Fatal("a non-zip file was accepted")
	}
	// A zip with no container is not an EPUB either.
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("readme.txt")
	_, _ = io.WriteString(w, "hi")
	_ = zw.Close()
	zipOnly := filepath.Join(dir, "zip.epub")
	_ = os.WriteFile(zipOnly, buf.Bytes(), 0o600)
	if _, err := readEPUB(zipOnly); err == nil {
		t.Fatal("a zip without a package was accepted")
	}
}

func TestRenderChapterSanitises(t *testing.T) {
	src := []byte(`<?xml version="1.0"?><html><head><script>alert(1)</script></head><body>
<h1 id="top">One</h1><p onclick="x()">Hello <em>world</em>. <a href="ch2.xhtml#sec">Go on</a> <a href="https://example.com/">outside</a></p>
<p><img src="../images/cover.png" alt="cover"/><img src="http://evil.example/x.png" alt="remote"/><img src="../nope.png" alt="missing"/></p>
<div style="background:url(x)" class="c"><span>fine</span></div><iframe src="x">ignored</iframe><form action="/x"><input name="a"></form>
<svg><image xlink:href="../images/cover.png"/></svg><a href="javascript:alert(1)">js</a></body></html>`)
	files := map[string]bool{"OEBPS/images/cover.png": true}
	lk := chapterLinks{
		bookID:   "ID123",
		chapter:  "OEBPS/text/ch1.xhtml",
		index:    map[string]int{"OEBPS/text/ch1.xhtml": 0, "OEBPS/text/ch2.xhtml": 1},
		current:  0,
		hasEntry: func(n string) bool { return files[n] },
	}
	out := string(renderChapter(src, lk))
	for _, bad := range []string{"<script", "alert", "onclick", "style=", "<iframe", "ignored", "<form", "<input", "evil.example", "javascript:", "example.com", "<svg"} {
		if strings.Contains(out, bad) {
			t.Errorf("output still has %q:\n%s", bad, out)
		}
	}
	for _, want := range []string{`<h1 id="top">One</h1>`, `<em>world</em>`, `data-ch="1" data-frag="sec"`, `outside`, `src="api/books/ID123/res?p=OEBPS%2Fimages%2Fcover.png"`, `<span>fine</span>`} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	if strings.Count(out, "<img") != 2 {
		t.Errorf("expected two pictures (paragraph and svg):\n%s", out)
	}
}

func TestCleanTags(t *testing.T) {
	got := cleanTags([]string{" Fiction ", "fiction", "", "To READ"})
	if len(got) != 2 || got[0] != "fiction" || got[1] != "to read" {
		t.Fatalf("tags %v", got)
	}
}

func TestFileName(t *testing.T) {
	if got := fileName("Déjà vu: a/b?"); got != "Dj-vu-ab" {
		t.Fatalf("fileName %q", got)
	}
	if fileName("!!!") != "book" {
		t.Fatal("empty title should fall back")
	}
}

// client is a small test client for the handler, signed in as one person.
type client struct {
	t    *testing.T
	h    http.Handler
	user string
}

func (c client) do(method, path string, body any) *httptest.ResponseRecorder {
	c.t.Helper()
	var rd io.Reader
	if body != nil {
		data, _ := json.Marshal(body)
		rd = bytes.NewReader(data)
	}
	req := httptest.NewRequest(method, path, rd)
	if c.user != "" {
		req.Header.Set("X-Platform-User-Id", c.user)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	return rec
}

func decodeJSON(t *testing.T, rec *httptest.ResponseRecorder, v any) {
	t.Helper()
	if rec.Code >= 300 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
}

func importBook(t *testing.T, c client, path string) summary {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var up upload
	decodeJSON(t, c.do("POST", "/api/uploads", map[string]any{"name": filepath.Base(path), "size": len(data)}), &up)
	// Two parts, to exercise the offset check.
	half := len(data) / 2
	for _, part := range [][2]int{{0, half}, {half, len(data)}} {
		req := httptest.NewRequest("PUT", fmt.Sprintf("/api/uploads/%s?offset=%d", up.ID, part[0]), bytes.NewReader(data[part[0]:part[1]]))
		req.Header.Set("X-Platform-User-Id", c.user)
		res := httptest.NewRecorder()
		c.h.ServeHTTP(res, req)
		if res.Code != 200 {
			t.Fatalf("part %d: %d %s", part[0], res.Code, res.Body.String())
		}
	}
	var s summary
	decodeJSON(t, c.do("POST", "/api/uploads/"+up.ID+"/finish", nil), &s)
	return s
}

func newTestHandler(t *testing.T) http.Handler {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &app{store: st}
	a.index = []byte("<!doctype html>")
	a.read = []byte("<!doctype html>")
	return a.handler()
}

func TestLibraryFlow(t *testing.T) {
	h := newTestHandler(t)
	c := client{t: t, h: h, user: "alice@example"}
	dir := t.TempDir()
	epub := makeEPUB(t, dir, "book.epub", "Flow Book")

	// Signed-out requests are refused.
	if rec := (client{t: t, h: h}).do("GET", "/api/shelf", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", rec.Code)
	}

	s := importBook(t, c, epub)
	if s.Title != "Flow Book" || s.Chapters != 2 || !s.HasCover {
		t.Fatalf("summary %+v", s)
	}
	// Adding the same file again is refused.
	data, _ := os.ReadFile(epub)
	var up upload
	decodeJSON(t, c.do("POST", "/api/uploads", map[string]any{"name": "again.epub", "size": len(data)}), &up)
	req := httptest.NewRequest("PUT", "/api/uploads/"+up.ID+"?offset=0", bytes.NewReader(data))
	req.Header.Set("X-Platform-User-Id", c.user)
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if res.Code != 200 {
		t.Fatalf("part: %d", res.Code)
	}
	if rec := c.do("POST", "/api/uploads/"+up.ID+"/finish", nil); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate: %d %s", rec.Code, rec.Body.String())
	}

	// A non-EPUB is refused.
	junk := filepath.Join(dir, "junk.epub")
	_ = os.WriteFile(junk, []byte("hello"), 0o600)
	jdata, _ := os.ReadFile(junk)
	var jup upload
	decodeJSON(t, c.do("POST", "/api/uploads", map[string]any{"name": "junk.epub", "size": len(jdata)}), &jup)
	req = httptest.NewRequest("PUT", "/api/uploads/"+jup.ID+"?offset=0", bytes.NewReader(jdata))
	req.Header.Set("X-Platform-User-Id", c.user)
	res = httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if rec := c.do("POST", "/api/uploads/"+jup.ID+"/finish", nil); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("junk: %d", rec.Code)
	}

	// Folders, tags, favourites.
	var f folder
	decodeJSON(t, c.do("POST", "/api/folders", map[string]string{"name": "Summer"}), &f)
	rec := c.do("PATCH", "/api/books/"+s.ID, map[string]any{"folder": f.ID, "tags": []string{"Fiction", "to read"}, "favorite": true})
	var edited summary
	decodeJSON(t, rec, &edited)
	if edited.Folder != f.ID || len(edited.Tags) != 2 || !edited.Favorite {
		t.Fatalf("edit: %+v", edited)
	}
	if rec := c.do("PATCH", "/api/books/"+s.ID, map[string]any{"folder": "nope"}); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bad folder accepted: %d", rec.Code)
	}

	// Reading: chapter HTML, position, bookmark, highlight.
	rec = c.do("GET", "/api/books/"+s.ID+"/chapters/0", nil)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "<script") {
		t.Fatalf("chapter: %d %s", rec.Code, rec.Body.String())
	}
	if rec := c.do("GET", "/api/books/"+s.ID+"/chapters/9", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("out of range chapter: %d", rec.Code)
	}
	if rec := c.do("GET", "/api/books/"+s.ID+"/res?p=OEBPS/images/cover.png", nil); rec.Code != 200 || rec.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("resource: %d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	if rec := c.do("GET", "/api/books/"+s.ID+"/cover", nil); rec.Code != 200 {
		t.Fatalf("cover: %d", rec.Code)
	}
	if rec := c.do("GET", "/api/books/"+s.ID+"/res?p=OEBPS/toc.ncx", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("non-image served: %d", rec.Code)
	}
	var pos Position
	decodeJSON(t, c.do("PUT", "/api/books/"+s.ID+"/position", map[string]any{"chapter": 1, "ratio": 2.5}), &pos)
	if pos.Chapter != 1 || pos.Ratio != 1 {
		t.Fatalf("position %+v", pos)
	}
	var bm Bookmark
	decodeJSON(t, c.do("POST", "/api/books/"+s.ID+"/bookmarks", map[string]any{"chapter": 0, "offset": 4, "label": "Hello"}), &bm)
	var hl []Highlight
	decodeJSON(t, c.do("POST", "/api/books/"+s.ID+"/highlights", map[string]any{
		"segments": []map[string]any{{"chapter": 0, "start": 0, "end": 5, "text": "Hello"}},
		"color":    "green",
	}), &hl)
	if len(hl) != 1 || hl[0].Color != "green" {
		t.Fatalf("highlights %+v", hl)
	}
	if rec := c.do("POST", "/api/books/"+s.ID+"/highlights", map[string]any{"segments": []map[string]any{{"chapter": 0, "start": 0, "end": 5}}, "color": "pink"}); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bad colour accepted: %d", rec.Code)
	}
	if rec := c.do("PATCH", "/api/books/"+s.ID+"/highlights/"+hl[0].ID, map[string]any{"note": "Remember this", "color": "blue"}); rec.Code != 200 {
		t.Fatalf("edit highlight: %d", rec.Code)
	}

	// Detail carries the marks and the contents, without the spine.
	var d struct {
		Spine      []string
		Chapters   int
		Highlights []Highlight
		Bookmarks  []Bookmark
		Contents   []content
		Position   Position
	}
	decodeJSON(t, c.do("GET", "/api/books/"+s.ID+"?open=1", nil), &d)
	if d.Spine != nil || d.Chapters != 2 || len(d.Highlights) != 1 || d.Highlights[0].Note != "Remember this" || len(d.Bookmarks) != 1 {
		t.Fatalf("detail %+v", d)
	}
	if len(d.Contents) != 2 || d.Contents[1].Chapter != 1 || d.Contents[1].Frag != "sec" {
		t.Fatalf("contents %+v", d.Contents)
	}
	if d.Position.Chapter != 1 {
		t.Fatalf("position not in detail: %+v", d.Position)
	}

	// Notes export as Markdown.
	rec = c.do("GET", "/api/books/"+s.ID+"/notes.md", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "> Hello") || !strings.Contains(rec.Body.String(), "Chapter 1: Hello") {
		t.Fatalf("notes: %s", rec.Body.String())
	}

	// Trash, restore, delete for good.
	batch := func(body map[string]any) int {
		var out map[string]int
		decodeJSON(t, c.do("POST", "/api/books/batch", body), &out)
		return out["changed"]
	}
	if n := batch(map[string]any{"ids": []string{s.ID}, "action": "trash"}); n != 1 {
		t.Fatalf("trash changed %d", n)
	}
	var shelf struct {
		Books   []summary `json:"books"`
		Folders []folder  `json:"folders"`
	}
	decodeJSON(t, c.do("GET", "/api/shelf", nil), &shelf)
	if len(shelf.Books) != 1 || !shelf.Books[0].Trashed {
		t.Fatalf("shelf after trash: %+v", shelf.Books)
	}
	batch(map[string]any{"ids": []string{s.ID}, "action": "restore"})
	if rec := c.do("DELETE", "/api/books/"+s.ID+"/highlights/"+hl[0].ID, nil); rec.Code != 200 {
		t.Fatalf("delete highlight: %d", rec.Code)
	}

	// Another person sees none of this.
	other := client{t: t, h: h, user: "bob@example"}
	decodeJSON(t, other.do("GET", "/api/shelf", nil), &shelf)
	if len(shelf.Books) != 0 {
		t.Fatal("another person's shelf shows this book")
	}

	// Export is a ZIP with the library file and the book.
	rec = c.do("GET", "/api/export", nil)
	if rec.Code != 200 {
		t.Fatalf("export: %d", rec.Code)
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, f := range zr.File {
		names[f.Name] = true
	}
	if !names["library.json"] || !names["README.txt"] {
		t.Fatalf("export names %v", names)
	}

	// Folders can go; their books stay.
	if rec := c.do("DELETE", "/api/folders/"+f.ID, nil); rec.Code != 200 {
		t.Fatalf("delete folder: %d", rec.Code)
	}
	decodeJSON(t, c.do("GET", "/api/shelf", nil), &shelf)
	if len(shelf.Books) != 1 || shelf.Books[0].Folder != "" || len(shelf.Folders) != 0 {
		t.Fatalf("after folder delete: %+v %+v", shelf.Books, shelf.Folders)
	}

	// Permanent delete removes the file and the record.
	batch(map[string]any{"ids": []string{s.ID}, "action": "delete"})
	decodeJSON(t, c.do("GET", "/api/shelf", nil), &shelf)
	if len(shelf.Books) != 0 {
		t.Fatal("book still on shelf after delete")
	}
	if rec := c.do("GET", "/api/books/"+s.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("deleted book: %d", rec.Code)
	}
}

func TestPrefsAreClamped(t *testing.T) {
	p := clampPrefs(prefs{FontSize: 90, Width: "huge", View: "list", Sort: "nope"})
	if p.FontSize != 18 || p.Width != "narrow" || p.View != "list" || p.Sort != "title" {
		t.Fatalf("clamped %+v", p)
	}
}

func TestHighlightRangeValidation(t *testing.T) {
	h := newTestHandler(t)
	c := client{t: t, h: h, user: "carol"}
	s := importBook(t, c, makeEPUB(t, t.TempDir(), "x.epub", "Range"))
	rec := c.do("POST", "/api/books/"+s.ID+"/highlights", map[string]any{"segments": []map[string]any{{"chapter": 0, "start": 5, "end": 2}}, "color": "red"})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("backwards range accepted: %d", rec.Code)
	}
}

func TestUploadOffsetMustMatch(t *testing.T) {
	h := newTestHandler(t)
	c := client{t: t, h: h, user: "dan"}
	var up upload
	decodeJSON(t, c.do("POST", "/api/uploads", map[string]any{"name": "a.epub", "size": 10}), &up)
	req := httptest.NewRequest("PUT", "/api/uploads/"+up.ID+"?offset=4", bytes.NewReader([]byte("12345")))
	req.Header.Set("X-Platform-User-Id", c.user)
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if res.Code != http.StatusConflict {
		t.Fatalf("out-of-order part: %d", res.Code)
	}
}
