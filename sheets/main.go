// Command sheets is the spreadsheet of the UC-1 office suite. The device
// keeps the workbook library (folders, versions, Recently deleted) and the
// workbooks themselves; everything else (the grid, formulas, charts, Excel
// import and export) runs in the host browser from an embedded bundle.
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
	"os"
	"path"
	"runtime/debug"
	"strconv"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

type asset struct {
	raw, gz []byte
	hash    string
	typ     string
}

type app struct {
	store  *store
	assets map[string]*asset
	page   []byte
}

func main() {
	listen := flag.String("listen", web.EnvOr("SHEETS_LISTEN", "127.0.0.1:8313"), "listen address")
	state := flag.String("state", web.EnvOr("SHEETS_STATE", "sheetsdata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's 48 MiB limit.
		debug.SetMemoryLimit(32 << 20)
	}
	a, err := newApp(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("sheets listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir string) (*app, error) {
	s, err := openStore(dir)
	if err != nil {
		return nil, err
	}
	a := &app{store: s, assets: map[string]*asset{}}
	entries, err := fs.ReadDir(static, "static")
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		raw, err := static.ReadFile("static/" + e.Name())
		if err != nil {
			return nil, err
		}
		a.assets[e.Name()] = newAsset(e.Name(), raw)
	}
	for _, need := range []string{"sheets.js", "sheets.css"} {
		if a.assets[need] == nil {
			return nil, errors.New("missing static/" + need)
		}
	}
	url := func(name string) string {
		if as := a.assets[name]; as != nil {
			return "static/" + name + "?v=" + as.hash
		}
		return ""
	}
	var page bytes.Buffer
	if err := pageTmpl.Execute(&page, map[string]any{
		"JS": url("sheets.js"), "CSS": url("sheets.css"), "XLSX": url("xlsx.js"),
		"Style": web.Style,
	}); err != nil {
		return nil, err
	}
	a.page = page.Bytes()
	return a, nil
}

func newAsset(name string, raw []byte) *asset {
	typ := "application/octet-stream"
	switch path.Ext(name) {
	case ".js":
		typ = "text/javascript; charset=utf-8"
	case ".css":
		typ = "text/css; charset=utf-8"
	case ".txt":
		typ = "text/plain; charset=utf-8"
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	_, _ = zw.Write(raw)
	_ = zw.Close()
	sum := sha256.Sum256(raw)
	return &asset{raw: raw, gz: gz.Bytes(), hash: hex.EncodeToString(sum[:8]), typ: typ}
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.index)
	mux.HandleFunc("GET /static/{name}", a.static)
	mux.HandleFunc("GET /LICENSES.txt", func(w http.ResponseWriter, r *http.Request) {
		r.SetPathValue("name", "LICENSES.txt")
		a.static(w, r)
	})

	mux.HandleFunc("GET /api/library", a.with(a.apiLibrary))
	mux.HandleFunc("POST /api/folders", a.with(a.apiAddFolder))
	mux.HandleFunc("POST /api/folders/{fid}/rename", a.with(a.apiRenameFolder))
	mux.HandleFunc("POST /api/folders/{fid}/delete", a.with(a.apiDeleteFolder))

	mux.HandleFunc("POST /api/books", a.with(a.apiCreate))
	mux.HandleFunc("GET /api/books/{id}", a.with(a.apiGet))
	mux.HandleFunc("POST /api/books/{id}/update", a.with(a.apiUpdate))
	mux.HandleFunc("POST /api/books/{id}/duplicate", a.with(a.apiDuplicate))
	mux.HandleFunc("POST /api/books/{id}/delete", a.with(a.apiTrash(true)))
	mux.HandleFunc("POST /api/books/{id}/restore", a.with(a.apiTrash(false)))
	mux.HandleFunc("POST /api/books/{id}/purge", a.with(a.apiPurge))
	mux.HandleFunc("GET /api/books/{id}/snapshot", a.with(a.apiFile("snapshot")))
	mux.HandleFunc("GET /api/books/{id}/journal", a.with(a.apiFile("journal")))
	mux.HandleFunc("GET /api/books/{id}/thumb", a.with(a.apiFile("thumb")))
	mux.HandleFunc("POST /api/books/{id}/patch", a.with(a.apiPatch))
	mux.HandleFunc("PUT /api/books/{id}/snapshot", a.with(a.apiSnapshot))
	mux.HandleFunc("PUT /api/books/{id}/thumb", a.with(a.apiThumb))
	mux.HandleFunc("GET /api/books/{id}/versions", a.with(a.apiVersions))
	mux.HandleFunc("POST /api/books/{id}/versions", a.with(a.apiAddVersion))
	mux.HandleFunc("POST /api/books/{id}/versions/{vid}/restore", a.with(a.apiRestoreVersion))
	mux.HandleFunc("POST /api/books/{id}/versions/{vid}/rename", a.with(a.apiRenameVersion))
	mux.HandleFunc("POST /api/books/{id}/versions/{vid}/delete", a.with(a.apiDeleteVersion))
	return web.Guard(mux)
}

func (a *app) index(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(a.page)
}

// static serves the bundle. It is the same public code for everyone, so it
// may be cached; its URL carries a content hash.
func (a *app) static(w http.ResponseWriter, r *http.Request) {
	as := a.assets[r.PathValue("name")]
	if as == nil {
		http.NotFound(w, r)
		return
	}
	web.Headers(w, web.NoScript)
	if r.URL.Query().Get("v") == as.hash {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	w.Header().Set("Content-Type", as.typ)
	w.Header().Set("Vary", "Accept-Encoding")
	body := as.raw
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		body = as.gz
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	_, _ = w.Write(body)
}

// ---- JSON API ---------------------------------------------------------------

type handlerFunc func(w http.ResponseWriter, r *http.Request, l *lib)

// with finds the person's library.
func (a *app) with(h handlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := r.Header.Get("X-Platform-User-Id")
		if user == "" {
			user = r.Header.Get("X-Platform-Username")
		}
		l, err := a.store.lib(user)
		if err != nil {
			log.Printf("library: %v", err)
			fail(w, err)
			return
		}
		h(w, r, l)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	status, msg := http.StatusInternalServerError, "The UC-1 could not do that. Try again."
	switch {
	case errors.Is(err, errNotFound):
		status, msg = http.StatusNotFound, "That workbook or folder no longer exists."
	case errors.Is(err, errConflict):
		status, msg = http.StatusConflict, "This workbook was changed in another window. Reload to see the latest version."
	case errors.Is(err, errCompact):
		status, msg = http.StatusRequestEntityTooLarge, "compact"
	case errors.Is(err, errTooLarge):
		status, msg = http.StatusRequestEntityTooLarge, "That is too large for one workbook (64 MB compressed)."
	case errors.Is(err, errBadInput):
		status, msg = http.StatusBadRequest, "That request was not understood."
	case errors.Is(err, errFull):
		status, msg = http.StatusUnprocessableEntity, "The limit was reached. Delete something first."
	default:
		log.Printf("error: %v", err)
	}
	writeJSON(w, status, map[string]string{"error": msg})
}

// readJSON decodes a small JSON body. Writes must say application/json, which
// a plain cross-site form cannot.
func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		fail(w, errBadInput)
		return false
	}
	return true
}

func (a *app) apiLibrary(w http.ResponseWriter, _ *http.Request, l *lib) {
	writeJSON(w, http.StatusOK, l.list())
}

func (a *app) apiAddFolder(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct{ Name string }
	if !readJSON(w, r, &in) {
		return
	}
	f, err := l.addFolder(in.Name)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (a *app) apiRenameFolder(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct{ Name string }
	if !readJSON(w, r, &in) {
		return
	}
	if err := l.renameFolder(r.PathValue("fid"), in.Name); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) apiDeleteFolder(w http.ResponseWriter, r *http.Request, l *lib) {
	if err := l.deleteFolder(r.PathValue("fid")); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) apiCreate(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct{ Name, Folder string }
	if !readJSON(w, r, &in) {
		return
	}
	b, err := l.create(in.Name, in.Folder)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, b)
}

func (a *app) apiGet(w http.ResponseWriter, r *http.Request, l *lib) {
	b, err := l.get(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (a *app) apiUpdate(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct{ Name, Folder *string }
	if !readJSON(w, r, &in) {
		return
	}
	b, err := l.update(r.PathValue("id"), in.Name, in.Folder)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (a *app) apiDuplicate(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct{ Name string }
	if !readJSON(w, r, &in) {
		return
	}
	b, err := l.duplicate(r.PathValue("id"), in.Name)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, b)
}

func (a *app) apiTrash(deleted bool) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request, l *lib) {
		if r.Header.Get("Content-Type") != "application/json" {
			writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
			return
		}
		if err := l.trash(r.PathValue("id"), deleted); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func (a *app) apiPurge(w http.ResponseWriter, r *http.Request, l *lib) {
	if r.Header.Get("Content-Type") != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
		return
	}
	if err := l.purge(r.PathValue("id")); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// apiFile streams a snapshot (gzipped JSON, decoded by the browser itself),
// the journal or the preview picture.
func (a *app) apiFile(which string) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request, l *lib) {
		f, b, err := l.open(r.PathValue("id"), which)
		if errors.Is(err, errNotFound) && b.ID != "" && which != "thumb" {
			web.Headers(w, web.NoScript)
			w.Header().Set("X-Rev", strconv.FormatInt(b.Rev, 10))
			w.Header().Set("X-Gen", strconv.FormatInt(b.Gen, 10))
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		defer f.Close()
		web.Headers(w, web.NoScript)
		h := w.Header()
		h.Set("X-Rev", strconv.FormatInt(b.Rev, 10))
		h.Set("X-Gen", strconv.FormatInt(b.Gen, 10))
		h.Set("X-Snap-Rev", strconv.FormatInt(b.SnapRev, 10))
		switch which {
		case "snapshot":
			h.Set("Content-Type", "application/json")
			h.Set("Content-Encoding", "gzip")
		case "journal":
			h.Set("Content-Type", "application/x-ndjson")
		case "thumb":
			h.Set("Content-Type", "image/png")
		}
		if st, err := f.Stat(); err == nil {
			h.Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		}
		_, _ = io.Copy(w, f)
	}
}

func intParam(r *http.Request, name string) (int64, bool) {
	v, err := strconv.ParseInt(r.URL.Query().Get(name), 10, 64)
	return v, err == nil && v >= 0
}

func (a *app) apiPatch(w http.ResponseWriter, r *http.Request, l *lib) {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
		return
	}
	gen, ok1 := intParam(r, "gen")
	rev, ok2 := intParam(r, "rev")
	if !ok1 || !ok2 {
		fail(w, errBadInput)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxPatch+1)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		fail(w, errCompact)
		return
	}
	b, err := l.appendPatch(r.PathValue("id"), gen, rev, body)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (a *app) apiSnapshot(w http.ResponseWriter, r *http.Request, l *lib) {
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send the snapshot as bytes."})
		return
	}
	q := r.URL.Query()
	gen, ok1 := intParam(r, "gen")
	rev, ok2 := intParam(r, "rev")
	part, ok3 := intParam(r, "part")
	parts, ok4 := intParam(r, "parts")
	if !ok1 || !ok2 || !ok3 || !ok4 {
		fail(w, errBadInput)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxPart+1)
	b, done, err := l.putPart(r.PathValue("id"), q.Get("upload"), gen, rev, int(part), int(parts), r.Body)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": b, "done": done})
}

