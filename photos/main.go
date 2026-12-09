// Command photos keeps the person's photos and short videos on the UC-1,
// browsed by day and by album. Originals are kept byte for byte; the app
// adds albums, captions, tags and favourites beside them.
package main

import (
	"embed"
	"flag"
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

// pageCSP is the shared page policy plus media from this app (videos).
const pageCSP = web.SelfScript + "; media-src 'self'"

type app struct{ store *store }

func main() {
	listen := flag.String("listen", web.EnvOr("PHOTOS_LISTEN", "127.0.0.1:8316"), "listen address")
	state := flag.String("state", web.EnvOr("PHOTOS_STATE", "photosdata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(40 << 20)
	}
	st, err := openStore(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("photos listening on %s", *listen)
	log.Fatal(web.Serve(*listen, (&app{store: st}).handler()))
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	files := http.FileServerFS(static)
	mux.HandleFunc("GET /static/", func(w http.ResponseWriter, r *http.Request) {
		web.Headers(w, web.SelfScript)
		files.ServeHTTP(w, r)
	})

	mux.HandleFunc("GET /{$}", a.timeline)
	mux.HandleFunc("GET /favourites", a.favourites)
	mux.HandleFunc("GET /trash", a.trash)
	mux.HandleFunc("GET /albums", a.albums)
	mux.HandleFunc("GET /newalbum", a.newAlbum)
	mux.HandleFunc("POST /albums", a.createAlbum)
	mux.HandleFunc("POST /album/delete", a.deleteAlbum)
	mux.HandleFunc("POST /album/add", a.albumChange(true))
	mux.HandleFunc("POST /album/remove", a.albumChange(false))

	mux.HandleFunc("GET /view", a.viewer)
	mux.HandleFunc("GET /details", a.detailsPage)
	mux.HandleFunc("POST /details", a.saveDetails)
	mux.HandleFunc("POST /favourite", a.favourite)
	mux.HandleFunc("POST /delete", a.deleteItems)
	mux.HandleFunc("POST /restore", a.restoreItems)
	mux.HandleFunc("POST /purge", a.purgeItems)
	mux.HandleFunc("GET /export", a.exportPage)
	mux.HandleFunc("POST /export", a.exportZip)

	mux.HandleFunc("GET /media/{id}", a.media)
	mux.HandleFunc("GET /thumb/{id}", a.thumb)
	mux.HandleFunc("GET /download/{id}", a.download)

	mux.HandleFunc("GET /api/status", a.status)
	mux.HandleFunc("GET /api/uploads", a.listUploads)
	mux.HandleFunc("POST /api/uploads", a.startUpload)
	mux.HandleFunc("PUT /api/uploads/{id}", a.putPart)
	mux.HandleFunc("PUT /api/uploads/{id}/thumb", a.putThumb)
	mux.HandleFunc("POST /api/uploads/{id}/finish", a.finishUpload)
	mux.HandleFunc("DELETE /api/uploads/{id}", a.discardUpload)
	return web.Guard(mux)
}

// libFor finds the signed-in person's library. nginx replaces the headers,
// so they can be trusted.
func (a *app) libFor(w http.ResponseWriter, r *http.Request) (*library, bool) {
	user := r.Header.Get("X-Platform-User-Id")
	if user == "" {
		user = r.Header.Get("X-Platform-Username")
	}
	if user == "" {
		http.Error(w, "Sign in to see your photos.", http.StatusUnauthorized)
		return nil, false
	}
	l, err := a.store.lib(user)
	if err != nil {
		log.Printf("library: %v", err)
		http.Error(w, "Your photos could not be opened.", http.StatusInternalServerError)
		return nil, false
	}
	return l, true
}

// redirect sends the browser to a path relative to the app.
func redirect(w http.ResponseWriter, r *http.Request, to string) {
	http.Redirect(w, r, to, http.StatusSeeOther)
}

// safeBack lets a form return to one of the app's own pages, never anywhere
// else.
func safeBack(s string) string {
	switch {
	case s == "favourites", s == "trash":
		return s
	case strings.HasPrefix(s, "albums?id=") && idRE.MatchString(strings.TrimPrefix(s, "albums?id=")):
		return s
	case strings.HasPrefix(s, "view?id=") && idRE.MatchString(strings.TrimPrefix(s, "view?id=")):
		return s
	}
	return "./"
}

// keepMedia sets the policy for a file served from the library.
func keepMedia(w http.ResponseWriter) {
	web.Headers(w, "default-src 'none'; sandbox")
}

func (a *app) media(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	it, ok := l.cloneItem(r.PathValue("id"))
	if !ok || it.Mime == "" || it.Deleted != "" {
		http.NotFound(w, r)
		return
	}
	a.serveFile(w, r, l, &it, it.Mime, false)
}

func (a *app) download(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	it, ok := l.cloneItem(r.PathValue("id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	a.serveFile(w, r, l, &it, "application/octet-stream", true)
}

// serveFile streams one original. Range requests work, so video seeks.
func (a *app) serveFile(w http.ResponseWriter, r *http.Request, l *library, it *item, mime string, attach bool) {
	p, err := l.mediaPath(it.ID)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	keepMedia(w)
	w.Header().Set("Content-Type", mime)
	if attach {
		w.Header().Set("Content-Disposition", attachment(it.Name))
	}
	http.ServeContent(w, r, it.Name, st.ModTime(), f)
}

func (a *app) thumb(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	it, ok := l.cloneItem(r.PathValue("id"))
	if !ok || !it.Thumb {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(l.thumbPath(it.ID))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, _ := f.Stat()
	keepMedia(w)
	w.Header().Set("Content-Type", "image/jpeg")
	http.ServeContent(w, r, "thumb.jpg", st.ModTime(), f)
}

func fmtDay(taken string) string {
	t, err := time.Parse("2006-01-02T15:04", taken[:min(len(taken), 16)])
	if err != nil {
		return taken
	}
	return t.Format("Monday 2 January 2006")
}
