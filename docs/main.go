// Command docs is the UC-1 word processor. The device stores documents,
// their pictures and versions; all editing, layout, import and export run
// in the host browser (a ProseMirror bundle built from docs/editor), so the
// device does almost no work.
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
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// maxSave caps a save request: the document, its plain text and the card
// preview, with room for the JSON around them.
const maxSave = maxDoc + maxText + maxPreview + 64<<10

type app struct {
	docs   *store
	assets map[string]*asset // app.js, app.css, chunks/…
	page   []byte
}

// asset is an embedded bundle file. Its gzipped copy is made on first use
// and kept: the bundle is the same public code for everyone.
type asset struct {
	name string
	raw  []byte
	hash string
	once sync.Once
	gz   []byte
}

func main() {
	listen := flag.String("listen", web.EnvOr("DOCS_LISTEN", "127.0.0.1:8312"), "listen address")
	state := flag.String("state", web.EnvOr("DOCS_STATE", "docsdata"), "documents directory")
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
	log.Printf("docs listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir string) (*app, error) {
	s, err := openStore(dir)
	if err != nil {
		return nil, err
	}
	a := &app{docs: s, assets: map[string]*asset{}}
	for _, name := range []string{"app.js", "app.css"} {
		if err := a.addAsset(name); err != nil {
			return nil, err
		}
	}
	chunks, _ := static.ReadDir("static/chunks")
	for _, e := range chunks {
		if err := a.addAsset("chunks/" + e.Name()); err != nil {
			return nil, err
		}
	}
	var page bytes.Buffer
	err = pageTmpl.Execute(&page, map[string]any{
		"JS": a.assets["app.js"].hash, "CSS": a.assets["app.css"].hash, "Style": web.Style,
	})
	if err != nil {
		return nil, err
	}
	a.page = page.Bytes()
	return a, nil
}

func (a *app) addAsset(name string) error {
	raw, err := static.ReadFile("static/" + name)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(raw)
	a.assets[name] = &asset{name: name, raw: raw, hash: hex.EncodeToString(sum[:8])}
	return nil
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.index)
	mux.HandleFunc("GET /app.js", a.serveAsset("app.js"))
	mux.HandleFunc("GET /app.css", a.serveAsset("app.css"))
	mux.HandleFunc("GET /chunks/{name}", func(w http.ResponseWriter, r *http.Request) {
		a.serveAsset("chunks/"+r.PathValue("name"))(w, r)
	})
	mux.HandleFunc("GET /LICENSES.txt", a.licenses)

	mux.HandleFunc("GET /api/me", a.apiMe)
	mux.HandleFunc("GET /api/library", a.apiLibrary)
	mux.HandleFunc("GET /api/search", a.apiSearch)
	mux.HandleFunc("POST /api/docs", a.apiCreate)
	mux.HandleFunc("GET /api/docs/{id}", a.apiRead)
	mux.HandleFunc("PUT /api/docs/{id}", a.apiSave)
	mux.HandleFunc("POST /api/docs/{id}/rename", a.apiRename)
	mux.HandleFunc("POST /api/docs/{id}/move", a.apiMove)
	mux.HandleFunc("POST /api/docs/{id}/duplicate", a.apiDuplicate)
	mux.HandleFunc("POST /api/docs/{id}/delete", a.apiTrash)
	mux.HandleFunc("POST /api/docs/{id}/restore", a.apiRestore)
	mux.HandleFunc("POST /api/docs/{id}/purge", a.apiPurge)
	mux.HandleFunc("POST /api/trash/empty", a.apiEmptyTrash)
	mux.HandleFunc("POST /api/docs/{id}/images", a.apiAddImage)
	mux.HandleFunc("GET /api/docs/{id}/img/{name}", a.apiImage)
	mux.HandleFunc("GET /api/docs/{id}/versions", a.apiVersions)
	mux.HandleFunc("POST /api/docs/{id}/versions", a.apiSaveVersion)
	mux.HandleFunc("GET /api/docs/{id}/versions/{vid}", a.apiReadVersion)
	mux.HandleFunc("POST /api/docs/{id}/versions/{vid}/restore", a.apiRestoreVersion)
	mux.HandleFunc("POST /api/docs/{id}/versions/{vid}/delete", a.apiDeleteVersion)
	mux.HandleFunc("POST /api/folders", a.apiAddFolder)
	mux.HandleFunc("POST /api/folders/{id}/rename", a.apiRenameFolder)
	mux.HandleFunc("POST /api/folders/{id}/delete", a.apiDeleteFolder)
	return web.Guard(mux)
}

