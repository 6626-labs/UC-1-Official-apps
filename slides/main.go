// Command slides is the presentation app of the UC-1 office suite. The
// device keeps the deck library, each deck's JSON, its media, thumbnails
// and version snapshots; editing, presenting and .pptx/PDF conversion run in
// the host computer's browser, so the device only stores and serves bytes.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"html/template"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// csp is SelfScript plus media-src, so videos placed on slides can play.
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"

// mediaCSP is sent with files people uploaded: an SVG opened on its own
// must not run scripts on the app's origin.
const mediaCSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"

type app struct {
	store  *store
	assets map[string]*asset // bundle files by URL path
	page   []byte
	// bodies limits how many large request bodies are held at once.
	bodies chan struct{}
}

// asset is a file of the browser bundle. Its gzipped copy is made the first
// time it is asked for, and kept.
type asset struct {
	name  string
	ctype string
	hash  string
	size  int
	once  sync.Once
	gz    []byte
}

func main() {
	listen := flag.String("listen", web.EnvOr("SLIDES_LISTEN", "127.0.0.1:8314"), "listen address")
	state := flag.String("state", web.EnvOr("SLIDES_STATE", "slidesdata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's 64 MiB limit.
		debug.SetMemoryLimit(40 << 20)
	}
	a, err := newApp(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("slides listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir string) (*app, error) {
	st, err := openStore(dir)
	if err != nil {
		return nil, err
	}
	a := &app{store: st, assets: map[string]*asset{}, bodies: make(chan struct{}, 2)}
	err = fs.WalkDir(static, "static", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		ctype := ""
		switch path.Ext(p) {
		case ".js":
			ctype = "text/javascript; charset=utf-8"
		case ".css":
			ctype = "text/css; charset=utf-8"
		default:
			return nil
		}
		raw, err := static.ReadFile(p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(raw)
		name := strings.TrimPrefix(p, "static/")
		a.assets[name] = &asset{name: p, ctype: ctype, hash: hex.EncodeToString(sum[:8]), size: len(raw)}
		return nil
	})
	if err != nil {
		return nil, err
	}
	js, css := a.assets["slides.js"], a.assets["slides.css"]
	if js == nil || css == nil {
		return nil, errors.New("the browser bundle is missing: run npm run build in slides/editor")
	}
	var page bytes.Buffer
	if err := pageTmpl.Execute(&page, map[string]any{"JS": js.hash, "CSS": css.hash, "Style": web.Style}); err != nil {
		return nil, err
	}
	a.page = page.Bytes()
	return a, nil
}

var pageTmpl = template.Must(template.New("page").Funcs(web.Funcs()).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slides</title>
<style>{{.Style}}</style>
<link rel="stylesheet" href="slides.css?v={{.CSS}}">
<script type="module" src="slides.js?v={{.JS}}"></script>
</head>
<body class="slides">{{bar "Slides" "./"}}{{barEnd}}<div id="app"><p class="loading">Loading Slides…</p></div></body>
</html>
`))

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.index)
	mux.HandleFunc("GET /slides.js", a.bundle("slides.js"))
	mux.HandleFunc("GET /slides.css", a.bundle("slides.css"))
	mux.HandleFunc("GET /chunks/{name}", func(w http.ResponseWriter, r *http.Request) {
		a.bundle("chunks/"+r.PathValue("name"))(w, r)
	})
	mux.HandleFunc("GET /LICENSES.txt", a.licenses)

	mux.HandleFunc("GET /api/library", a.apiLibrary)
	mux.HandleFunc("POST /api/decks", a.apiCreate)
	mux.HandleFunc("GET /api/decks/{id}", a.apiDeck)
	mux.HandleFunc("PUT /api/decks/{id}", a.apiSave)
	mux.HandleFunc("POST /api/decks/{id}/update", a.apiUpdate)
	mux.HandleFunc("POST /api/decks/{id}/duplicate", a.apiDuplicate)
	mux.HandleFunc("POST /api/decks/{id}/delete", a.apiTrash(true))
	mux.HandleFunc("POST /api/decks/{id}/restore", a.apiTrash(false))
	mux.HandleFunc("POST /api/decks/{id}/purge", a.apiPurge)
	mux.HandleFunc("POST /api/trash/empty", a.apiEmptyTrash)
	mux.HandleFunc("PUT /api/decks/{id}/thumb", a.apiPutThumb)
	mux.HandleFunc("GET /api/decks/{id}/thumb", a.apiThumb)
	mux.HandleFunc("PUT /api/decks/{id}/media/{name}", a.apiPutMedia)
	mux.HandleFunc("GET /api/decks/{id}/media/{name}", a.apiMedia)
	mux.HandleFunc("GET /api/decks/{id}/versions", a.apiVersions)
	mux.HandleFunc("POST /api/decks/{id}/versions", a.apiNewVersion)
	mux.HandleFunc("GET /api/decks/{id}/versions/{vid}", a.apiVersion)
	mux.HandleFunc("POST /api/decks/{id}/versions/{vid}/restore", a.apiRestoreVersion)
	mux.HandleFunc("POST /api/decks/{id}/versions/{vid}/delete", a.apiDeleteVersion)
	mux.HandleFunc("GET /api/decks/{id}/export", a.apiExport)
	mux.HandleFunc("POST /api/import", a.apiImportStart)
	mux.HandleFunc("PUT /api/import/{token}", a.apiImportChunk)
	mux.HandleFunc("POST /api/import/{token}/done", a.apiImportDone)
	mux.HandleFunc("POST /api/folders", a.apiNewFolder)
	mux.HandleFunc("POST /api/folders/{id}/rename", a.apiRenameFolder)
	mux.HandleFunc("POST /api/folders/{id}/delete", a.apiDeleteFolder)
	return web.Guard(mux)
}

func (a *app) index(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, csp)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(a.page)
}

// bundle serves a file of the browser bundle. It is the same public code for
// every user, so unlike deck data it may be cached; its URL carries a hash
// (a ?v= query for the entry files, the file name for chunks).
func (a *app) bundle(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s := a.assets[name]
		if s == nil {
			http.NotFound(w, r)
			return
		}
		web.Headers(w, csp)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("Content-Type", s.ctype)
		w.Header().Set("Vary", "Accept-Encoding")
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			s.once.Do(func() {
				raw, err := static.ReadFile(s.name)
				if err != nil {
					return
				}
				var gz bytes.Buffer
				zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
				_, _ = zw.Write(raw)
				_ = zw.Close()
				s.gz = gz.Bytes()
			})
			if s.gz != nil {
				w.Header().Set("Content-Encoding", "gzip")
				w.Header().Set("Content-Length", strconv.Itoa(len(s.gz)))
				_, _ = w.Write(s.gz)
				return
			}
		}
		f, err := static.Open(s.name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Length", strconv.Itoa(s.size))
		_, _ = io.Copy(w, f)
	}
}

func (a *app) licenses(w http.ResponseWriter, _ *http.Request) {
	data, _ := static.ReadFile("static/LICENSES.txt")
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write(data)
}

// ---- helpers ---------------------------------------------------------------

func (a *app) user(r *http.Request) *userStore {
	id := r.Header.Get("X-Platform-User-Id")
	if id == "" {
		id = r.Header.Get("X-Platform-Username")
	}
	return a.store.user(id)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	status, msg := http.StatusInternalServerError, "The UC-1 could not do that. Try again."
	var maxErr *http.MaxBytesError
	switch {
	case errors.Is(err, errNotFound), errors.Is(err, fs.ErrNotExist):
		status, msg = http.StatusNotFound, "That deck or file is not on this UC-1 any more."
	case errors.Is(err, errBadInput):
		status, msg = http.StatusBadRequest, "The request was not valid."
	case errors.Is(err, errTooBig), errors.As(err, &maxErr):
		status, msg = http.StatusRequestEntityTooLarge, "That is too large for Slides. Pictures can be up to 16 MB, videos up to 64 MB and a deck's text up to 6 MB."
	case errors.Is(err, errConflict):
		status, msg = http.StatusConflict, "This deck was changed in another window."
	case errors.Is(err, errFull):
		status, msg = http.StatusInsufficientStorage, "Slides has reached its limit for this. Delete something first."
	default:
		log.Printf("slides: %v", err)
	}
	writeJSON(w, status, map[string]string{"error": msg})
}

// readJSON decodes a small JSON request body. Requiring the JSON content
// type means a plain cross-site HTML form can never reach a handler.
func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "JSON expected."})
		return false
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(v); err != nil && !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request could not be read."})
		return false
	}
	return true
}

// readBody reads a capped binary or deck body. At most two are held in
// memory at once.
func (a *app) readBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	a.bodies <- struct{}{}
	defer func() { <-a.bodies }()
	return io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
}

// deckMeta reads the X-Deck-Meta header the browser sends with a deck:
// URL-encoded JSON with its title, slide count and some text for search.
func deckMeta(r *http.Request) DeckMeta {
	var m DeckMeta
	if raw, err := url.QueryUnescape(r.Header.Get("X-Deck-Meta")); err == nil && raw != "" {
		_ = json.Unmarshal([]byte(raw), &m)
	}
	return m
}

type libraryView struct {
	Folders []Folder `json:"folders"`
	Decks   []*Entry `json:"decks"`
}

func (a *app) apiLibrary(w http.ResponseWriter, r *http.Request) {
	lib, err := a.user(r).Library()
	if err != nil {
		fail(w, err)
		return
	}
	v := libraryView{Folders: lib.Folders, Decks: make([]*Entry, 0, len(lib.Decks))}
	if v.Folders == nil {
		v.Folders = []Folder{}
	}
	for _, e := range lib.Decks {
		v.Decks = append(v.Decks, e)
	}
	writeJSON(w, http.StatusOK, v)
}

func (a *app) apiCreate(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "JSON expected."})
		return
	}
	data, err := a.readBody(w, r, maxDeck)
	if err != nil {
		fail(w, err)
		return
	}
	e, err := a.user(r).Create(data, deckMeta(r), r.URL.Query().Get("folder"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, e)
}

func (a *app) apiDeck(w http.ResponseWriter, r *http.Request) {
	f, e, err := a.user(r).Open(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Revision", strconv.FormatInt(e.Rev, 10))
	if info, err := f.Stat(); err == nil {
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	}
	_, _ = io.Copy(w, f)
}

func (a *app) apiSave(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "JSON expected."})
		return
	}
	rev, _ := strconv.ParseInt(r.URL.Query().Get("rev"), 10, 64)
	data, err := a.readBody(w, r, maxDeck)
	if err != nil {
		fail(w, err)
		return
	}
	e, err := a.user(r).Save(r.PathValue("id"), rev, r.URL.Query().Get("force") == "1", data, deckMeta(r))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (a *app) apiUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title  *string `json:"title"`
		Folder *string `json:"folder"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	e, err := a.user(r).Update(r.PathValue("id"), req.Title, req.Folder)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (a *app) apiDuplicate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title string `json:"title"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	e, err := a.user(r).Duplicate(r.PathValue("id"), req.Title)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, e)
}

func (a *app) apiTrash(deleted bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct{}
		if !readJSON(w, r, &req) {
			return
		}
		e, err := a.user(r).Trash(r.PathValue("id"), deleted)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, e)
	}
}

func (a *app) apiPurge(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if !readJSON(w, r, &req) {
		return
	}
	n, err := a.user(r).Purge(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"deleted": n})
}

func (a *app) apiEmptyTrash(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if !readJSON(w, r, &req) {
		return
	}
	n, err := a.user(r).Purge("")
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"deleted": n})
}

func (a *app) apiPutThumb(w http.ResponseWriter, r *http.Request) {
	data, err := a.readBody(w, r, maxThumb)
	if err != nil {
		fail(w, err)
		return
	}
	e, err := a.user(r).SetThumb(r.PathValue("id"), r.Header.Get("Content-Type"), data)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (a *app) apiThumb(w http.ResponseWriter, r *http.Request) {
	p, ext, err := a.user(r).Thumb(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	serveFile(w, r, p, mediaTypes[ext], "")
}

// serveFile sends a stored file with Range support (videos seek) under the
// strict media policy.
func serveFile(w http.ResponseWriter, r *http.Request, p, ctype, download string) {
	f, err := os.Open(p)
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		fail(w, err)
		return
	}
	web.Headers(w, mediaCSP)
	w.Header().Set("Content-Type", ctype)
	if download != "" {
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(download))
	} else {
		w.Header().Set("Content-Disposition", "attachment")
	}
	http.ServeContent(w, r, "", info.ModTime(), f)
}

func offsets(r *http.Request) (int64, int64, bool) {
	off, err1 := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	size, err2 := strconv.ParseInt(r.URL.Query().Get("size"), 10, 64)
	return off, size, err1 == nil && err2 == nil
}

func (a *app) apiPutMedia(w http.ResponseWriter, r *http.Request) {
	off, size, ok := offsets(r)
	if !ok {
		fail(w, errBadInput)
		return
	}
	done, err := a.user(r).PutMedia(r.PathValue("id"), r.PathValue("name"), off, size, http.MaxBytesReader(w, r.Body, maxChunk+1024))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"done": done})
}

func (a *app) apiMedia(w http.ResponseWriter, r *http.Request) {
	p, ctype, err := a.user(r).MediaPath(r.PathValue("id"), r.PathValue("name"))
	if err != nil {
		fail(w, err)
		return
	}
	serveFile(w, r, p, ctype, "")
}

func (a *app) apiVersions(w http.ResponseWriter, r *http.Request) {
	vs, err := a.user(r).Versions(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, vs)
}

func (a *app) apiNewVersion(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	v, err := a.user(r).NamedVersion(r.PathValue("id"), req.Name)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, v)
}

func (a *app) apiVersion(w http.ResponseWriter, r *http.Request) {
	f, err := a.user(r).OpenVersion(r.PathValue("id"), r.PathValue("vid"))
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.Copy(w, f)
}

func (a *app) apiRestoreVersion(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if !readJSON(w, r, &req) {
		return
	}
	e, err := a.user(r).RestoreVersion(r.PathValue("id"), r.PathValue("vid"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (a *app) apiDeleteVersion(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if !readJSON(w, r, &req) {
		return
	}
	if err := a.user(r).DeleteVersion(r.PathValue("id"), r.PathValue("vid")); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) apiExport(w http.ResponseWriter, r *http.Request) {
	u := a.user(r)
	lib, err := u.Library()
	if err != nil {
		fail(w, err)
		return
	}
	e, err := u.entry(lib, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(fileName(e.Title)+".uc1slides"))
	if err := u.WriteArchive(e.ID, w); err != nil {
		log.Printf("slides: export: %v", err)
	}
}

// fileName makes a title safe as a download name.
func fileName(title string) string {
	s := strings.Map(func(r rune) rune {
		if strings.ContainsRune(`/\:*?"<>|`, r) || r < 32 {
			return '-'
		}
		return r
	}, title)
	if s = strings.TrimSpace(s); s == "" {
		s = "Deck"
	}
	return s
}

func (a *app) apiImportStart(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if !readJSON(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": newToken(), "chunk": maxChunk})
}

func (a *app) apiImportChunk(w http.ResponseWriter, r *http.Request) {
	off, size, ok := offsets(r)
	if !ok {
		fail(w, errBadInput)
		return
	}
	done, err := a.user(r).PutUpload(r.PathValue("token"), off, size, http.MaxBytesReader(w, r.Body, maxChunk+1024))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"done": done})
}

func (a *app) apiImportDone(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Folder string `json:"folder"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	e, err := a.user(r).ImportUpload(r.PathValue("token"), req.Folder)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, e)
}

func (a *app) apiNewFolder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	f, err := a.user(r).NewFolder(req.Name)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (a *app) apiRenameFolder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if err := a.user(r).RenameFolder(r.PathValue("id"), req.Name); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) apiDeleteFolder(w http.ResponseWriter, r *http.Request) {
	var req struct{}
	if !readJSON(w, r, &req) {
		return
	}
	if err := a.user(r).DeleteFolder(r.PathValue("id")); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

