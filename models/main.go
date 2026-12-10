// Command models keeps the person's 3D models (STL and 3MF) on the UC-1,
// browsed in folders. The browser does the work the device must not do:
// it reads the model, measures and checks it, and draws the preview. The
// device stores the original byte for byte and the numbers the browser
// recorded.
package main

import (
	"embed"
	"flag"
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

type app struct{ store *store }

func main() {
	listen := flag.String("listen", web.EnvOr("MODELS_LISTEN", "127.0.0.1:8317"), "listen address")
	state := flag.String("state", web.EnvOr("MODELS_STATE", "modelsdata"), "state directory")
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
	log.Printf("models listening on %s", *listen)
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

	mux.HandleFunc("GET /{$}", a.library)
	mux.HandleFunc("GET /trash", a.trash)
	mux.HandleFunc("GET /newfolder", a.newFolder)
	mux.HandleFunc("POST /folders", a.createFolder)
	mux.HandleFunc("POST /folders/delete", a.deleteFolder)
	mux.HandleFunc("POST /move", a.moveItems)
	mux.HandleFunc("POST /delete", a.deleteItems)
	mux.HandleFunc("POST /restore", a.restoreItems)
	mux.HandleFunc("POST /purge", a.purgeItems)

	mux.HandleFunc("GET /view", a.viewer)
	mux.HandleFunc("POST /rename", a.rename)

	mux.HandleFunc("GET /media/{id}", a.media)
	mux.HandleFunc("GET /thumb/{id}", a.thumb)
	mux.HandleFunc("GET /download/{id}", a.download)

	mux.HandleFunc("GET /api/uploads", a.listUploads)
	mux.HandleFunc("POST /api/uploads", a.startUpload)
	mux.HandleFunc("PUT /api/uploads/{id}", a.putPart)
	mux.HandleFunc("PUT /api/uploads/{id}/thumb", a.putThumb)
	mux.HandleFunc("PUT /api/uploads/{id}/info", a.putInfo)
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
		http.Error(w, "Sign in to see your models.", http.StatusUnauthorized)
		return nil, false
	}
	l, err := a.store.lib(user)
	if err != nil {
		log.Printf("library: %v", err)
		http.Error(w, "Your models could not be opened.", http.StatusInternalServerError)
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
	case s == "trash", s == "./":
		return s
	case strings.HasPrefix(s, "./?folder=") && idRE.MatchString(strings.TrimPrefix(s, "./?folder=")):
		return s
	case strings.HasPrefix(s, "view?id=") && idRE.MatchString(strings.TrimPrefix(s, "view?id=")):
		return s
	}
	return "./"
}

// keepMedia sets the policy for a file served from the library: it is data,
// never a page, and it is never cached by the host.
func keepMedia(w http.ResponseWriter) {
	web.Headers(w, "default-src 'none'; sandbox")
}

func (a *app) media(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	it, ok := l.cloneItem(r.PathValue("id"))
	if !ok || it.Deleted != "" {
		http.NotFound(w, r)
		return
	}
	a.serveFile(w, r, l, &it, false)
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
	a.serveFile(w, r, l, &it, true)
}

// serveFile streams one original. Range requests work, so large files can be
// read in parts by the browser.
func (a *app) serveFile(w http.ResponseWriter, r *http.Request, l *library, it *item, attach bool) {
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
	w.Header().Set("Content-Type", "application/octet-stream")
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

// attachment is a Content-Disposition for a file name, ASCII-safe.
func attachment(name string) string {
	safe := make([]rune, 0, len(name))
	for _, r := range name {
		if r < 0x20 || r > 0x7e || r == '"' || r == '\\' {
			r = '_'
		}
		safe = append(safe, r)
	}
	return `attachment; filename="` + string(safe) + `"`
}
