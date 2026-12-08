// Diagrams: Mermaid text diagrams and a drag-and-drop canvas, kept on the
// device. Rendering happens in the host browser.
package main

import (
	"crypto/sha256"
	"embed"
	"encoding/base64"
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

//go:embed mermaid/mermaid.min.js
var mermaidJS []byte

//go:embed renderer.js
var rendererJS []byte

const csp = web.SelfScript + "; font-src 'self'; frame-src 'self'"

func hash(b []byte) string {
	sum := sha256.Sum256(b)
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}

// The renderer is one page with its two scripts inline, allowed by their
// hashes. "sandbox allow-scripts" gives it no origin even if opened directly,
// and nothing in it may load or send anything. A hostile diagram that breaks
// Mermaid therefore reaches neither the dashboard nor any app.
var rendererCSP = "default-src 'none'; script-src " + hash(mermaidJS) + " " + hash(rendererJS) +
	"; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts"

func renderer(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, rendererCSP)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	for _, part := range [][]byte{
		[]byte("<!doctype html><meta charset=\"utf-8\"><title>renderer</title><body><script>"), mermaidJS,
		[]byte("</script><script>"), rendererJS, []byte("</script>"),
	} {
		if _, err := w.Write(part); err != nil {
			return
		}
	}
}

func handler(state string) http.Handler {
	docs := &store{dir: filepath.Join(state, "diagrams")}
	files, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}
	index, err := fs.ReadFile(files, "index.html")
	if err != nil {
		panic(err)
	}
	page := []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("Diagrams", "./"), 1))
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
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(v) != nil {
			http.Error(w, "the request is too large or malformed", http.StatusBadRequest)
			return false
		}
		return true
	}

	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /renderer", renderer)
	handle("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(page)
	})
	handle("GET /style.css", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(web.CSS))
	})
	handle("GET /static/", func(w http.ResponseWriter, r *http.Request) { assets.ServeHTTP(w, r) })
	handle("GET /docs", func(w http.ResponseWriter, _ *http.Request) {
		list, err := docs.list()
		reply(w, list, err)
	})
	handle("POST /docs", func(w http.ResponseWriter, r *http.Request) {
		var d diagram
		if body(w, r, &d) {
			out, err := docs.create(d)
			reply(w, out, err)
		}
	})
	handle("GET /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		d, err := docs.get(r.PathValue("id"))
		reply(w, d, err)
	})
	handle("GET /docs/{id}/versions", func(w http.ResponseWriter, r *http.Request) {
		v, err := docs.versions(r.PathValue("id"))
		reply(w, v, err)
	})
	handle("PATCH /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		var c change
		if body(w, r, &c) {
			d, err := docs.update(r.PathValue("id"), c)
			reply(w, d, err)
		}
	})
	handle("DELETE /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := docs.remove(r.PathValue("id")); err != nil {
			reply(w, nil, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	return mux
}

func main() {
	listen := web.EnvOr("DIAGRAMS_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	log.Fatal(web.Serve(listen, handler(web.EnvOr("DIAGRAMS_STATE", "data"))))
}
