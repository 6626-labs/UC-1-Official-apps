// Command files keeps files on the UC-1: upload, download, folders, rename,
// move and delete from any browser. The files stay on the device, not on
// the host computer.
package main

import (
	"errors"
	"flag"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// maxUpload is the platform proxy's request cap: one upload request, all
// its files together, can be at most this large.
const maxUpload = 8 << 20

type app struct{ st *store }

func main() {
	listen := flag.String("listen", web.EnvOr("FILES_LISTEN", "127.0.0.1:8308"), "listen address")
	state := flag.String("state", web.EnvOr("FILES_STATE", "filesdata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Everything is streamed; keep the heap small on a 512 MB device.
		debug.SetMemoryLimit(20 << 20)
	}
	st, err := openStore(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("files listening on %s", *listen)
	log.Fatal(web.Serve(*listen, (&app{st: st}).handler()))
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.browse)
	mux.HandleFunc("GET /item", a.item)
	mux.HandleFunc("GET /download", a.download)
	mux.HandleFunc("GET /upload", a.form("upload"))
	mux.HandleFunc("POST /upload", a.upload)
	mux.HandleFunc("GET /mkdir", a.form("mkdir"))
	mux.HandleFunc("POST /mkdir", a.mkdir)
	mux.HandleFunc("POST /rename", a.rename)
	mux.HandleFunc("POST /move", a.move)
	mux.HandleFunc("GET /delete", a.confirmDelete)
	mux.HandleFunc("POST /delete", a.remove)
	return mux // web.Serve adds web.Guard; wrapping here too would mark embedded pages twice
}

// base fills in what every page shows: where we are and the free space.
func (a *app) base(mode string, segs []string) page {
	p := page{Mode: mode, Dir: strings.Join(segs, "/"), Crumbs: crumbs(segs)}
	if total, used, free, err := a.st.usage(); err == nil {
		p.Total, p.Used, p.Free = total, used, free
	}
	return p
}

func (a *app) browse(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	segs, err := parseRel(q.Get("p"))
	if err != nil {
		notFound(w)
		return
	}
	p := a.base("list", segs)
	p.Sort, p.Desc = q.Get("sort"), q.Get("order") == "desc"
	switch p.Sort {
	case "size", "date":
	default:
		p.Sort = "name"
	}
	p.Query = strings.TrimSpace(q.Get("q"))
	if len(p.Query) > maxName {
		p.Query = p.Query[:maxName]
	}
	if p.Query != "" {
		p.Mode = "search"
		p.Entries, p.Truncated, err = a.st.search(segs, p.Query)
		sortEntries(p.Entries, p.Sort, p.Desc)
	} else {
		p.Entries, p.Truncated, err = a.st.list(segs, p.Sort, p.Desc)
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	p.Notice = notice(q)
	render(w, http.StatusOK, p)
}

// notice turns the code a redirect carries into a message. Only fixed
// texts and a count are shown, never text from the URL.
func notice(q url.Values) string {
	n, _ := strconv.Atoi(q.Get("n"))
	switch q.Get("done") {
	case "up":
		msg := "Uploaded " + plural(n, "file") + "."
		if ren, _ := strconv.Atoi(q.Get("r")); ren > 0 {
			msg += " " + plural(ren, "file") + " got a new name because the name was taken."
		}
		return msg
	case "mkdir":
		return "Folder created."
	case "rename":
		return "Renamed."
	case "move":
		return "Moved."
	case "delete":
		return "Deleted."
	}
	return ""
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return strconv.Itoa(n) + " " + word + "s"
}

func (a *app) form(mode string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		segs, err := parseRel(r.URL.Query().Get("p"))
		if err == nil {
			err = a.st.dirOK(segs)
		}
		if err != nil {
			a.fail(w, err)
			return
		}
		render(w, http.StatusOK, a.base(mode, segs))
	}
}

// itemPage shows one file or folder with rename, move and delete.
func (a *app) itemPage(segs []string) (page, error) {
	fi, err := a.st.lstat(segs)
	if err != nil {
		return page{}, err
	}
	if len(segs) == 0 {
		return page{}, errBadPath
	}
	parent := segs[:len(segs)-1]
	p := a.base("item", parent)
	e := entry{Name: fi.Name(), Path: strings.Join(segs, "/"), Dir: fi.IsDir(), Mod: fi.ModTime()}
	if !e.Dir {
		e.Size = fi.Size()
	}
	p.Item = &e
	// Folders it can move to: not where it is, not itself or inside it.
	here := strings.Join(parent, "/")
	if here != "" {
		p.Folders = append(p.Folders, "")
	}
	_ = a.st.walk(nil, func(f entry) bool {
		if f.Dir && f.Path != here && f.Path != e.Path && !strings.HasPrefix(f.Path, e.Path+"/") {
			p.Folders = append(p.Folders, f.Path)
		}
		return len(p.Folders) < 2000
	})
	return p, nil
}

func (a *app) item(w http.ResponseWriter, r *http.Request) {
	segs, err := parseRel(r.URL.Query().Get("p"))
	if err != nil {
		notFound(w)
		return
	}
	p, err := a.itemPage(segs)
	if err != nil {
		a.fail(w, err)
		return
	}
	render(w, http.StatusOK, p)
}

func (a *app) download(w http.ResponseWriter, r *http.Request) {
	segs, err := parseRel(r.URL.Query().Get("p"))
	if err != nil || len(segs) == 0 {
		notFound(w)
		return
	}
	f, fi, err := a.st.open(segs)
	if err != nil {
		notFound(w)
		return
	}
	defer f.Close()
	// Never rendered in the app's origin: always a download, of a type the
	// browser will not interpret, in a sandbox if it tried.
	web.Headers(w, "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", hold.Attachment(fi.Name()))
	http.ServeContent(w, r, "", fi.ModTime(), f)
}

func (a *app) upload(w http.ResponseWriter, r *http.Request) {
	segs, err := parseRel(r.URL.Query().Get("p"))
	if err != nil {
		notFound(w)
		return
	}
	if err := a.st.dirOK(segs); err != nil {
		a.fail(w, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload)
	mr, err := r.MultipartReader()
	if err != nil {
		http.Error(w, "form", http.StatusBadRequest)
		return
	}
	saved, renamed := 0, 0
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				a.uploadFailed(w, segs, saved, "The upload is larger than 8 MB. Upload fewer or smaller files at a time.")
			} else {
				a.uploadFailed(w, segs, saved, "The upload was cut short.")
			}
			return
		}
		if part.FormName() != "files" || part.FileName() == "" {
			part.Close()
			continue
		}
		name := cleanName(part.FileName())
		final, err := a.st.save(segs, name, part)
		part.Close()
		if err != nil {
			var tooBig *http.MaxBytesError
			switch {
			case errors.As(err, &tooBig):
				a.uploadFailed(w, segs, saved, "The upload is larger than 8 MB. Upload fewer or smaller files at a time.")
			case errors.Is(err, syscall.ENOSPC):
				a.uploadFailed(w, segs, saved, "The UC-1 is full. Delete some files and try again.")
			default:
				log.Printf("upload: %v", err)
				a.uploadFailed(w, segs, saved, "The upload was cut short.")
			}
			return
		}
		saved++
		if final != name {
			renamed++
		}
	}
	if saved == 0 {
		p := a.base("upload", segs)
		p.Err = "Choose one or more files."
		render(w, http.StatusBadRequest, p)
		return
	}
	redirect(w, listURL(segs, url.Values{"done": {"up"}, "n": {strconv.Itoa(saved)}, "r": {strconv.Itoa(renamed)}}))
}

