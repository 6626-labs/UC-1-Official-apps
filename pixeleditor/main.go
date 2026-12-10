// Pixel Editor: a pixel art editor with frames and animation export. Drawing,
// playback and export all happen in the host browser; the device only keeps
// the sprites.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

const (
	csp        = web.SelfScript
	maxRequest = 6 << 20 // under the platform's 8 MB request cap; validate caps the pixels further
)

func handler(state string) http.Handler {
	store := &store{dir: filepath.Join(state, "sprites")}
	files, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}
	index, err := fs.ReadFile(files, "index.html")
	if err != nil {
		panic(err)
	}
	page := []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("Pixel Editor", "./"), 1))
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
			switch {
			case errors.Is(err, errMissing):
				status = http.StatusNotFound
			case errors.Is(err, errStale):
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
	handle("GET /sprites", func(w http.ResponseWriter, _ *http.Request) {
		list, err := store.list()
		reply(w, list, err)
	})
	handle("POST /sprites", func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			Name   string `json:"name"`
			Width  int    `json:"width"`
			Height int    `json:"height"`
			From   string `json:"from"`
		}
		if !body(w, r, &p) {
			return
		}
		name := strings.TrimSpace(p.Name)
		if name == "" {
			name = "Untitled"
		}
		if len(name) > maxName {
			name = name[:maxName]
		}
		out, err := store.create(name, p.Width, p.Height, p.From)
		reply(w, out, err)
	})
	handle("GET /sprites/{id}", func(w http.ResponseWriter, r *http.Request) {
		out, err := store.get(r.PathValue("id"))
		reply(w, out, err)
	})
	handle("PUT /sprites/{id}", func(w http.ResponseWriter, r *http.Request) {
		var v sprite
		if body(w, r, &v) {
			out, err := store.save(r.PathValue("id"), v)
			reply(w, out, err)
		}
	})
	handle("DELETE /sprites/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := store.remove(r.PathValue("id")); err != nil {
			reply(w, nil, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	return mux
}

func main() {
	listen := web.EnvOr("PIXELEDITOR_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	log.Fatal(web.Serve(listen, handler(web.EnvOr("PIXELEDITOR_STATE", "data"))))
}
