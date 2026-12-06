// Command notepad is a plain-text scratchpad on the UC-1: quick pads of
// text, kept on the device, edited from any browser.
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
	"path/filepath"
	"runtime/debug"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// maxBody caps a request: one pad plus the rest of the form.
const maxBody = maxPad + 64<<10

type app struct{ pads *store }

func main() {
	listen := flag.String("listen", web.EnvOr("NOTEPAD_LISTEN", "127.0.0.1:8306"), "listen address")
	state := flag.String("state", web.EnvOr("NOTEPAD_STATE", "notepaddata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's 32 MiB limit.
		debug.SetMemoryLimit(20 << 20)
	}
	pads, err := openStore(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("notepad listening on %s", *listen)
	log.Fatal(web.Serve(*listen, (&app{pads: pads}).handler()))
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	files := http.FileServerFS(static)
	mux.HandleFunc("GET /static/", func(w http.ResponseWriter, r *http.Request) {
		web.Headers(w, web.NoScript)
		files.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /{$}", a.home)
	mux.HandleFunc("GET /pad", a.padPage)
	mux.HandleFunc("POST /save", a.save)
	mux.HandleFunc("GET /delete", a.deletePage)
	mux.HandleFunc("POST /delete", a.delete)
	mux.HandleFunc("GET /download", a.download)
	mux.HandleFunc("POST /upload", a.upload)
	return web.Guard(mux)
}

// notices are the short messages a redirect can ask for with ?m=.
var notices = map[string]string{
	"saved":    "Saved.",
	"deleted":  "Pad deleted.",
	"uploaded": "File added as a new pad.",
}

func (a *app) home(w http.ResponseWriter, r *http.Request) {
	p := a.listPage(r.URL.Query().Get("q"))
	p.Notice = notices[r.URL.Query().Get("m")]
	render(w, p)
}

// listPage lists every pad, or the ones matching q.
func (a *app) listPage(q string) page {
	all := a.pads.list()
	p := page{Mode: "list", Query: strings.TrimSpace(q), Total: len(all)}
	if p.Query != "" {
		p.Hits = a.pads.search(p.Query)
		return p
	}
	for _, m := range all {
		p.Hits = append(p.Hits, hit{meta: m})
	}
	return p
}

func (a *app) padPage(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	p := page{Mode: "pad", Notice: notices[r.URL.Query().Get("m")]}
	if id == "" {
		p.Pad = &meta{}
		render(w, p)
		return
	}
	m, text, err := a.pads.read(id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	p.Pad, p.Text, p.Counts = &m, text, count(text)
	render(w, p)
}

func (a *app) save(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	f := r.PostForm
	id := f.Get("id")
	text := normalize(f.Get("text"))
	mono := f.Get("mono") == "yes"
	newID, err := a.pads.save(id, f.Get("title"), text, mono)
	if err != nil {
		if errors.Is(err, errNotFound) {
			http.NotFound(w, r)
			return
		}
		p := page{Mode: "pad", Pad: &meta{ID: id, Title: f.Get("title"), Mono: mono}, Text: text, Counts: count(text)}
		if old, ok := a.pads.get(id); ok {
			p.Pad.Created, p.Pad.Updated = old.Created, old.Updated
		}
		p.Err, p.Status = saveError(err), http.StatusUnprocessableEntity
		render(w, p)
		return
	}
	redirect(w, "pad?id="+url.QueryEscape(newID)+"&m=saved")
}

func (a *app) deletePage(w http.ResponseWriter, r *http.Request) {
	m, ok := a.pads.get(r.URL.Query().Get("id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	render(w, page{Mode: "delete", Pad: &m})
}

func (a *app) delete(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	if err := a.pads.remove(r.PostForm.Get("id")); err != nil {
		if errors.Is(err, errNotFound) {
			http.NotFound(w, r)
			return
		}
		p := a.listPage("")
		p.Err, p.Status = "The pad could not be deleted.", http.StatusInternalServerError
		render(w, p)
		return
	}
	redirect(w, "./?m=deleted")
}

// download streams a pad from its file.
func (a *app) download(w http.ResponseWriter, r *http.Request) {
	m, f, err := a.pads.open(r.URL.Query().Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", hold.Attachment(fileName(m.Title)))
	_, _ = io.Copy(w, f)
}

// upload makes a new pad from a text file. The multipart body is read part
// by part, never parked in a temporary file (the image has no /tmp).
func (a *app) upload(w http.ResponseWriter, r *http.Request) {
	fail := func(msg string) {
		p := a.listPage("")
		p.Err, p.Status = msg, http.StatusUnprocessableEntity
		render(w, p)
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	mr, err := r.MultipartReader()
	if err != nil {
		http.Error(w, "form", http.StatusBadRequest)
		return
	}
	for {
		part, err := mr.NextPart()
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				fail("That file is too large. A pad holds up to 1 MB of text.")
				return
			}
			fail("Choose a text file to upload.")
			return
		}
		if part.FormName() != "file" || part.FileName() == "" {
			_ = part.Close()
			continue
		}
		raw, err := io.ReadAll(io.LimitReader(part, maxPad+4))
		if err != nil {
			fail("That file is too large. A pad holds up to 1 MB of text.")
			return
		}
		text := normalize(strings.TrimPrefix(string(raw), "\ufeff"))
		if len(text) == 0 {
			fail("That file is empty.")
			return
		}
		title := strings.TrimSuffix(filepath.Base(part.FileName()), filepath.Ext(part.FileName()))
		id, err := a.pads.save("", title, text, false)
		if err != nil {
			fail(saveError(err))
			return
		}
		redirect(w, "pad?id="+url.QueryEscape(id)+"&m=uploaded")
		return
	}
}

func saveError(err error) string {
	switch {
	case errors.Is(err, errTooLarge):
		return "That is too much text. A pad holds up to 1 MB."
	case errors.Is(err, errNotText):
		return "That is not plain text. Notepad only keeps UTF-8 text."
	}
	return "The pad could not be saved. Try again."
}

func parseForm(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseForm(); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			http.Error(w, "A pad holds up to 1 MB of text.", http.StatusRequestEntityTooLarge)
			return false
		}
		http.Error(w, "form", http.StatusBadRequest)
		return false
	}
	return true
}

// normalize turns the CRLF line ends browsers send into LF.
func normalize(text string) string {
	if !strings.Contains(text, "\r") {
		return text
	}
	return strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
}

// fileName makes a download name from a pad's title.
func fileName(title string) string {
	name := strings.Map(func(r rune) rune {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|':
			return '-'
		}
		return r
	}, title)
	name = strings.Trim(name, " .")
	if name == "" {
		name = "pad"
	}
	if !strings.HasSuffix(strings.ToLower(name), ".txt") {
		name += ".txt"
	}
	return name
}

func redirect(w http.ResponseWriter, to string) {
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusSeeOther)
}