func (a *app) uploadFailed(w http.ResponseWriter, segs []string, saved int, msg string) {
	p := a.base("upload", segs)
	p.Err = msg
	if saved > 0 {
		p.Err += " " + plural(saved, "file") + " before that were saved."
	} else {
		p.Err += " Nothing was saved."
	}
	render(w, http.StatusRequestEntityTooLarge, p)
}

func (a *app) mkdir(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	segs, err := parseRel(r.PostForm.Get("p"))
	if err != nil {
		notFound(w)
		return
	}
	name := strings.TrimSpace(r.PostForm.Get("name"))
	if err := a.st.mkdir(segs, name); err != nil {
		if errors.Is(err, errBadPath) || errors.Is(err, errExists) {
			p := a.base("mkdir", segs)
			p.Err = nameErr(err, name)
			p.Value = name
			render(w, http.StatusBadRequest, p)
			return
		}
		a.fail(w, err)
		return
	}
	redirect(w, listURL(segs, url.Values{"done": {"mkdir"}}))
}

func (a *app) rename(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	segs, err := parseRel(r.PostForm.Get("p"))
	if err != nil || len(segs) == 0 {
		notFound(w)
		return
	}
	name := strings.TrimSpace(r.PostForm.Get("name"))
	if err := a.st.rename(segs, name); err != nil {
		a.itemErr(w, segs, err, nameErr(err, name))
		return
	}
	redirect(w, listURL(segs[:len(segs)-1], url.Values{"done": {"rename"}}))
}

