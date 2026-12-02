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
	bundle asset
	page   []byte
}

type asset struct {
	raw, gz []byte
	hash    string
}

func main() {
	listen := flag.String("listen", web.EnvOr("CODE_LISTEN", "127.0.0.1:8304"), "listen address")
	state := flag.String("state", web.EnvOr("CODE_STATE", "codedata"), "workspace directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	a, err := newApp(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("code listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir string) (*app, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	raw, err := static.ReadFile("static/editor.js")
	if err != nil {
		return nil, err
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	zw.Write(raw)
	zw.Close()
	sum := sha256.Sum256(raw)
	a := &app{ws: &workspace{root: root}, bundle: asset{raw: raw, gz: gz.Bytes(), hash: hex.EncodeToString(sum[:8])}}
	var page bytes.Buffer
	if err := pageTmpl.Execute(&page, map[string]any{"Hash": a.bundle.hash}); err != nil {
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
	mux.HandleFunc("GET /api/files", a.apiFiles)
	return web.Guard(mux)
}

func (a *app) index(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(a.page)
}

// script serves the editor bundle. It is the same public code for every
// user, so unlike app data it may be cached; the URL carries its hash.
func (a *app) script(w http.ResponseWriter, r *http.Request) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Vary", "Accept-Encoding")
	body := a.bundle.raw
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		body = a.bundle.gz
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	_, _ = w.Write(body)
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
	needle := r.URL.Query().Get("q")
	if strings.TrimSpace(needle) == "" || len(needle) > 200 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Type something to search for."})
		return
	}
	matches, truncated := a.ws.search(p, needle, r.URL.Query().Get("case") == "1")
	writeJSON(w, http.StatusOK, map[string]any{"matches": matches, "truncated": truncated})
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

var pageTmpl = template.Must(template.New("page").Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Code</title>
<style>
:root { color-scheme: light dark; --bg:#f6f7f9; --side:#eef0f3; --surface:#fff; --text:#1c1e21; --muted:#5f6672; --border:#d9dde3; --accent:#1f6feb; --sel:#dbe7ff; --bad:#cf222e; font-family: system-ui, sans-serif; font-size: 14px; }
@media (prefers-color-scheme: dark) { :root { --bg:#282c34; --side:#21252b; --surface:#282c34; --text:#e6e8eb; --muted:#9aa3ad; --border:#181a1f; --accent:#4c8dff; --sel:#2c313a; --bad:#f85149; } }
* { box-sizing: border-box; }
html, body, #app { height: 100%; margin: 0; }
body { background: var(--bg); color: var(--text); }
#app { display: grid; grid-template-columns: 260px 1fr; }
.side { background: var(--side); border-right: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; }
.side .head { display: flex; gap: 6px; padding: 8px; }
.side .head select { flex: 1; font: inherit; padding: 4px 6px; background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 6px; }
.home { text-decoration: none; color: var(--muted); font-size: 18px; padding: 0 4px; }
.tools { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 8px 8px; border-bottom: 1px solid var(--border); }
.tool { font: inherit; font-size: 12px; padding: 2px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); cursor: pointer; }
.tree { flex: 1; overflow: auto; padding: 4px 0; }
.tree.drop { outline: 2px dashed var(--accent); outline-offset: -4px; }
.tree ul { list-style: none; margin: 0; padding: 0; }
.node { padding: 3px 8px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.node:hover { background: var(--sel); }
.node.sel { background: var(--sel); outline: 1px solid var(--accent); outline-offset: -1px; }
.node.open { font-weight: 650; }
.tw { display: inline-block; width: 14px; color: var(--muted); }
.foot { padding: 6px 8px; border-top: 1px solid var(--border); }
.link { background: none; border: 0; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; padding: 0; }
.search { padding: 8px; border-bottom: 1px solid var(--border); max-height: 45%; overflow: auto; }
.search form { display: flex; gap: 6px; align-items: center; }
.search input:not([type]) { flex: 1; font: inherit; padding: 4px 6px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); }
.case { font-size: 12px; display: flex; align-items: center; gap: 2px; }
.results { list-style: none; padding: 0; margin: 6px 0 0; font-size: 12px; }
.results li { padding: 4px 2px; cursor: pointer; border-top: 1px solid var(--border); }
.results code { display: block; white-space: pre; overflow: hidden; text-overflow: ellipsis; }
.rp { color: var(--accent); }
main { display: grid; grid-template-rows: auto 1fr auto; min-width: 0; min-height: 0; }
.tabs { display: flex; overflow-x: auto; background: var(--side); border-bottom: 1px solid var(--border); min-height: 34px; }
.tab { display: flex; align-items: center; gap: 6px; padding: 6px 6px 6px 12px; border-right: 1px solid var(--border); cursor: pointer; white-space: nowrap; color: var(--muted); }
.tab.on { background: var(--surface); color: var(--text); }
.tab .dot { color: var(--accent); font-size: 10px; }
.tab .x { border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 16px; line-height: 1; padding: 0 4px; }
.editor { min-height: 0; overflow: hidden; background: var(--surface); }
.editor .cm-editor { height: 100%; }
.editor .cm-scroller { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
.welcome { padding: 48px; color: var(--muted); }
.welcome h2 { color: var(--text); margin-top: 0; }
.status { display: flex; gap: 16px; padding: 3px 10px; font-size: 12px; background: var(--side); border-top: 1px solid var(--border); color: var(--muted); }
.status .grow { flex: 1; }
.msg.bad, .bad { color: var(--bad); }
.muted { color: var(--muted); }
.pad { padding: 12px; }
.qo { position: fixed; inset: 0; background: rgba(0,0,0,.25); display: flex; justify-content: center; align-items: flex-start; padding-top: 10vh; }
.qo[hidden] { display: none; }
.qo-box { width: min(560px, 90vw); background: var(--surface); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.25); overflow: hidden; }
.qo-box input { width: 100%; font: inherit; font-size: 15px; padding: 10px 12px; border: 0; border-bottom: 1px solid var(--border); background: var(--surface); color: var(--text); outline: none; }
.qo-box ul { list-style: none; margin: 0; padding: 4px 0; max-height: 50vh; overflow: auto; }
.qo-box li { padding: 6px 12px; cursor: pointer; font-family: ui-monospace, monospace; font-size: 13px; }
.qo-box li.on, .qo-box li:hover { background: var(--sel); }
@media (max-width: 720px) { #app { grid-template-columns: 1fr; grid-template-rows: 40vh 1fr; } }
</style>
<script src="editor.js?v={{.Hash}}" defer></script>
</head>
<body><div id="app"><p style="padding:24px">Loading the editor…</p></div></body>
</html>
`))
