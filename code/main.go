// Command code is a lightweight browser code editor for files kept on the
// UC-1. The device only stores and serves files; editing runs in the host
// browser with CodeMirror, so it costs almost nothing on the device.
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
	"path/filepath"
	"strconv"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

const maxUpload = 9 << 20

type app struct {
	ws     *workspace
	git    *gitOps
	bundle asset // editor.js
	css    asset // editor.css
	page   []byte
}

type asset struct {
	raw, gz []byte
	hash    string
}

func main() {
	listen := flag.String("listen", web.EnvOr("CODE_LISTEN", "127.0.0.1:8304"), "listen address")
	state := flag.String("state", web.EnvOr("CODE_STATE", "codedata"), "workspace directory")
	link := flag.String("git-link", web.EnvOr("CODE_GIT_LINK", "/run/uc1/links/git.sock"), "socket to the Git app (platform app link)")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	a, err := newApp(*state, *link)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("code listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir, link string) (*app, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	js, err := loadAsset("static/editor.js")
	if err != nil {
		return nil, err
	}
	css, err := loadAsset("static/editor.css")
	if err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	ws := &workspace{root: root}
	a := &app{ws: ws, bundle: js, css: css, git: &gitOps{ws: ws, dir: abs, link: newGitLink(link)}}
	var page bytes.Buffer
	if err := pageTmpl.Execute(&page, map[string]any{"Hash": a.bundle.hash, "CSSHash": a.css.hash, "Style": web.Style}); err != nil {
		return nil, err
	}
	a.page = page.Bytes()
	return a, nil
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.index)
	mux.HandleFunc("GET /editor.js", a.script)
	mux.HandleFunc("GET /editor.css", a.style)
	mux.HandleFunc("GET /LICENSES.txt", a.licenses)
	mux.HandleFunc("GET /api/projects", a.apiProjects)
	mux.HandleFunc("POST /api/projects", a.apiNewProject)
	mux.HandleFunc("GET /api/list", a.apiList)
	mux.HandleFunc("GET /api/file", a.apiRead)
	mux.HandleFunc("PUT /api/file", a.apiWrite)
	mux.HandleFunc("POST /api/new", a.apiNew)
	mux.HandleFunc("POST /api/mkdir", a.apiMkdir)
	mux.HandleFunc("POST /api/rename", a.apiRename)
	mux.HandleFunc("POST /api/delete", a.apiDelete)
	mux.HandleFunc("POST /api/upload", a.apiUpload)
	mux.HandleFunc("GET /api/download", a.apiDownload)
	mux.HandleFunc("GET /api/search", a.apiSearch)
	mux.HandleFunc("POST /api/replace", a.apiReplace)
	mux.HandleFunc("GET /api/stat", a.apiStat)
	mux.HandleFunc("GET /api/raw", a.apiRaw)
	a.gitRoutes(mux)
	mux.HandleFunc("GET /api/files", a.apiFiles)
	return web.Guard(mux)
}

func (a *app) index(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(a.page)
}

// loadAsset reads an embedded file and keeps a gzipped copy and a short
// content hash for its cache-busting URL.
func loadAsset(name string) (asset, error) {
	raw, err := static.ReadFile(name)
	if err != nil {
		return asset{}, err
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	zw.Write(raw)
	zw.Close()
	sum := sha256.Sum256(raw)
	return asset{raw: raw, gz: gz.Bytes(), hash: hex.EncodeToString(sum[:8])}, nil
}

// serve sends a bundle file. It is the same public code for every user, so
// unlike app data it may be cached; the URL carries its hash.
func (s asset) serve(w http.ResponseWriter, r *http.Request, typ string) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Vary", "Accept-Encoding")
	body := s.raw
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		body = s.gz
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	_, _ = w.Write(body)
}

func (a *app) script(w http.ResponseWriter, r *http.Request) {
	a.bundle.serve(w, r, "text/javascript; charset=utf-8")
}

func (a *app) style(w http.ResponseWriter, r *http.Request) {
	a.css.serve(w, r, "text/css; charset=utf-8")
}

func (a *app) licenses(w http.ResponseWriter, _ *http.Request) {
	data, _ := static.ReadFile("static/LICENSES.txt")
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write(data)
}

