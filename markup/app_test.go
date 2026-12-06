package main

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type tapp struct {
	t *testing.T
	a *app
	h http.Handler
}

func newTestApp(t *testing.T) *tapp {
	t.Helper()
	docs, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &app{docs: docs}
	return &tapp{t: t, a: a, h: web.Guard(a.handler())}
}

func (ta *tapp) do(req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	ta.h.ServeHTTP(rec, req)
	return rec
}

func (ta *tapp) get(path string) *httptest.ResponseRecorder {
	return ta.do(httptest.NewRequest("GET", path, nil))
}

func (ta *tapp) post(path string, form url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	return ta.do(req)
}

// create makes a document and returns its id.
func (ta *tapp) create(title, kind string) string {
	ta.t.Helper()
	rec := ta.post("/new", url.Values{"title": {title}, "kind": {kind}})
	if rec.Code != http.StatusSeeOther {
		ta.t.Fatalf("new = %d %s", rec.Code, rec.Body)
	}
	u, _ := url.Parse(rec.Header().Get("Location"))
	return u.Query().Get("id")
}

func TestStore(t *testing.T) {
	s, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s.now = func() time.Time { clock = clock.Add(time.Minute); return clock }
	a, _ := s.create("A", "md", "# a")
	b, _ := s.create("  B\x00 \n title ", "tex", `\section{b}`)
	if b.Title != "B title" {
		t.Fatalf("title %q", b.Title)
	}
	list, _ := s.list()
	if len(list) != 2 || list[0].ID != b.ID {
		t.Fatalf("list order %+v", list)
	}
	if _, err := s.save(a.ID, "# changed"); err != nil {
		t.Fatal(err)
	}
	list, _ = s.list()
	if list[0].ID != a.ID {
		t.Fatal("saved document should be first")
	}
	d, src, err := s.get(a.ID)
	if err != nil || src != "# changed" || d.Size != len(src) {
		t.Fatalf("get %+v %q %v", d, src, err)
	}
	if _, err := s.save(a.ID, strings.Repeat("x", maxDoc+1)); err != errTooBig {
		t.Fatalf("too big: %v", err)
	}
	if _, err := s.save(a.ID, "\xff"); err != errNotText {
		t.Fatalf("not text: %v", err)
	}
	if _, err := s.create("x", "html", ""); err == nil {
		t.Fatal("bad kind accepted")
	}
	for _, id := range []string{"", "../../etc/passwd", "short", strings.Repeat("a", 15) + "/"} {
		if _, _, err := s.get(id); err != errNotFound {
			t.Fatalf("id %q: %v", id, err)
		}
	}
	if err := s.remove(a.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.get(a.ID); err != errNotFound {
		t.Fatal("removed document still readable")
	}
	list, _ = s.list()
	if len(list) != 1 {
		t.Fatalf("list after remove %d", len(list))
	}
}

func TestDocumentFlow(t *testing.T) {
	ta := newTestApp(t)
	md := ta.create("Notes", "md")
	tex := ta.create("Paper", "tex")

	rec := ta.get("/")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "Notes") || !strings.Contains(rec.Body.String(), "LaTeX") {
		t.Fatalf("list: %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(rec.Body.String(), `<header class="uc-bar">`) || rec.Header().Get("Content-Security-Policy") != web.SelfScript {
		t.Fatal("list page must use the shared bar and CSP")
	}

	// The LaTeX starter is a full document.
	_, src, _ := ta.a.docs.get(tex)
	for _, want := range []string{`\documentclass{article}`, `\begin{document}`, `\end{document}`, `\title{Paper}`} {
		if !strings.Contains(src, want) {
			t.Fatalf("tex starter lacks %q", want)
		}
	}

	// Views: code has only the source, preview only the rendering, split both.
	for mode, want := range map[string][2]bool{"code": {true, false}, "split": {true, true}, "preview": {false, true}} {
		rec := ta.get("/doc?id=" + md + "&mode=" + mode)
		body := rec.Body.String()
		if rec.Code != 200 || strings.Contains(body, `id="src"`) != want[0] || strings.Contains(body, `id="preview"`) != want[1] {
			t.Fatalf("%s view wrong: %s", mode, body)
		}
		if !strings.Contains(body, `class="on" aria-current="page">`+strings.ToUpper(mode[:1])+mode[1:]) {
			t.Fatalf("%s tab not marked", mode)
		}
		if c := rec.Result().Cookies(); len(c) != 1 || c[0].Value != mode {
			t.Fatalf("%s mode not remembered: %v", mode, c)
		}
	}
	// The cookie brings the last view back.
	req := httptest.NewRequest("GET", "/doc?id="+md, nil)
	req.AddCookie(&http.Cookie{Name: modeCookie, Value: "preview"})
	if body := ta.do(req).Body.String(); strings.Contains(body, `id="src"`) {
		t.Fatal("cookie view not used")
	}

	// Save, then POST-redirect-GET.
	rec = ta.post("/save", url.Values{"id": {md}, "src": {"# Hello\r\n\r\n$x^2$ <b>"}, "mode": {"preview"}})
	if rec.Code != http.StatusSeeOther || !strings.Contains(rec.Header().Get("Location"), "mode=preview") {
		t.Fatalf("save = %d %v", rec.Code, rec.Header())
	}
	body := ta.get("/" + rec.Header().Get("Location")).Body.String()
	if !strings.Contains(body, "<h1>Hello</h1>") || !strings.Contains(body, "<msup>") || !strings.Contains(body, "&lt;b&gt;") || !strings.Contains(body, "Saved.") {
		t.Fatalf("saved doc: %s", body)
	}

	// No-JS preview round trip does not save.
	rec = ta.post("/preview", url.Values{"id": {md}, "src": {"# Draft"}})
	if !strings.Contains(rec.Body.String(), "<h1>Draft</h1>") || !strings.Contains(rec.Body.String(), "unsaved") {
		t.Fatalf("preview: %s", rec.Body)
	}
	if _, src, _ := ta.a.docs.get(md); src != "# Hello\n\n$x^2$ <b>" {
		t.Fatalf("preview changed the document: %q", src)
	}

	// Live render endpoint.
	rec = ta.post("/render", url.Values{"kind": {"tex"}, "src": {`\section{S} $\alpha$`}})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "<mi>α</mi>") {
		t.Fatalf("render: %d %s", rec.Code, rec.Body)
	}
	if rec := ta.post("/render", url.Values{"kind": {"js"}, "src": {"x"}}); rec.Code != 400 {
		t.Fatalf("render bad kind = %d", rec.Code)
	}
	if rec := ta.post("/save", url.Values{"id": {md}, "src": {strings.Repeat("x", maxDoc+1)}}); rec.Code != 400 {
		t.Fatalf("oversized save = %d", rec.Code)
	}

	// Download and export.
	rec = ta.get("/download?id=" + md)
	if rec.Body.String() != "# Hello\n\n$x^2$ <b>" || !strings.Contains(rec.Header().Get("Content-Disposition"), `Notes.md`) {
		t.Fatalf("download: %v %q", rec.Header(), rec.Body)
	}
	rec = ta.get("/download?id=" + tex)
	if !strings.Contains(rec.Header().Get("Content-Disposition"), `Paper.tex`) {
		t.Fatalf("download tex: %v", rec.Header())
	}
	rec = ta.get("/export?id=" + tex)
	exp := rec.Body.String()
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "Paper.html") || !strings.HasPrefix(exp, "<!DOCTYPE html>") ||
		!strings.Contains(exp, `<h1>Paper</h1>`) || strings.Contains(exp, "<script") || !strings.Contains(exp, "--surface") {
		t.Fatalf("export: %v %s", rec.Header(), exp)
	}

	// Search by title and by text.
	if body := ta.get("/?q=hello").Body.String(); !strings.Contains(body, "Notes") || strings.Contains(body, ">Paper<") {
		t.Fatalf("search text: %s", body)
	}
	if body := ta.get("/?q=PAP").Body.String(); !strings.Contains(body, ">Paper<") {
		t.Fatal("search title")
	}

	// Rename.
	if rec := ta.post("/rename", url.Values{"id": {md}, "title": {"Renamed"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("rename = %d", rec.Code)
	}
	if d, _ := ta.a.docs.meta(md); d.Title != "Renamed" {
		t.Fatalf("title %q", d.Title)
	}

	// Delete asks first, then deletes.
	if body := ta.get("/delete?id=" + md).Body.String(); !strings.Contains(body, "cannot be undone") || !strings.Contains(body, `class="danger"`) {
		t.Fatalf("delete page: %s", body)
	}
	if rec := ta.post("/delete", url.Values{"id": {md}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("delete = %d", rec.Code)
	}
	if rec := ta.get("/doc?id=" + md); rec.Code != 404 {
		t.Fatalf("deleted doc = %d", rec.Code)
	}
}

func upload(ta *tapp, name, content string) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write([]byte(content))
	mw.Close()
	req := httptest.NewRequest("POST", "/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return ta.do(req)
}

func TestUpload(t *testing.T) {
	ta := newTestApp(t)
	rec := upload(ta, "thesis.tex", `\section{One}`)
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("upload = %d %s", rec.Code, rec.Body)
	}
	list, _ := ta.a.docs.list()
	if len(list) != 1 || list[0].Title != "thesis" || list[0].Kind != "tex" {
		t.Fatalf("uploaded %+v", list)
	}
	if rec := upload(ta, "evil.html", "<script>"); rec.Code != 400 {
		t.Fatalf("html upload = %d", rec.Code)
	}
	if rec := upload(ta, "big.md", strings.Repeat("x", maxDoc+1)); rec.Code != 400 {
		t.Fatalf("big upload = %d", rec.Code)
	}
	if rec := upload(ta, "bin.md", "\xff\xfe"); rec.Code != 400 {
		t.Fatalf("binary upload = %d", rec.Code)
	}
}

func TestCrossSiteRefused(t *testing.T) {
	ta := newTestApp(t)
	id := ta.create("Doc", "md")
	for _, path := range []string{"/save", "/delete", "/new", "/render", "/rename"} {
		req := httptest.NewRequest("POST", path, strings.NewReader(url.Values{"id": {id}, "src": {"pwned"}, "kind": {"md"}}.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		if rec := ta.do(req); rec.Code != http.StatusForbidden {
			t.Fatalf("cross-site %s = %d", path, rec.Code)
		}
	}
	if _, src, _ := ta.a.docs.get(id); src == "pwned" {
		t.Fatal("cross-site save went through")
	}
}

func TestEmbedded(t *testing.T) {
	ta := newTestApp(t)
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("Sec-Fetch-Dest", "iframe")
	body := ta.do(req).Body.String()
	if !strings.Contains(body, "<body data-embed>") || strings.Contains(body, "data-embed data-embed") {
		t.Fatalf("embed marker wrong: %.200s", body)
	}
}

func TestStaticAndHealth(t *testing.T) {
	ta := newTestApp(t)
	rec := ta.get("/static/markup.js")
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/javascript") || rec.Body.Len() > 8<<10 {
		t.Fatalf("static js: %d %v %d", rec.Code, rec.Header(), rec.Body.Len())
	}
	if rec := ta.get("/static/../main.go"); rec.Code == 200 {
		t.Fatal("static escaped its folder")
	}
	if rec := ta.get("/healthz"); rec.Code != 200 {
		t.Fatalf("healthz = %d", rec.Code)
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "markup")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("markup must have no network access")
	}
	c := m.Containers["web"]
	if c.Env["MARKUP_LISTEN"] != "0.0.0.0:8080" || c.Env["MARKUP_STATE"] != "/data" {
		t.Fatalf("env %v", c.Env)
	}
	if c.MemoryLimitMiB > 64 {
		t.Fatalf("memory limit %d", c.MemoryLimitMiB)
	}
}
