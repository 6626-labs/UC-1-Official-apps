// Command todo keeps to-do lists on the UC-1: several lists, quick entry,
// due dates and notes, served as plain HTML forms.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

const maxBody = 64 << 10

type app struct {
	st  *store
	now func() time.Time
}

func main() {
	listen := flag.String("listen", web.EnvOr("TODO_LISTEN", "127.0.0.1:8307"), "listen address")
	state := flag.String("state", web.EnvOr("TODO_STATE", "tododata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	a, err := newApp(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("todo listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(state string) (*app, error) {
	if err := os.MkdirAll(state, 0o700); err != nil {
		return nil, err
	}
	st, err := openStore(filepath.Join(state, "todo.json"))
	if err != nil {
		return nil, err
	}
	return &app{st: st, now: time.Now}, nil
}

func (a *app) handler() http.Handler {
	files := http.FileServerFS(static)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /static/", func(w http.ResponseWriter, r *http.Request) {
		web.Headers(w, web.NoScript)
		files.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /{$}", a.home)
	mux.HandleFunc("POST /add", a.add)
	mux.HandleFunc("POST /task", a.taskOp)
	mux.HandleFunc("GET /edit", a.editForm)
	mux.HandleFunc("POST /edit", a.edit)
	mux.HandleFunc("POST /clear", a.clear)
	mux.HandleFunc("POST /newlist", a.newList)
	mux.HandleFunc("POST /renamelist", a.renameList)
	mux.HandleFunc("POST /deletelist", a.deleteList)
	return web.Guard(mux)
}

var notices = map[string]string{
	"cleared": "Done tasks cleared.",
	"deleted": "List deleted.",
}

func (a *app) home(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := a.page(q.Get("l"), q.Get("f"))
	p.Notice = notices[q.Get("n")]
	p.Focus = q.Get("new") == "1"
	render(w, p)
}

func (a *app) add(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	l, f := r.PostForm.Get("l"), r.PostForm.Get("f")
	err := a.st.update(func(d *data) error {
		_, err := addTask(d, l, r.PostForm.Get("text"))
		return err
	})
	if a.failed(w, r, err, func(p *page) { p.Draft, p.Focus = r.PostForm.Get("text"), true }) {
		return
	}
	// Back to the add field, focused, for the next task.
	redirect(w, listURL(l, f, "")+"&new=1#add")
}

// taskOp handles the buttons on a task: toggle, up, down and delete.
func (a *app) taskOp(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	l, t, f := r.PostForm.Get("l"), r.PostForm.Get("t"), r.PostForm.Get("f")
	anchor := "#t-" + t
	var done bool
	var left int
	err := a.st.update(func(d *data) (err error) {
		switch r.PostForm.Get("op") {
		case "toggle":
			done, err = toggleTask(d, l, t)
		case "up":
			err = moveTask(d, l, t, -1, f)
		case "down":
			err = moveTask(d, l, t, 1, f)
		case "delete":
			err, anchor = deleteTask(d, l, t), ""
		default:
			err = userError("Unknown action.")
		}
		if lst, e := d.list(l); e == nil {
			left = lst.left()
		}
		return err
	})
	if err == nil && r.PostForm.Get("js") == "1" {
		// The page's script toggled without a reload; it updates the counts.
		web.Headers(w, web.NoScript)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"done": done, "left": left, "leftText": leftText(left)})
		return
	}
	if a.failed(w, r, err, nil) {
		return
	}
	redirect(w, listURL(l, f, "")+anchor)
}

func (a *app) editForm(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := a.page(q.Get("l"), q.Get("f"))
	var found bool
	a.st.view(func(d *data) {
		if l, err := d.list(q.Get("l")); err == nil {
			if i := l.index(q.Get("t")); i >= 0 {
				t := l.Tasks[i]
				p.Edit, found = &t, true
			}
		}
	})
	if !found {
		http.NotFound(w, r)
		return
	}
	render(w, p)
}

func (a *app) edit(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	f := r.PostForm
	err := a.st.update(func(d *data) error {
		return editTask(d, f.Get("l"), f.Get("t"), f.Get("text"), f.Get("due"), f.Get("note"))
	})
	if a.failed(w, r, err, func(p *page) {
		p.Edit = &task{ID: f.Get("t"), Text: f.Get("text"), Due: f.Get("due"), Note: f.Get("note")}
	}) {
		return
	}
	redirect(w, listURL(f.Get("l"), f.Get("f"), "")+"#t-"+f.Get("t"))
}

func (a *app) clear(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	l := r.PostForm.Get("l")
	err := a.st.update(func(d *data) error {
		_, err := clearDone(d, l)
		return err
	})
	if a.failed(w, r, err, nil) {
		return
	}
	redirect(w, listURL(l, r.PostForm.Get("f"), "cleared"))
}

func (a *app) newList(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	var id string
	err := a.st.update(func(d *data) (err error) {
		id, err = addList(d, r.PostForm.Get("name"))
		return err
	})
	if a.failed(w, r, err, func(p *page) { p.NewName = r.PostForm.Get("name") }) {
		return
	}
	redirect(w, listURL(id, "", ""))
}

func (a *app) renameList(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	l := r.PostForm.Get("l")
	err := a.st.update(func(d *data) error { return renameList(d, l, r.PostForm.Get("name")) })
	if a.failed(w, r, err, func(p *page) { p.Settings = true }) {
		return
	}
	redirect(w, listURL(l, r.PostForm.Get("f"), ""))
}

func (a *app) deleteList(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r) {
		return
	}
	err := a.st.update(func(d *data) error { return deleteList(d, r.PostForm.Get("l")) })
	if a.failed(w, r, err, func(p *page) { p.Settings = true }) {
		return
	}
	redirect(w, listURL("", "", "deleted"))
}

// failed answers a request whose change did not go through and reports
// whether it did. Typing problems show the page again with the message;
// tweak can put back what the user typed.
func (a *app) failed(w http.ResponseWriter, r *http.Request, err error, tweak func(*page)) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, errNotFound) {
		http.Error(w, "That list or task no longer exists. Go back and reload.", http.StatusNotFound)
		return true
	}
	p := a.page(r.PostForm.Get("l"), r.PostForm.Get("f"))
	var ue userError
	if errors.As(err, &ue) {
		p.Err = string(ue)
	} else {
		log.Printf("save: %v", err)
		p.Err = "The change could not be saved. Try again."
	}
	if tweak != nil {
		tweak(&p)
	}
	render(w, p)
	return true
}

func parse(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "The form is too large or malformed.", http.StatusBadRequest)
		return false
	}
	return true
}

// listURL is the relative address of a list view. Every POST handler sits
// at the app's top level, so "./" is the app's home under any prefix.
func listURL(l, f, notice string) string {
	v := url.Values{}
	if l != "" {
		v.Set("l", l)
	}
	if f == "active" || f == "done" {
		v.Set("f", f)
	}
	if notice != "" {
		v.Set("n", notice)
	}
	if len(v) == 0 {
		return "./"
	}
	return "./?" + v.Encode()
}

func redirect(w http.ResponseWriter, to string) {
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusSeeOther)
}
