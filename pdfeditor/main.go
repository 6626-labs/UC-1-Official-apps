// PDF Editor: the device keeps your documents; the PDF engine (PDFium, as
// WebAssembly) runs in the host browser.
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
	"strconv"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// 'wasm-unsafe-eval' allows WebAssembly only, not JavaScript eval. The owner
// approved it for this app on 2026-12-08.
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"

func handler(state string) http.Handler {
	docs := &store{dir: state}
	files, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}
	index, err := fs.ReadFile(files, "index.html")
	if err != nil {
		panic(err)
	}
	page := []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("PDF Editor", "./"), 1))
	assets := http.StripPrefix("/static/", http.FileServerFS(files))
	_ = mime.AddExtensionType(".wasm", "application/wasm")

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
			}
			http.Error(w, err.Error(), status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	body := func(w http.ResponseWriter, r *http.Request, v any) bool {
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(v) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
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
	handle("GET /docs", func(w http.ResponseWriter, _ *http.Request) {
		list, err := docs.list()
		reply(w, list, err)
	})
	handle("POST /docs", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Name string }
		if body(w, r, &in) {
			d, err := docs.create(in.Name)
			reply(w, d, err)
		}
	})
	handle("PUT /docs/{id}/upload", func(w http.ResponseWriter, r *http.Request) {
		offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
		if err != nil || offset < 0 {
			http.Error(w, "bad offset", http.StatusBadRequest)
			return
		}
		n, err := docs.chunk(r.PathValue("id"), offset, r.Body)
		reply(w, map[string]int64{"received": n}, err)
	})
	handle("POST /docs/{id}/commit", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Size int64
			Base int
			Note string
		}
		if body(w, r, &in) {
			d, err := docs.commit(r.PathValue("id"), in.Size, in.Base, in.Note)
			reply(w, d, err)
		}
	})
	handle("GET /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		d, err := docs.update(r.PathValue("id"), func(*document) error { return nil })
		reply(w, d, err)
	})
	handle("GET /docs/{id}/file", func(w http.ResponseWriter, r *http.Request) {
		n, _ := strconv.Atoi(r.URL.Query().Get("v"))
		f, d, err := docs.file(r.PathValue("id"), n)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Type", "application/pdf")
		// Always a download: the host must not open it inside this origin.
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": d.Name}))
		http.ServeContent(w, r, "", time.Time{}, f)
	})
	handle("PATCH /docs/{id}", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Name    *string
			Trashed *bool
		}
		if !body(w, r, &in) {
			return
		}
		d, err := docs.update(r.PathValue("id"), func(d *document) error {
			if in.Name != nil {
				name, err := cleanName(*in.Name)
				if err != nil {
					return err
				}
				d.Name = name
			}
			if in.Trashed != nil {
				d.Trashed = *in.Trashed
			}
			return nil
		})
		reply(w, d, err)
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
	listen := web.EnvOr("PDF_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	log.Fatal(web.Serve(listen, handler(web.EnvOr("PDF_STATE", "data"))))
}
