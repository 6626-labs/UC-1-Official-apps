// Command git hosts private Git repositories on the UC-1: browse them from
// any browser, and clone or push over HTTP through the platform's login.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"net/http/cgi"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const maxBlobView = 512 << 10

type app struct {
	git   *gitRunner
	repos string // directory of bare repositories
	base  string // public path, e.g. /apps/git/

	mu      sync.Mutex
	imports map[string]*importJob
}

type importJob struct {
	URL     string
	Started time.Time
	Err     string
	Done    bool
}

func main() {
	listen := flag.String("listen", web.EnvOr("GIT_LISTEN", "127.0.0.1:8303"), "listen address")
	state := flag.String("state", web.EnvOr("GIT_STATE", "gitdata"), "state directory")
	base := flag.String("base", web.EnvOr("GIT_BASE", "/apps/git/"), "public path of the app")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	a, err := newApp(*state, *base)
	if err != nil {
		log.Fatal(err)
	}
	a.cleanupImports()
	log.Printf("git listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(state, base string) (*app, error) {
	g, err := newGitRunner(state)
	if err != nil {
		return nil, err
	}
	repos := filepath.Join(state, "repos")
	if err := os.MkdirAll(repos, 0o700); err != nil {
		return nil, err
	}
	return &app{git: g, repos: repos, base: base, imports: map[string]*importJob{}}, nil
}

// cleanupImports removes half-finished imports left by a power loss.
func (a *app) cleanupImports() {
	entries, _ := os.ReadDir(a.repos)
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".importing") {
			_ = os.RemoveAll(filepath.Join(a.repos, e.Name()))
		}
	}
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.list)
	mux.HandleFunc("GET /api/repos", a.apiRepos)
	mux.HandleFunc("GET /new", a.newForm)
	mux.HandleFunc("POST /new", a.create)
	mux.HandleFunc("POST /import", a.importRepo)
	mux.HandleFunc("GET /repo", a.summary)
	mux.HandleFunc("GET /tree", a.tree)
	mux.HandleFunc("GET /blob", a.blob)
	mux.HandleFunc("GET /raw", a.raw)
	mux.HandleFunc("GET /log", a.history)
	mux.HandleFunc("GET /commit", a.commit)
	mux.HandleFunc("GET /archive", a.archive)
	mux.HandleFunc("GET /settings", a.settings)
	mux.HandleFunc("POST /settings", a.saveSettings)
	mux.HandleFunc("POST /delete", a.deleteRepo)
	mux.Handle("/", http.HandlerFunc(a.smartHTTP))
	return web.Guard(mux)
}

// smartHTTP serves /<name>.git/... with git http-backend, so the standard
// git client can clone, fetch and push. The platform's login sits in front.
func (a *app) smartHTTP(w http.ResponseWriter, r *http.Request) {
	first, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	name, ok := strings.CutSuffix(first, ".git")
	if !ok || !validRepoName(name) || !a.exists(name) {
		http.NotFound(w, r)
		return
	}
	user := r.Header.Get("X-Platform-Username")
	if user == "" {
		user = "owner"
	}
	h := &cgi.Handler{
		Path: a.git.bin,
		Args: []string{"http-backend"},
		Root: "/",
		Dir:  a.repos,
		Env: append(a.git.env(),
			"GIT_PROJECT_ROOT="+a.repos,
			"GIT_HTTP_EXPORT_ALL=1",
			"REMOTE_USER="+user,
		),
	}
	h.ServeHTTP(w, r)
}

func (a *app) dir(name string) string { return filepath.Join(a.repos, name+".git") }

func (a *app) exists(name string) bool {
	info, err := os.Stat(filepath.Join(a.dir(name), "HEAD"))
	return err == nil && !info.IsDir()
}

type repoInfo struct {
	Name        string
	Description string
	Updated     time.Time
	Empty       bool
	Importing   *importJob
}

