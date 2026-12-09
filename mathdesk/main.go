// Math Desk: a technical computing workspace. Calculations run in the host browser
// (GNU Octave compiled to WebAssembly, in a worker); the device only stores projects.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// 'wasm-unsafe-eval' allows WebAssembly only, not JavaScript eval. The owner
// approved it for this app on 2026-12-08, as for PDF Editor.
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"

func handler(state string) http.Handler {
	_ = mime.AddExtensionType(".wasm", "application/wasm")
	docs := &store{dir: filepath.Join(state, "projects")}
	files, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}
	index, err := fs.ReadFile(files, "index.html")
	if err != nil {
		panic(err)
	}
	page := []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("Math Desk", "./"), 1))
	assets := http.StripPrefix("/static/", http.FileServerFS(files))

	mux := http.NewServeMux()
	handle := func(pattern string, fn http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			web.Headers(w, csp)
			fn(w, r)
		})
	}
	reply := func(w http.ResponseWriter, v any, err error) {
		if err != nil {
			status := http.StatusUnprocessableEntity
			if errors.Is(err, errMissing) {
				status = http.StatusNotFound
			} else if errors.Is(err, errStale) {
				status = http.StatusConflict
			}
			http.Error(w, err.Error(), status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	body := func(w http.ResponseWriter, r *http.Request, v any) bool {
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest)).Decode(v) != nil {
			http.Error(w, "the request is too large or malformed", http.StatusBadRequest)
			return false
		}
		return true
	}

	mux.HandleFunc("GET /healthz", web.Healthz)
	handle("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(page)
	})
	handle("GET /style.css", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(web.CSS))
	})
	handle("GET /static/", func(w http.ResponseWriter, r *http.Request) { assets.ServeHTTP(w, r) })
	// Panel sizes and command history: kept here, never on the host.
	settings := filepath.Join(state, "settings.json")
	handle("GET /settings", func(w http.ResponseWriter, _ *http.Request) {
		raw, err := os.ReadFile(settings)
		if err != nil {
			raw = []byte("{}")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(raw)
	})
	handle("PUT /settings", func(w http.ResponseWriter, r *http.Request) {
		var v map[string]json.RawMessage
		if !body(w, r, &v) {
			return
		}
		raw, err := json.Marshal(v)
		if err == nil && len(raw) > maxSettings {
			err = errors.New("the settings are too large")
		}
		if err == nil {
			err = os.MkdirAll(state, 0o700)
		}
		if err == nil {
			err = web.AtomicWrite(settings, raw, 0o600)
		}
		if err != nil {
			reply(w, nil, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handle("GET /docs", func(w http.ResponseWriter, _ *http.Request) {
		list, err := docs.list()
		reply(w, list, err)
	})
	handle("POST /docs", func(w http.ResponseWriter, r *http.Request) {
		var p project
		if body(w, r, &p) {
			out, err := docs.create(p.Name)
			reply(w, out, err)
		}
	})
	handle("GET /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		p, err := docs.get(r.PathValue("id"))
		reply(w, p, err)
	})
	handle("PATCH /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		var c change
		if body(w, r, &c) {
			p, err := docs.update(r.PathValue("id"), c)
			p.Content, p.Thumb = "", ""
			reply(w, p, err)
		}
	})
	handle("DELETE /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := docs.remove(r.PathValue("id")); err != nil {
			reply(w, nil, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handle("GET /docs/{id}/versions", func(w http.ResponseWriter, r *http.Request) {
		v, err := docs.versions(r.PathValue("id"))
		reply(w, v, err)
	})
	handle("GET /docs/{id}/versions/{n}", func(w http.ResponseWriter, r *http.Request) {
		v, err := docs.version(r.PathValue("id"), r.PathValue("n"))
		reply(w, v, err)
	})
	handle("POST /docs/{id}/blobs", func(w http.ResponseWriter, r *http.Request) {
		hash, err := docs.putBlob(r.PathValue("id"), http.MaxBytesReader(w, r.Body, maxPart))
		reply(w, map[string]string{"hash": hash}, err)
	})
	handle("GET /docs/{id}/blobs/{hash}", func(w http.ResponseWriter, r *http.Request) {
		path, err := docs.blobPath(r.PathValue("id"), r.PathValue("hash"))
		if err != nil {
			reply(w, nil, err)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeFile(w, r, path)
	})
	return mux
}

func main() {
	listen := web.EnvOr("MATHDESK_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	log.Fatal(web.Serve(listen, handler(web.EnvOr("MATHDESK_STATE", "data"))))
}