// ---- JSON API -------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	status, msg := http.StatusInternalServerError, "The UC-1 could not do that."
	switch {
	case errors.Is(err, errBadPath), strings.Contains(err.Error(), "path escapes from parent"):
		status, msg = http.StatusBadRequest, "That path is not allowed."
	case errors.Is(err, fs.ErrNotExist):
		status, msg = http.StatusNotFound, "That file or folder does not exist."
	case errors.Is(err, fs.ErrExist):
		status, msg = http.StatusConflict, "Something with that name already exists."
	case errors.Is(err, errConflict):
		status, msg = http.StatusConflict, "The file changed since it was opened."
	case errors.Is(err, errNotText):
		status, msg = http.StatusUnsupportedMediaType, "That is not a text file."
	case errors.Is(err, errNoLink):
		status, msg = http.StatusServiceUnavailable, "The Git app is not installed or not running."
	case errors.As(err, new(gitErr)):
		status, msg = http.StatusBadRequest, err.Error()
	case errors.Is(err, errBadQuery):
		status, msg = http.StatusBadRequest, "The search pattern is not valid."
	case errors.Is(err, errTooBig):
		status, msg = http.StatusRequestEntityTooLarge, "The file is larger than 2 MB. Download it instead."
	default:
		log.Printf("code: %v", err)
	}
	writeJSON(w, status, map[string]string{"error": msg})
}

func pathParam(r *http.Request, key string) (string, error) {
	return clean(r.URL.Query().Get(key))
}

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "JSON expected."})
		return false
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxEditable+(64<<10))).Decode(v); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request could not be read."})
		return false
	}
	return true
}

func (a *app) apiProjects(w http.ResponseWriter, _ *http.Request) {
	list, err := a.ws.projects()
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *app) apiNewProject(w http.ResponseWriter, r *http.Request) {
	var req struct{ Name string }
	if !readJSON(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.Name)
	if !validName(name) || strings.HasPrefix(name, ".") {
		fail(w, errBadPath)
		return
	}
	if err := a.ws.root.Mkdir(name, 0o755); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"name": name})
}

func (a *app) apiList(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	list, err := a.ws.list(p)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *app) apiRead(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	content, mtime, err := a.ws.read(p)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"content": content, "mtime": mtime})
}