func (a *app) apiThumb(w http.ResponseWriter, r *http.Request, l *lib) {
	if r.Header.Get("Content-Type") != "image/png" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send a PNG."})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxThumb+1)
	png, err := io.ReadAll(r.Body)
	if err != nil {
		fail(w, errTooLarge)
		return
	}
	if err := l.setThumb(r.PathValue("id"), png); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) apiVersions(w http.ResponseWriter, r *http.Request, l *lib) {
	vs, err := l.versions(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, vs)
}

func (a *app) apiAddVersion(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct {
		Name string
		Auto bool
	}
	if !readJSON(w, r, &in) {
		return
	}
	v, err := l.addVersion(r.PathValue("id"), in.Name, in.Auto)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"version": v})
}

func (a *app) apiRestoreVersion(w http.ResponseWriter, r *http.Request, l *lib) {
	if r.Header.Get("Content-Type") != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
		return
	}
	b, err := l.restoreVersion(r.PathValue("id"), r.PathValue("vid"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (a *app) apiRenameVersion(w http.ResponseWriter, r *http.Request, l *lib) {
	var in struct{ Name string }
	if !readJSON(w, r, &in) {
		return
	}
	if err := l.renameVersion(r.PathValue("id"), r.PathValue("vid"), in.Name); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) apiDeleteVersion(w http.ResponseWriter, r *http.Request, l *lib) {
	if r.Header.Get("Content-Type") != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
		return
	}
	if err := l.deleteVersion(r.PathValue("id"), r.PathValue("vid")); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

var pageTmpl = template.Must(template.New("page").Funcs(web.Funcs()).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sheets</title>
<style>{{.Style}}</style>
<link rel="stylesheet" href="{{.CSS}}">
<script src="{{.JS}}" defer></script>
</head>
<body class="sheets" data-xlsx="{{.XLSX}}">{{bar "Sheets" "./"}}{{barEnd}}<div id="app"><p class="boot">Loading Sheets…</p></div></body>
</html>
`))