func (a *app) index(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(a.page)
}

// serveAsset sends a bundle file. Its URL carries a content hash (chunk
// names, or ?v= for the entry files), so it may be cached for good and
// crosses the USB link once.
func (a *app) serveAsset(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s, ok := a.assets[name]
		if !ok {
			http.NotFound(w, r)
			return
		}
		typ := "text/javascript; charset=utf-8"
		if strings.HasSuffix(name, ".css") {
			typ = "text/css; charset=utf-8"
		}
		web.Headers(w, web.SelfScript)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("Content-Type", typ)
		w.Header().Set("Vary", "Accept-Encoding")
		body := s.raw
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			s.once.Do(func() {
				var gz bytes.Buffer
				zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
				_, _ = zw.Write(s.raw)
				_ = zw.Close()
				s.gz = gz.Bytes()
			})
			w.Header().Set("Content-Encoding", "gzip")
			body = s.gz
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write(body)
	}
}

func (a *app) licenses(w http.ResponseWriter, _ *http.Request) {
	data, _ := static.ReadFile("static/LICENSES.txt")
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write(data)
}

// ---- JSON helpers ------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	status, msg := http.StatusInternalServerError, "The UC-1 could not do that. Try again."
	var tooBig *http.MaxBytesError
	switch {
	case errors.Is(err, errNotFound):
		status, msg = http.StatusNotFound, "That document or folder no longer exists."
	case errors.Is(err, errConflict):
		status, msg = http.StatusConflict, "This document was changed in another window."
	case errors.Is(err, errTooLarge), errors.As(err, &tooBig):
		status, msg = http.StatusRequestEntityTooLarge, "That is too large for the UC-1: documents up to 6 MB, pictures up to 8 MB."
	case errors.Is(err, errBadInput):
		status, msg = http.StatusBadRequest, "The UC-1 could not read that. Reload the page and try again."
	case errors.Is(err, errFull):
		status, msg = http.StatusInsufficientStorage, "There are too many items. Delete some and try again."
	default:
		log.Printf("docs: %v", err)
	}
	writeJSON(w, status, map[string]string{"error": msg})
}

func readJSON(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "JSON expected."})
		return false
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			fail(w, err)
		} else {
			fail(w, errBadInput)
		}
		return false
	}
	return true
}

func docID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if !validID(id) {
		fail(w, errNotFound)
		return "", false
	}
	return id, true
}

// ---- handlers ----------------------------------------------------------------

func (a *app) apiMe(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get("X-Platform-Username")
	if user == "" {
		user = "owner"
	}
	writeJSON(w, http.StatusOK, map[string]string{"user": user})
}

