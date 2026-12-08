// Toolbox: offline utilities. Most run in the host browser; hashing and
// signature tools run on the device. Nothing typed in is stored.
package main

import (
	"embed"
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

// The brand fonts are served by the app itself.
const csp = web.SelfScript + "; font-src 'self'"

func handler(state string) http.Handler {
	fav := &favourites{path: filepath.Join(state, "favourites.json")}
	files, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}
	index, err := fs.ReadFile(files, "index.html")
	if err != nil {
		panic(err)
	}
	page := []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("Toolbox", "./"), 1))
	assets := http.StripPrefix("/static/", http.FileServerFS(files))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		web.Headers(w, csp)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(page)
	})
	mux.HandleFunc("GET /style.css", func(w http.ResponseWriter, _ *http.Request) {
		web.Headers(w, csp)
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(web.CSS))
	})
	mux.HandleFunc("GET /static/", func(w http.ResponseWriter, r *http.Request) {
		web.Headers(w, csp)
		assets.ServeHTTP(w, r)
	})
	mux.HandleFunc("POST /api/{id}", registry(state))
	mux.HandleFunc("GET /favourites", fav.get)
	mux.HandleFunc("PUT /favourites", fav.put)
	recent := &favourites{path: filepath.Join(state, "recents.json")}
	mux.HandleFunc("GET /recents", recent.get)
	mux.HandleFunc("PUT /recents", recent.put)
	(&items{dir: filepath.Join(state, "items")}).routes(mux)
	return mux
}

func main() {
	listen := web.EnvOr("TOOLBOX_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	log.Fatal(web.Serve(listen, handler(web.EnvOr("TOOLBOX_STATE", "data"))))
}
