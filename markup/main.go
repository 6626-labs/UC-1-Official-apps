// Command markup writes and keeps Markdown and LaTeX documents on the UC-1
// and renders them to HTML (with MathML for formulas) on the device. There
// is no TeX engine: a compact renderer covers a useful subset.
package main

import (
	"embed"
	"errors"
	"flag"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"runtime/debug"
	"strings"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

const (
	maxForm    = 4 << 20 // a URL-encoded 1 MiB document can be ~3 MiB
	maxUpload  = maxDoc + 64<<10
	modeCookie = "markup_mode"
)

type app struct {
	docs *store
}

func main() {
	listen := flag.String("listen", web.EnvOr("MARKUP_LISTEN", "127.0.0.1:8309"), "listen address")
	state := flag.String("state", web.EnvOr("MARKUP_STATE", "markupdata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's limit.
		debug.SetMemoryLimit(28 << 20)
	}
	docs, err := openStore(*state)
	if err != nil {
		log.Fatal(err)
	}
	a := &app{docs: docs}
	log.Printf("markup listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

// handler returns the bare mux; web.Serve adds web.Guard.
func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /static/", serveStatic)
	mux.HandleFunc("GET /{$}", a.listPage)
	mux.HandleFunc("POST /new", a.newDoc)
	mux.HandleFunc("POST /upload", a.upload)
	mux.HandleFunc("GET /doc", a.docPage)
	mux.HandleFunc("POST /save", a.save)
	mux.HandleFunc("POST /preview", a.preview)
	mux.HandleFunc("POST /render", a.render)
	mux.HandleFunc("POST /rename", a.rename)
	mux.HandleFunc("GET /delete", a.deletePage)
	mux.HandleFunc("POST /delete", a.deleteDoc)
	mux.HandleFunc("GET /download", a.download)
	mux.HandleFunc("GET /export", a.export)
	return mux
}

func serveStatic(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	data, err := static.ReadFile(path.Clean(name))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	web.Headers(w, web.SelfScript)
	switch path.Ext(name) {
	case ".js":
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case ".css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	}
	_, _ = w.Write(data)
}

// renderDoc renders a document's source; a renderer bug never takes the
// page down.
func renderDoc(kind, src string) (out string) {
	defer func() {
		if e := recover(); e != nil {
			log.Printf("render panic: %v", e)
			out = `<p class="err" role="alert">This document could not be rendered.</p>`
		}
	}()
	if kind == "tex" {
		return RenderLaTeX(src)
	}
	return RenderMarkdown(src)
}

func parseForm(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "The form is too large: documents are limited to 1 MiB.", http.StatusRequestEntityTooLarge)
		return false
	}
	return true
}

func redirect(w http.ResponseWriter, to string) {
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusSeeOther)
}

func docURL(id, mode string, extra ...string) string {
	q := url.Values{"id": {id}}
	if mode != "" {
		q.Set("mode", mode)
	}
	for i := 0; i+1 < len(extra); i += 2 {
		q.Set(extra[i], extra[i+1])
	}
	return "doc?" + q.Encode()
}

func validMode(m string) bool { return m == "code" || m == "split" || m == "preview" }

// viewMode picks the view: the query, else the remembered cookie, else Split.
func viewMode(w http.ResponseWriter, r *http.Request) string {
	if m := r.URL.Query().Get("mode"); validMode(m) {
		http.SetCookie(w, &http.Cookie{Name: modeCookie, Value: m, MaxAge: 365 * 24 * 3600, HttpOnly: true, SameSite: http.SameSiteLaxMode})
		return m
	}
	if c, err := r.Cookie(modeCookie); err == nil && validMode(c.Value) {
		return c.Value
	}
	return "split"
}

func (a *app) listPage(w http.ResponseWriter, r *http.Request) {
	p := page{Mode: "list", Query: strings.TrimSpace(r.URL.Query().Get("q"))}
	switch r.URL.Query().Get("done") {
	case "deleted":
		p.Notice = "Document deleted."
	}
	docs, err := a.docs.list()
	if err != nil {
		p.Err = "The documents could not be read."
	}
	if p.Query == "" {
		for _, d := range docs {
			p.Rows = append(p.Rows, row{Doc: d})
		}
	} else {
		q := strings.ToLower(p.Query)
		for _, d := range docs {
			if strings.Contains(strings.ToLower(d.Title), q) {
				p.Rows = append(p.Rows, row{Doc: d})
				continue
			}
			if _, src, err := a.docs.get(d.ID); err == nil {
				if snip := snippet(src, q); snip != "" {
					p.Rows = append(p.Rows, row{Doc: d, Snippet: snip})
				}
			}
		}
	}
	render(w, p)
}

// snippet returns the text around the first case-insensitive match of q.
func snippet(src, q string) string {
	k := strings.Index(strings.ToLower(src), q)
	if k < 0 {
		return ""
	}
	// ToLower can change byte lengths; stay on rune boundaries of src.
	start, end := max(0, k-40), min(len(src), k+len(q)+60)
	for start > 0 && !utf8.RuneStart(src[start]) {
		start--
	}
	for end < len(src) && !utf8.RuneStart(src[end]) {
		end++
	}
	s := strings.Join(strings.Fields(src[start:end]), " ")
	if start > 0 {
		s = "…" + s
	}
	if end < len(src) {
		s += "…"
	}
	return s
}

func (a *app) listError(w http.ResponseWriter, msg string) {
	p := page{Mode: "list", Err: msg}
	docs, _ := a.docs.list()
	for _, d := range docs {
		p.Rows = append(p.Rows, row{Doc: d})
	}
	w.WriteHeader(http.StatusBadRequest)
	render(w, p)
}

func (a *app) newDoc(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	title := cleanTitle(r.PostForm.Get("title"))
	kind := r.PostForm.Get("kind")
	d, err := a.docs.create(title, kind, starter(kind, title))
	if err != nil {
		a.listError(w, sentence(err))
		return
	}
	redirect(w, docURL(d.ID, ""))
}

// starter is the initial text of a new document.
func starter(kind, title string) string {
	if kind == "tex" {
		return "\\documentclass{article}\n\\title{" + texEscape(title) + "}\n\\author{}\n\\date{}\n\n\\begin{document}\n\\maketitle\n\n\\section{Introduction}\n\nWrite here.\n\n\\end{document}\n"
	}
	return "# " + title + "\n\nWrite here.\n"
}

func texEscape(s string) string {
	return strings.NewReplacer(`\`, `\textbackslash{}`, "{", `\{`, "}", `\}`, "%", `\%`, "$", `\$`, "&", `\&`, "#", `\#`, "_", `\_`, "~", `\textasciitilde{}`, "^", `\textasciicircum{}`).Replace(s)
}

func (a *app) upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload+(64<<10))
	f, hdr, err := r.FormFile("file")
	if err != nil {
		a.listError(w, "Choose a .md or .tex file of at most 1 MiB.")
		return
	}
	defer f.Close()
	name := path.Base(strings.ReplaceAll(hdr.Filename, `\`, "/"))
	ext := strings.ToLower(path.Ext(name))
	kind := ""
	switch ext {
	case ".md", ".markdown", ".txt":
		kind = "md"
	case ".tex", ".latex":
		kind = "tex"
	default:
		a.listError(w, "Only Markdown (.md) and LaTeX (.tex) files can be uploaded.")
		return
	}
	data, err := io.ReadAll(io.LimitReader(f, maxDoc+1))
	if err != nil {
		a.listError(w, "The file could not be read.")
		return
	}
	d, err := a.docs.create(strings.TrimSuffix(name, path.Ext(name)), kind, string(data))
	if err != nil {
		a.listError(w, sentence(err))
		return
	}
	redirect(w, docURL(d.ID, ""))
}

func (a *app) docPage(w http.ResponseWriter, r *http.Request) {
	d, src, err := a.docs.get(r.URL.Query().Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	p := page{Mode: "doc", View: viewMode(w, r), Doc: d, Source: src}
	if p.View != "code" {
		p.Rendered = renderDoc(d.Kind, src)
	}
	if r.URL.Query().Get("saved") == "1" {
		p.Notice = "Saved."
	}
	render(w, p)
}

func (a *app) save(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	id, src, mode := r.PostForm.Get("id"), r.PostForm.Get("src"), r.PostForm.Get("mode")
	if !validMode(mode) {
		mode = ""
	}
	src = strings.ReplaceAll(src, "\r\n", "\n")
	d, err := a.docs.save(id, src)
	if errors.Is(err, errNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		d, _ = a.docs.meta(id)
		p := page{Mode: "doc", View: "code", Doc: d, Source: src, Err: sentence(err)}
		if !utf8.ValidString(src) {
			p.Source = strings.ToValidUTF8(src, "\uFFFD")
		}
		w.WriteHeader(http.StatusBadRequest)
		render(w, p)
		return
	}
	redirect(w, docURL(d.ID, mode, "saved", "1"))
}

// preview shows the posted (unsaved) source rendered: the Split view
// without JavaScript.
func (a *app) preview(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	d, err := a.docs.meta(r.PostForm.Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	src := strings.ReplaceAll(r.PostForm.Get("src"), "\r\n", "\n")
	p := page{Mode: "doc", View: "split", Doc: d, Source: src, Unsaved: true}
	if err := checkSource(src); err != nil {
		p.Err = sentence(err)
		p.Source = strings.ToValidUTF8(src, "\uFFFD")
	} else {
		p.Rendered = renderDoc(d.Kind, src)
	}
	render(w, p)
}

// render returns rendered HTML for the live preview.
func (a *app) render(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	src, kind := r.PostForm.Get("src"), r.PostForm.Get("kind")
	if !validKind(kind) {
		http.Error(w, "kind", http.StatusBadRequest)
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := checkSource(src); err != nil {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		_, _ = io.WriteString(w, `<p class="err" role="alert">`+esc(sentence(err))+`</p>`)
		return
	}
	_, _ = io.WriteString(w, renderDoc(kind, src))
}

func (a *app) rename(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	d, err := a.docs.rename(r.PostForm.Get("id"), r.PostForm.Get("title"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	redirect(w, docURL(d.ID, ""))
}

func (a *app) deletePage(w http.ResponseWriter, r *http.Request) {
	d, err := a.docs.meta(r.URL.Query().Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	render(w, page{Mode: "delete", Doc: d})
}

func (a *app) deleteDoc(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	if err := a.docs.remove(r.PostForm.Get("id")); err != nil {
		http.NotFound(w, r)
		return
	}
	redirect(w, "./?done=deleted")
}

// fileName is the title made safe for a download name.
func fileName(d doc, ext string) string {
	name := strings.Map(func(r rune) rune {
		if strings.ContainsRune(`/\:*?"<>|`, r) || r < 0x20 {
			return '-'
		}
		return r
	}, d.Title)
	return strings.TrimSpace(name) + ext
}

func (a *app) download(w http.ResponseWriter, r *http.Request) {
	d, src, err := a.docs.get(r.URL.Query().Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	web.Headers(w, web.NoScript)
	typ := "text/markdown; charset=utf-8"
	if d.Kind == "tex" {
		typ = "application/x-tex; charset=utf-8"
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Content-Disposition", hold.Attachment(fileName(d, "."+d.Kind)))
	_, _ = io.WriteString(w, src)
}

func (a *app) export(w http.ResponseWriter, r *http.Request) {
	d, src, err := a.docs.get(r.URL.Query().Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Disposition", hold.Attachment(fileName(d, ".html")))
	if err := exportTmpl.Execute(w, page{Doc: d, Rendered: renderDoc(d.Kind, src)}); err != nil {
		log.Printf("export: %v", err)
	}
}

func sentence(err error) string {
	s := err.Error()
	if s == "" {
		return s
	}
	s = strings.ToUpper(s[:1]) + s[1:]
	if !strings.HasSuffix(s, ".") {
		s += "."
	}
	return s
}