// apiRepos lists the repositories as JSON for other apps on the device
// (the Code app reaches it through its platform link, ADR-0019).
func (a *app) apiRepos(w http.ResponseWriter, _ *http.Request) {
	entries, err := os.ReadDir(a.repos)
	if err != nil {
		http.Error(w, "the repositories could not be read", http.StatusInternalServerError)
		return
	}
	type repo struct {
		Name        string    `json:"name"`
		Description string    `json:"description,omitempty"`
		Updated     time.Time `json:"updated,omitzero"`
		Empty       bool      `json:"empty"`
	}
	out := []repo{}
	for _, e := range entries {
		name, ok := strings.CutSuffix(e.Name(), ".git")
		if !ok || !e.IsDir() || !validRepoName(name) {
			continue
		}
		ri := a.describe(name)
		out = append(out, repo{Name: ri.Name, Description: ri.Description, Updated: ri.Updated, Empty: ri.Empty})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated.After(out[j].Updated) })
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (a *app) describe(name string) repoInfo {
	ri := repoInfo{Name: name, Description: a.description(name)}
	out, err := a.git.run(nil, a.dir(name), 1<<10, "for-each-ref", "--count=1", "--sort=-committerdate", "--format=%(committerdate:unix)", "refs/heads/")
	ts, _ := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64)
	if err != nil || ts == 0 {
		ri.Empty = true
	} else {
		ri.Updated = time.Unix(ts, 0)
	}
	return ri
}

func (a *app) description(name string) string {
	raw, err := os.ReadFile(filepath.Join(a.dir(name), "description"))
	if err != nil {
		return ""
	}
	d := strings.TrimSpace(string(raw))
	if strings.HasPrefix(d, "Unnamed repository;") {
		return ""
	}
	return d
}

func (a *app) list(w http.ResponseWriter, r *http.Request) {
	entries, err := os.ReadDir(a.repos)
	p := page{Mode: "list", Base: a.base, Host: hostOf(r)}
	if err != nil {
		p.Err = "The repositories could not be read."
	}
	for _, e := range entries {
		name, ok := strings.CutSuffix(e.Name(), ".git")
		if !ok || !e.IsDir() || !validRepoName(name) {
			continue
		}
		p.Repos = append(p.Repos, a.describe(name))
	}
	a.mu.Lock()
	for name, job := range a.imports {
		if job.Done && job.Err == "" {
			delete(a.imports, name)
			continue
		}
		j := *job
		p.Repos = append(p.Repos, repoInfo{Name: name, Importing: &j, Empty: true})
	}
	a.mu.Unlock()
	sort.Slice(p.Repos, func(i, j int) bool { return p.Repos[i].Updated.After(p.Repos[j].Updated) })
	render(w, p)
}

func (a *app) newForm(w http.ResponseWriter, r *http.Request) {
	render(w, page{Mode: "new", Base: a.base, Host: hostOf(r)})
}

func (a *app) create(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	name := strings.TrimSuffix(strings.TrimSpace(r.PostForm.Get("name")), ".git")
	fail := func(msg string) {
		render(w, page{Mode: "new", Base: a.base, Err: msg, Values: map[string]string{"name": name, "description": r.PostForm.Get("description")}})
	}
	if !validRepoName(name) {
		fail("Use letters, digits, dots, dashes and underscores for the name.")
		return
	}
	if a.exists(name) || a.importing(name) {
		fail("A repository with that name already exists.")
		return
	}
	branch := strings.TrimSpace(r.PostForm.Get("branch"))
	if branch == "" {
		branch = "main"
	}
	if _, err := a.git.run(nil, a.repos, 1<<12, "check-ref-format", "--branch", branch); err != nil {
		fail("That is not a valid branch name.")
		return
	}
	if _, err := a.git.run(nil, a.repos, 1<<12, "init", "--bare", "--quiet", "--initial-branch="+branch, "--", a.dir(name)); err != nil {
		fail("The repository could not be created.")
		return
	}
	a.setup(name, r.PostForm.Get("description"))
	redirect(w, "repo?name="+url.QueryEscape(name))
}