func (a *app) apiWrite(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil || !strings.Contains(p, "/") {
		fail(w, errBadPath)
		return
	}
	var req struct {
		Content string `json:"content"`
		Base    string `json:"base"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	mtime, err := a.ws.write(p, req.Content, req.Base)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"mtime": mtime})
}

type pathReq struct {
	Path string `json:"path"`
}

// inProject checks a path that must sit inside a project, not be one.
func inProject(p string) (string, error) {
	c, err := clean(p)
	if err != nil || !strings.Contains(c, "/") {
		return "", errBadPath
	}
	return c, nil
}

func (a *app) apiNew(w http.ResponseWriter, r *http.Request) {
	var req pathReq
	if !readJSON(w, r, &req) {
		return
	}
	p, err := inProject(req.Path)
	if err == nil {
		err = a.ws.root.MkdirAll(path.Dir(p), 0o755)
	}
	if err == nil {
		err = a.ws.create(p)
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"path": p})
}

func (a *app) apiMkdir(w http.ResponseWriter, r *http.Request) {
	var req pathReq
	if !readJSON(w, r, &req) {
		return
	}
	p, err := inProject(req.Path)
	if err == nil {
		if a.ws.exists(p) {
			err = fs.ErrExist
		} else {
			err = a.ws.root.MkdirAll(p, 0o755)
		}
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"path": p})
}

func (a *app) apiRename(w http.ResponseWriter, r *http.Request) {
	var req struct{ From, To string }
	if !readJSON(w, r, &req) {
		return
	}
	from, err1 := inProject(req.From)
	to, err2 := inProject(req.To)
	if err1 != nil || err2 != nil || strings.HasPrefix(to+"/", from+"/") {
		fail(w, errBadPath)
		return
	}
	if a.ws.exists(to) {
		fail(w, fs.ErrExist)
		return
	}
	if err := a.ws.root.Rename(from, to); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"path": to})
}

func (a *app) apiDelete(w http.ResponseWriter, r *http.Request) {
	var req pathReq
	if !readJSON(w, r, &req) {
		return
	}
	p, err := clean(req.Path)
	if err != nil {
		fail(w, err)
		return
	}
	if !a.ws.exists(p) {
		fail(w, fs.ErrNotExist)
		return
	}
	if err := a.ws.root.RemoveAll(p); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{})
}

func (a *app) apiUpload(w http.ResponseWriter, r *http.Request) {
	dir, err := pathParam(r, "dir")
	if err != nil {
		fail(w, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload)
	mr, err := r.MultipartReader()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The upload could not be read."})
		return
	}
	count := 0
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Uploads are limited to 8 MB at a time."})
			return
		}
		name := path.Base(strings.ReplaceAll(part.FileName(), "\\", "/"))
		if part.FormName() != "file" || !validName(name) {
			part.Close()
			continue
		}
		f, err := a.ws.root.OpenFile(dir+"/"+name, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
		if err != nil {
			part.Close()
			fail(w, err)
			return
		}
		_, err = io.Copy(f, part)
		f.Close()
		part.Close()
		if err != nil {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Uploads are limited to 8 MB at a time."})
			return
		}
		count++
	}
	writeJSON(w, http.StatusOK, map[string]int{"count": count})
}

func (a *app) apiDownload(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	info, err := a.ws.root.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	web.Headers(w, web.NoScript)
	if info.IsDir() {
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", hold.Attachment(path.Base(p)+".zip"))
		_ = a.ws.zipDir(p, w)
		return
	}
	f, err := a.ws.root.Open(p)
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", hold.Attachment(path.Base(p)))
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	_, _ = io.Copy(w, f)
}

func (a *app) apiSearch(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	v := r.URL.Query()
	q := query{Text: v.Get("q"), MatchCase: v.Get("case") == "1", Word: v.Get("word") == "1", Regex: v.Get("regex") == "1", Include: v.Get("include"), Exclude: v.Get("exclude")}
	matches, truncated, err := a.ws.search(p, q)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"matches": matches, "truncated": truncated})
}

// apiReplace replaces every match of a search in the listed files of a
// project. The editor sends only the files the person kept in the results.
func (a *app) apiReplace(w http.ResponseWriter, r *http.Request) {
	var req struct {
		query
		Path    string   `json:"path"`
		Replace string   `json:"replace"`
		Files   []string `json:"files"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	p, err := clean(req.Path)
	if err != nil {
		fail(w, err)
		return
	}
	changed, count, err := a.ws.replace(p, req.query, req.Replace, req.Files)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"files": changed, "replacements": count})
}

// apiStat reports a file's content version without sending the content, so
// the editor can notice files that changed on the device.
func (a *app) apiStat(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	info, err := a.ws.root.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	if info.IsDir() || info.Size() > maxEditable {
		writeJSON(w, http.StatusOK, map[string]string{"mtime": ""})
		return
	}
	data, err := a.ws.root.ReadFile(p)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"mtime": version(data)})
}

// imageTypes are the files the editor previews instead of editing.
var imageTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".bmp": "image/bmp", ".ico": "image/x-icon", ".avif": "image/avif",
	".svg": "image/svg+xml",
}

// apiRaw serves an image for the preview. The sandbox CSP keeps an SVG
// opened on its own from running scripts.
func (a *app) apiRaw(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	typ, ok := imageTypes[strings.ToLower(path.Ext(p))]
	if !ok {
		fail(w, errNotText)
		return
	}
	data, err := a.ws.root.ReadFile(p)
	if err != nil {
		fail(w, err)
		return
	}
	web.Headers(w, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	_, _ = w.Write(data)
}

func (a *app) apiFiles(w http.ResponseWriter, r *http.Request) {
	p, err := pathParam(r, "path")
	if err != nil {
		fail(w, err)
		return
	}
	files, truncated := a.ws.files(p)
	writeJSON(w, http.StatusOK, map[string]any{"files": files, "truncated": truncated})
}

var pageTmpl = template.Must(template.New("page").Funcs(web.Funcs()).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Code</title>
<style>{{.Style}}</style>
<link rel="stylesheet" href="editor.css?v={{.CSSHash}}">
<script src="editor.js?v={{.Hash}}" defer></script>
</head>
<body class="code">{{bar "Code" "./"}}{{barEnd}}<div id="app" class="wb"><p class="loading">Loading the editor…</p></div></body>
</html>
`))