func (a *app) apiLibrary(w http.ResponseWriter, _ *http.Request) {
	folders, docs, deleted := a.docs.library()
	if folders == nil {
		folders = []folder{}
	}
	if docs == nil {
		docs = []meta{}
	}
	if deleted == nil {
		deleted = []meta{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": folders, "docs": docs, "deleted": deleted})
}

func (a *app) apiSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	if len(q) > 200 {
		q = q[:200]
	}
	hits := a.docs.search(q)
	if hits == nil {
		hits = []hit{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"hits": hits})
}

func (a *app) apiCreate(w http.ResponseWriter, r *http.Request) {
	var req saveReq
	if !readJSON(w, r, maxSave, &req) {
		return
	}
	m, err := a.docs.create(&req)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

// apiRead streams document.json inside an envelope with its meta, without
// decoding it.
func (a *app) apiRead(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	m, f, err := a.docs.open(id)
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	head, _ := json.Marshal(m)
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"meta":`))
	_, _ = w.Write(head)
	_, _ = w.Write([]byte(`,"doc":`))
	_, _ = io.Copy(w, f)
	_, _ = w.Write([]byte("}\n"))
}

func (a *app) apiSave(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	var req saveReq
	if !readJSON(w, r, maxSave, &req) {
		return
	}
	m, err := a.docs.save(id, &req)
	if errors.Is(err, errConflict) {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "This document was changed in another window.", "meta": m})
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

type nameReq struct {
	Name   string `json:"name"`
	Title  string `json:"title"`
	Folder string `json:"folder"`
}

func (a *app) apiRename(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	var req nameReq
	if !ok || !readJSON(w, r, 4<<10, &req) {
		return
	}
	m, err := a.docs.rename(id, req.Title)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (a *app) apiMove(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	var req nameReq
	if !ok || !readJSON(w, r, 4<<10, &req) {
		return
	}
	m, err := a.docs.move(id, req.Folder)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

// metaAction wraps the handlers that take only the document id.
func (a *app) metaAction(fn func(id string) (meta, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := docID(w, r)
		if !ok {
			return
		}
		m, err := fn(id)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, m)
	}
}

func (a *app) apiDuplicate(w http.ResponseWriter, r *http.Request) {
	a.metaAction(a.docs.duplicate)(w, r)
}
func (a *app) apiTrash(w http.ResponseWriter, r *http.Request) { a.metaAction(a.docs.trash)(w, r) }
func (a *app) apiRestore(w http.ResponseWriter, r *http.Request) {
	a.metaAction(a.docs.restore)(w, r)
}

func (a *app) apiPurge(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	if err := a.docs.purge(id); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{})
}

func (a *app) apiEmptyTrash(w http.ResponseWriter, _ *http.Request) {
	n, err := a.docs.emptyTrash()
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"removed": n})
}

// apiAddImage stores a picture sent as the raw request body.
func (a *app) apiAddImage(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "image/") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Add a PNG, JPEG, GIF, WebP or SVG picture."})
		return
	}
	name, err := a.docs.addImage(id, http.MaxBytesReader(w, r.Body, maxImage+1))
	if errors.Is(err, errBadInput) {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Add a PNG, JPEG, GIF, WebP or SVG picture."})
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"src": "img/" + name})
}

// apiImage serves a picture. The sandbox CSP keeps an SVG opened on its own
// from running scripts.
func (a *app) apiImage(w http.ResponseWriter, r *http.Request) {
	f, typ, err := a.docs.openImage(r.PathValue("id"), r.PathValue("name"))
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	web.Headers(w, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
	w.Header().Set("Content-Type", typ)
	if info, err := f.Stat(); err == nil {
		w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	}
	_, _ = io.Copy(w, f)
}

func (a *app) apiVersions(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	list, err := a.docs.versions(id)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": list})
}

func (a *app) apiSaveVersion(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	var req nameReq
	if !ok || !readJSON(w, r, 4<<10, &req) {
		return
	}
	v, err := a.docs.saveVersion(id, req.Name)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, v)
}

func (a *app) apiReadVersion(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	f, err := a.docs.openVersion(id, r.PathValue("vid"))
	if err != nil {
		fail(w, errNotFound)
		return
	}
	defer f.Close()
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.Copy(w, f)
}

func (a *app) apiRestoreVersion(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	m, err := a.docs.restoreVersion(id, r.PathValue("vid"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (a *app) apiDeleteVersion(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	if err := a.docs.deleteVersion(id, r.PathValue("vid")); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{})
}

func (a *app) apiAddFolder(w http.ResponseWriter, r *http.Request) {
	var req nameReq
	if !readJSON(w, r, 4<<10, &req) {
		return
	}
	f, err := a.docs.addFolder(req.Name)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (a *app) apiRenameFolder(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	var req nameReq
	if !ok || !readJSON(w, r, 4<<10, &req) {
		return
	}
	if err := a.docs.renameFolder(id, req.Name); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{})
}

func (a *app) apiDeleteFolder(w http.ResponseWriter, r *http.Request) {
	id, ok := docID(w, r)
	if !ok {
		return
	}
	if err := a.docs.deleteFolder(id); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{})
}

var pageTmpl = template.Must(template.New("page").Funcs(web.Funcs()).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Docs</title>
<style>{{.Style}}</style>
<link rel="stylesheet" href="app.css?v={{.CSS}}">
<script type="module" src="app.js?v={{.JS}}"></script>
</head>
<body class="docs">{{bar "Docs" "./"}}{{barEnd}}<div id="app"><p class="boot">Loading Docs…</p></div></body>
</html>
`))
