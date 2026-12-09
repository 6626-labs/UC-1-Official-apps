// Music keeps the owner's own songs and playlists on the UC-1 and plays them
// in the host browser. The device stores the files as they are, never
// decodes audio and never reaches the network.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// pageCSP is the shared script policy plus what playback needs: the shared
// constant has no media-src, so audio would not load.
const pageCSP = web.SelfScript + "; media-src 'self' blob:"

// libraryIdle is how long a library stays in memory after its last request.
const libraryIdle = 2 * time.Minute

type app struct {
	store *store
	page  []byte
}

func main() {
	listen := web.EnvOr("MUSIC_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(40 << 20)
	}
	a, err := newApp(web.EnvOr("MUSIC_STATE", "data"))
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("music listening on %s", listen)
	log.Fatal(web.Serve(listen, a.handler()))
}


func newApp(state string) (*app, error) {
	st, err := openStore(state)
	if err != nil {
		return nil, err
	}
	go func() {
		for now := range time.Tick(30 * time.Second) {
			st.evictIdle(now, libraryIdle)
		}
	}()
	index, err := fs.ReadFile(static, "static/index.html")
	if err != nil {
		return nil, err
	}
	page := strings.Replace(string(index), "<!--bar-->", web.BarHTML("Music", "./"), 1)
	return &app{store: st, page: []byte(page)}, nil
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	assets, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}
	files := http.StripPrefix("/static/", http.FileServerFS(assets))

	// Pages and assets carry no person's data, so they need no sign-in.
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.serveIndex)
	mux.HandleFunc("GET /player", a.serveIndex) // the pop-out window
	mux.HandleFunc("GET /style.css", func(w http.ResponseWriter, _ *http.Request) {
		web.Headers(w, web.NoScript)
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(web.CSS))
	})
	mux.HandleFunc("GET /static/", func(w http.ResponseWriter, r *http.Request) {
		web.Headers(w, pageCSP)
		files.ServeHTTP(w, r)
	})

	// Everything below belongs to one person and needs their sign-in.
	mux.HandleFunc("GET /api/library", a.signedIn(a.library))
	mux.HandleFunc("GET /api/status", a.signedIn(a.status))
	mux.HandleFunc("PATCH /api/tracks", a.signedIn(a.editTracks))
	mux.HandleFunc("POST /api/tracks/delete", a.signedIn(a.deleteTracks))
	mux.HandleFunc("POST /api/tracks/restore", a.signedIn(a.restoreTracks))
	mux.HandleFunc("DELETE /api/trash", a.signedIn(a.emptyTrash))

	mux.HandleFunc("GET /api/playlists", a.signedIn(a.listPlaylists))
	mux.HandleFunc("POST /api/playlists", a.signedIn(a.createPlaylist))
	mux.HandleFunc("POST /api/playlists/import", a.signedIn(a.importPlaylist))
	mux.HandleFunc("PATCH /api/playlists/{id}", a.signedIn(a.editPlaylist))
	mux.HandleFunc("DELETE /api/playlists/{id}", a.signedIn(a.deletePlaylist))
	mux.HandleFunc("GET /api/playlists/{id}/m3u", a.signedIn(a.exportM3U))

	mux.HandleFunc("GET /api/player", a.signedIn(a.getPlayer))
	mux.HandleFunc("PUT /api/player", a.signedIn(a.putPlayer))

	mux.HandleFunc("GET /api/zip", a.signedIn(a.zipAlbum))
	mux.HandleFunc("PUT /api/covers", a.signedIn(a.putCover))
	mux.HandleFunc("GET /covers/{hash}", a.signedIn(a.cover))
	mux.HandleFunc("GET /media/{id}", a.signedIn(a.media))
	mux.HandleFunc("GET /download/{id}", a.signedIn(a.download))

	mux.HandleFunc("GET /api/uploads", a.signedIn(a.listUploads))
	mux.HandleFunc("POST /api/uploads", a.signedIn(a.startUpload))
	mux.HandleFunc("PUT /api/uploads/{id}", a.signedIn(a.putPart))
	mux.HandleFunc("POST /api/uploads/{id}/finish", a.signedIn(a.finishUpload))
	mux.HandleFunc("DELETE /api/uploads/{id}", a.signedIn(a.discardUpload))
	return mux
}

func (a *app) serveIndex(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, pageCSP)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(a.page)
}

// signedIn finds the person's library from the platform headers. nginx sets
// them, so they can be trusted; without them the request is refused.
func (a *app) signedIn(h func(http.ResponseWriter, *http.Request, *library)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := r.Header.Get("X-Platform-User-Id")
		if user == "" {
			user = r.Header.Get("X-Platform-Username")
		}
		if user == "" {
			jsonErr(w, http.StatusUnauthorized, "Sign in to see your music.")
			return
		}
		l, err := a.store.acquire(user, true)
		if err != nil {
			log.Printf("library: %v", err)
			jsonErr(w, http.StatusInternalServerError, "Your music could not be opened.")
			return
		}
		defer a.store.release(l)
		web.Headers(w, web.NoScript)
		h(w, r, l)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func jsonErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// errStatus maps a library error to a status code.
func errStatus(err error) int {
	switch {
	case errors.Is(err, errNoID):
		return http.StatusNotFound
	case errors.Is(err, errStale):
		return http.StatusConflict
	}
	return http.StatusUnprocessableEntity
}

var errStale = errors.New("This changed somewhere else. Reload and try again.")
