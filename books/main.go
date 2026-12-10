// Books is a digital library for the UC-1: EPUB ebooks kept on the device,
// organised in folders and tags, with a reader that keeps the reading place,
// bookmarks and highlights. Books are stored as they are; the reader shows
// only sanitised text and the pictures inside the book. Nothing reaches the
// network.
package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// pageCSP is the shared script policy. Pages load only the app's own scripts;
// chapter pictures are the device's own files, served from this origin.
const pageCSP = web.SelfScript

type app struct {
	store *store
	index []byte
	read  []byte
}

func main() {
	listen := web.EnvOr("BOOKS_LISTEN", "127.0.0.1:8080")
	if len(os.Args) > 1 && os.Args[1] == "--health" {
		os.Exit(web.HealthCheck(listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(40 << 20)
	}
	a, err := newApp(web.EnvOr("BOOKS_STATE", "data"))
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("books listening on %s", listen)
	log.Fatal(web.Serve(listen, a.handler()))
}

func newApp(state string) (*app, error) {
	st, err := openStore(state)
	if err != nil {
		return nil, err
	}
	index, err := fs.ReadFile(static, "static/index.html")
	if err != nil {
		return nil, err
	}
	read, err := fs.ReadFile(static, "static/reader.html")
	if err != nil {
		return nil, err
	}
	return &app{
		store: st,
		index: []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("Books", "./"), 1)),
		read:  []byte(strings.Replace(string(read), "<!--bar-->", web.BarHTML("Books", "./"), 1)),
	}, nil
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
	mux.HandleFunc("GET /{$}", a.page(a.index))
	mux.HandleFunc("GET /read", a.page(a.read))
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
	mux.HandleFunc("GET /api/shelf", a.signedIn(a.shelf))
	mux.HandleFunc("GET /api/prefs", a.signedIn(a.getPrefs))
	mux.HandleFunc("PUT /api/prefs", a.signedIn(a.putPrefs))
	mux.HandleFunc("POST /api/books/batch", a.signedIn(a.batch))
	mux.HandleFunc("POST /api/trash/empty", a.signedIn(a.emptyTrash))
	mux.HandleFunc("GET /api/export", a.signedIn(a.exportLibrary))

	mux.HandleFunc("GET /api/books/{id}", a.signedIn(a.getBook))
	mux.HandleFunc("PATCH /api/books/{id}", a.signedIn(a.editBook))
	mux.HandleFunc("DELETE /api/books/{id}", a.signedIn(a.deleteBook))
	mux.HandleFunc("GET /api/books/{id}/chapters/{n}", a.signedIn(a.chapter))
	mux.HandleFunc("GET /api/books/{id}/res", a.signedIn(a.resource))
	mux.HandleFunc("GET /api/books/{id}/cover", a.signedIn(a.resource))
	mux.HandleFunc("GET /api/books/{id}/file", a.signedIn(a.download))
	mux.HandleFunc("GET /api/books/{id}/notes.md", a.signedIn(a.notesMarkdown))
	mux.HandleFunc("PUT /api/books/{id}/position", a.signedIn(a.putPosition))
	mux.HandleFunc("POST /api/books/{id}/bookmarks", a.signedIn(a.addBookmark))
	mux.HandleFunc("DELETE /api/books/{id}/bookmarks/{bid}", a.signedIn(a.deleteBookmark))
	mux.HandleFunc("POST /api/books/{id}/highlights", a.signedIn(a.addHighlight))
	mux.HandleFunc("PATCH /api/books/{id}/highlights/{hid}", a.signedIn(a.editHighlight))
	mux.HandleFunc("DELETE /api/books/{id}/highlights/{hid}", a.signedIn(a.deleteHighlight))

	mux.HandleFunc("POST /api/folders", a.signedIn(a.addFolder))
	mux.HandleFunc("PATCH /api/folders/{id}", a.signedIn(a.renameFolder))
	mux.HandleFunc("DELETE /api/folders/{id}", a.signedIn(a.deleteFolder))
	mux.HandleFunc("PATCH /api/tags", a.signedIn(a.renameTag))
	mux.HandleFunc("DELETE /api/tags/{name}", a.signedIn(a.deleteTag))

	mux.HandleFunc("POST /api/uploads", a.signedIn(a.startUpload))
	mux.HandleFunc("PUT /api/uploads/{id}", a.signedIn(a.putPart))
	mux.HandleFunc("POST /api/uploads/{id}/finish", a.signedIn(a.finishUpload))
	mux.HandleFunc("DELETE /api/uploads/{id}", a.signedIn(a.discardUploadHandler))
	return mux
}

func (a *app) page(body []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		web.Headers(w, pageCSP)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(body)
	}
}

func (a *app) discardUploadHandler(w http.ResponseWriter, r *http.Request, l *library) {
	l.discardUpload(r.PathValue("id"))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