// setup applies per-repository settings: pushes over HTTP are allowed (the
// platform's login already decided who may reach this app).
func (a *app) setup(name, description string) {
	dir := a.dir(name)
	_, _ = a.git.run(nil, dir, 1<<10, "config", "http.receivepack", "true")
	_ = web.AtomicWrite(filepath.Join(dir, "description"), []byte(strings.TrimSpace(clip(description, 300))+"\n"), 0o600)
}

func (a *app) importing(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	job, ok := a.imports[name]
	return ok && !job.Done
}

// importRepo clones a remote repository into a new bare repository in the
// background. Only http, https and git URLs are accepted, so a URL can not
// make git run a local command or read device files.
func (a *app) importRepo(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	src := strings.TrimSpace(r.PostForm.Get("url"))
	u, err := url.Parse(src)
	name := strings.TrimSuffix(strings.TrimSpace(r.PostForm.Get("name")), ".git")
	if name == "" && err == nil {
		name = strings.TrimSuffix(filepath.Base(u.Path), ".git")
	}
	fail := func(msg string) {
		render(w, page{Mode: "new", Base: a.base, Err: msg, Values: map[string]string{"url": src, "iname": name}})
	}
	if err != nil || (u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "git") || u.Host == "" {
		fail("Use an https:// URL to import.")
		return
	}
	if !validRepoName(name) {
		fail("Choose a name with letters, digits, dots, dashes and underscores.")
		return
	}
	if a.exists(name) || a.importing(name) {
		fail("A repository with that name already exists.")
		return
	}
	job := &importJob{URL: u.Redacted(), Started: time.Now()}
	a.mu.Lock()
	a.imports[name] = job
	a.mu.Unlock()
	go a.runImport(name, src, job)
	redirect(w, "./")
}