func (a *app) move(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	segs, err := parseRel(r.PostForm.Get("p"))
	if err != nil || len(segs) == 0 {
		notFound(w)
		return
	}
	to, err := parseRel(r.PostForm.Get("to"))
	if err != nil {
		notFound(w)
		return
	}
	if err := a.st.move(segs, to); err != nil {
		msg := "It could not be moved."
		switch {
		case errors.Is(err, errExists):
			msg = "Something named “" + segs[len(segs)-1] + "” is already in that folder. Rename one of them first."
		case errors.Is(err, errIntoSelf):
			msg = "A folder cannot go inside itself."
		case errors.Is(err, errNotFound), errors.Is(err, errNotDir):
			msg = "That folder is gone."
		}
		a.itemErr(w, segs, err, msg)
		return
	}
	redirect(w, listURL(to, url.Values{"done": {"move"}}))
}

func (a *app) confirmDelete(w http.ResponseWriter, r *http.Request) {
	segs, err := parseRel(r.URL.Query().Get("p"))
	if err != nil || len(segs) == 0 {
		notFound(w)
		return
	}
	p, err := a.itemPage(segs)
	if err != nil {
		a.fail(w, err)
		return
	}
	p.Mode = "delete"
	if p.Item.Dir {
		_ = a.st.walk(segs, func(entry) bool { p.Count++; return p.Count < maxListed })
	}
	render(w, http.StatusOK, p)
}

func (a *app) remove(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	segs, err := parseRel(r.PostForm.Get("p"))
	if err != nil || len(segs) == 0 {
		notFound(w)
		return
	}
	if r.PostForm.Get("confirm") != "yes" {
		redirect(w, "delete?"+url.Values{"p": {strings.Join(segs, "/")}}.Encode())
		return
	}
	if err := a.st.remove(segs); err != nil {
		a.fail(w, err)
		return
	}
	redirect(w, listURL(segs[:len(segs)-1], url.Values{"done": {"delete"}}))
}

// itemErr shows the item page again with a message, or a plain error if
// the item itself is gone.
func (a *app) itemErr(w http.ResponseWriter, segs []string, err error, msg string) {
	p, perr := a.itemPage(segs)
	if perr != nil {
		a.fail(w, perr)
		return
	}
	if !errors.Is(err, errBadPath) && !errors.Is(err, errExists) && !errors.Is(err, errIntoSelf) &&
		!errors.Is(err, errNotFound) && !errors.Is(err, errNotDir) {
		log.Printf("change: %v", err)
	}
	p.Err = msg
	render(w, http.StatusBadRequest, p)
}

func nameErr(err error, name string) string {
	switch {
	case errors.Is(err, errExists):
		return "Something named “" + name + "” is already here. Pick another name."
	case errors.Is(err, errBadPath):
		if name == "" {
			return "Type a name."
		}
		return "That name cannot be used. Names cannot start with a dot or contain / or \\, and are at most 255 bytes."
	}
	return "That did not work."
}

// fail answers errors that leave nothing to show: a path that is not there
// (or never may be) is a 404, anything else a 500.
func (a *app) fail(w http.ResponseWriter, err error) {
	if errors.Is(err, errNotFound) || errors.Is(err, errBadPath) || errors.Is(err, errNotDir) || errors.Is(err, fs.ErrNotExist) {
		notFound(w)
		return
	}
	log.Printf("files: %v", err)
	p := a.base("error", nil)
	p.Err = "Something went wrong reading the storage."
	render(w, http.StatusInternalServerError, p)
}

func notFound(w http.ResponseWriter) {
	web.Headers(w, web.NoScript)
	http.Error(w, "not found", http.StatusNotFound)
}

func listURL(segs []string, v url.Values) string {
	if len(segs) > 0 {
		v.Set("p", strings.Join(segs, "/"))
	}
	return "./?" + v.Encode()
}

func parseSmall(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<16)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "form", http.StatusBadRequest)
		return false
	}
	return true
}

func redirect(w http.ResponseWriter, to string) {
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusSeeOther)
}