func (a *app) runImport(name, src string, job *importJob) {
	tmp := a.dir(name) + ".importing"
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	_, err := a.git.run(ctx, a.repos, 1<<12, "clone", "--bare", "--quiet", "--", src, tmp)
	if err == nil {
		// A bare clone keeps the remote; drop it so the device copy stands alone.
		_, _ = a.git.run(nil, tmp, 1<<10, "remote", "remove", "origin")
		err = os.Rename(tmp, a.dir(name))
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	job.Done = true
	if err != nil {
		_ = os.RemoveAll(tmp)
		msg := err.Error()
		if strings.Contains(msg, "could not resolve host") || strings.Contains(msg, "Could not resolve host") {
			msg = "The UC-1 could not reach that server. Check that the Git app is allowed on a network with Internet."
		} else if strings.Contains(msg, "Authentication") || strings.Contains(msg, "terminal prompts disabled") {
			msg = "That repository needs a login. Only public repositories can be imported for now."
		}
		job.Err = msg
		return
	}
	a.setup(name, "Imported from "+job.URL)
}

func (a *app) repoFromQuery(w http.ResponseWriter, r *http.Request) (string, bool) {
	name := r.URL.Query().Get("name")
	if !validRepoName(name) || !a.exists(name) {
		http.NotFound(w, r)
		return "", false
	}
	return name, true
}

func (a *app) summary(w http.ResponseWriter, r *http.Request) {
	name, ok := a.repoFromQuery(w, r)
	if !ok {
		return
	}
	dir := a.dir(name)
	p := page{Mode: "repo", Base: a.base, Host: hostOf(r), Repo: a.describe(name)}
	p.Branches = a.git.refs(dir, "heads")
	p.Tags = a.git.refs(dir, "tags")
	p.Head = a.git.headBranch(dir)
	if commit, err := a.git.resolve(dir, r.URL.Query().Get("ref")); err == nil {
		p.Ref = r.URL.Query().Get("ref")
		if p.Ref == "" {
			p.Ref = p.Head
		}
		p.Entries, _ = a.git.tree(dir, commit, "")
		p.Commits, _ = a.git.log(dir, commit, "", 0, 8)
		for _, e := range p.Entries {
			if e.Type == "blob" && strings.HasPrefix(strings.ToLower(e.Name), "readme") {
				out, err := a.git.run(nil, dir, 64<<10, "cat-file", "blob", "--end-of-options", commit+":"+e.Path)
				if err == nil && utf8.Valid(out) {
					p.Text = string(out)
					p.Path = e.Name
				}
				break
			}
		}
	}
	render(w, p)
}

func (a *app) treeArgs(w http.ResponseWriter, r *http.Request) (name, ref, commit, path string, ok bool) {
	name, ok = a.repoFromQuery(w, r)
	if !ok {
		return
	}
	ref = r.URL.Query().Get("ref")
	var err error
	commit, err = a.git.resolve(a.dir(name), ref)
	if err != nil {
		http.Error(w, "No such branch, tag or commit.", http.StatusNotFound)
		return "", "", "", "", false
	}
	path, ok = cleanPath(r.URL.Query().Get("path"))
	if !ok {
		http.Error(w, "bad path", http.StatusBadRequest)
	}
	return
}

func (a *app) tree(w http.ResponseWriter, r *http.Request) {
	name, ref, commit, path, ok := a.treeArgs(w, r)
	if !ok {
		return
	}
	entries, err := a.git.tree(a.dir(name), commit, path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	render(w, page{Mode: "tree", Base: a.base, Repo: repoInfo{Name: name}, Ref: ref, Path: path, Crumbs: crumbs(path), Entries: entries})
}

func (a *app) blob(w http.ResponseWriter, r *http.Request) {
	name, ref, commit, path, ok := a.treeArgs(w, r)
	if !ok || path == "" {
		if ok {
			http.NotFound(w, r)
		}
		return
	}
	dir := a.dir(name)
	spec := commit + ":" + path
	sizeOut, err := a.git.run(nil, dir, 64, "cat-file", "-s", "--end-of-options", spec)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	size, _ := strconv.Atoi(strings.TrimSpace(string(sizeOut)))
	p := page{Mode: "blob", Base: a.base, Repo: repoInfo{Name: name}, Ref: ref, Path: path, Crumbs: crumbs(path), Size: size}
	if size <= maxBlobView {
		out, err := a.git.run(nil, dir, maxBlobView, "cat-file", "blob", "--end-of-options", spec)
		if err == nil && utf8.Valid(out) && !bytes.ContainsRune(out[:min(len(out), 8000)], 0) {
			p.Lines = strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
		} else {
			p.Binary = true
		}
	}
	render(w, p)
}

func (a *app) raw(w http.ResponseWriter, r *http.Request) {
	name, _, commit, path, ok := a.treeArgs(w, r)
	if !ok || path == "" {
		if ok {
			http.NotFound(w, r)
		}
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", hold.Attachment(filepath.Base(path)))
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	_ = a.git.stream(ctx, a.dir(name), w, "cat-file", "blob", "--end-of-options", commit+":"+path)
}

func (a *app) history(w http.ResponseWriter, r *http.Request) {
	name, ref, commit, path, ok := a.treeArgs(w, r)
	if !ok {
		return
	}
	pg, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if pg < 0 {
		pg = 0
	}
	const per = 50
	commits, err := a.git.log(a.dir(name), commit, path, pg*per, per+1)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	p := page{Mode: "log", Base: a.base, Repo: repoInfo{Name: name}, Ref: ref, Path: path, Page: pg}
	if len(commits) > per {
		commits = commits[:per]
		p.More = true
	}
	p.Commits = commits
	render(w, p)
}

type diffLine struct {
	Class string
	Text  string
}

func (a *app) commit(w http.ResponseWriter, r *http.Request) {
	name, ok := a.repoFromQuery(w, r)
	if !ok {
		return
	}
	dir := a.dir(name)
	id, err := a.git.resolve(dir, r.URL.Query().Get("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	head, err := a.git.run(nil, dir, 64<<10, "show", "-s", "--format=%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1f%P", "--end-of-options", id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	f := strings.SplitN(string(head), "\x1f", 7)
	if len(f) < 7 {
		http.NotFound(w, r)
		return
	}
	ts, _ := strconv.ParseInt(f[3], 10, 64)
	ci := commitInfo{ID: f[0], Short: f[0][:10], Author: f[1], Email: f[2], When: time.Unix(ts, 0), Subject: f[4]}
	buf := &limitedBuffer{buf: &bytes.Buffer{}, max: 1 << 20}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	_ = a.git.stream(ctx, dir, buf, "show", "--format=", "--stat", "--patch", "-M", "--no-color", "--end-of-options", id)
	var lines []diffLine
	for _, l := range strings.Split(buf.buf.String(), "\n") {
		c := ""
		switch {
		case strings.HasPrefix(l, "diff --git"), strings.HasPrefix(l, "index "), strings.HasPrefix(l, "+++"), strings.HasPrefix(l, "---"):
			c = "meta"
		case strings.HasPrefix(l, "@@"):
			c = "hunk"
		case strings.HasPrefix(l, "+"):
			c = "add"
		case strings.HasPrefix(l, "-"):
			c = "del"
		}
		lines = append(lines, diffLine{Class: c, Text: l})
	}
	render(w, page{Mode: "commit", Base: a.base, Repo: repoInfo{Name: name}, Commit: &ci, Body: strings.TrimSpace(f[5]), Parents: strings.Fields(f[6]), Diff: lines, Truncated: buf.Truncated})
}

func (a *app) archive(w http.ResponseWriter, r *http.Request) {
	name, ref, commit, _, ok := a.treeArgs(w, r)
	if !ok {
		return
	}
	label := ref
	if label == "" {
		label = commit[:10]
	}
	label = strings.ReplaceAll(label, "/", "-")
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", hold.Attachment(name+"-"+label+".zip"))
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()
	_ = a.git.stream(ctx, a.dir(name), w, "archive", "--format=zip", "--prefix="+name+"/", "--end-of-options", commit)
}

func (a *app) settings(w http.ResponseWriter, r *http.Request) {
	name, ok := a.repoFromQuery(w, r)
	if !ok {
		return
	}
	dir := a.dir(name)
	render(w, page{Mode: "settings", Base: a.base, Repo: a.describe(name), Branches: a.git.refs(dir, "heads"), Head: a.git.headBranch(dir)})
}

func (a *app) saveSettings(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	name := r.PostForm.Get("name")
	if !validRepoName(name) || !a.exists(name) {
		http.NotFound(w, r)
		return
	}
	dir := a.dir(name)
	_ = web.AtomicWrite(filepath.Join(dir, "description"), []byte(clip(r.PostForm.Get("description"), 300)+"\n"), 0o600)
	if b := r.PostForm.Get("head"); b != "" {
		for _, have := range a.git.refs(dir, "heads") {
			if have == b {
				_, _ = a.git.run(nil, dir, 1<<10, "symbolic-ref", "HEAD", "refs/heads/"+b)
			}
		}
	}
	redirect(w, "repo?name="+url.QueryEscape(name))
}

func (a *app) deleteRepo(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	name := r.PostForm.Get("name")
	if !validRepoName(name) || !a.exists(name) {
		http.NotFound(w, r)
		return
	}
	if r.PostForm.Get("confirm") != name {
		dir := a.dir(name)
		render(w, page{Mode: "settings", Base: a.base, Repo: a.describe(name), Branches: a.git.refs(dir, "heads"), Head: a.git.headBranch(dir), Err: "Type the repository name to delete it."})
		return
	}
	// Rename first so a power loss mid-delete never leaves a half repository
	// that still looks valid.
	trash := a.dir(name) + ".deleting"
	if err := os.Rename(a.dir(name), trash); err == nil {
		_ = os.RemoveAll(trash)
	}
	redirect(w, "./")
}

func hostOf(r *http.Request) string {
	scheme := "http"
	if r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	host := r.Host
	if host == "" {
		host = "device.local"
	}
	return scheme + "://" + host
}

type crumb struct{ Name, Path string }

func crumbs(path string) []crumb {
	if path == "" {
		return nil
	}
	var out []crumb
	parts := strings.Split(path, "/")
	for i, p := range parts {
		out = append(out, crumb{Name: p, Path: strings.Join(parts[:i+1], "/")})
	}
	return out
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

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}
