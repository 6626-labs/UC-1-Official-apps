package main

import (
	"net"
	"net/http"
	"net/http/cgi"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// fakeGitApp serves bare repositories the way the Git app does (smart HTTP
// through git http-backend, a JSON list, the New form) on a Unix socket, the
// way the platform link presents it to Code.
func fakeGitApp(t *testing.T) (sock string, repos string) {
	t.Helper()
	bin, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	repos = filepath.Join(dir, "repos")
	_ = os.MkdirAll(repos, 0o755)
	mk := func(name string) {
		if out, err := exec.Command(bin, "init", "-q", "--bare", "-b", "main", filepath.Join(repos, name+".git")).CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
		_ = exec.Command(bin, "-C", filepath.Join(repos, name+".git"), "config", "http.receivepack", "true").Run()
	}
	mk("notes")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/repos", func(w http.ResponseWriter, _ *http.Request) {
		entries, _ := os.ReadDir(repos)
		var names []string
		for _, e := range entries {
			names = append(names, `{"name":"`+strings.TrimSuffix(e.Name(), ".git")+`","empty":false}`)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("[" + strings.Join(names, ",") + "]"))
	})
	mux.HandleFunc("POST /new", func(w http.ResponseWriter, r *http.Request) {
		mk(r.FormValue("name"))
		http.Redirect(w, r, "./", http.StatusSeeOther)
	})
	mux.Handle("/", &cgi.Handler{Path: bin, Args: []string{"http-backend"}, Env: []string{"GIT_PROJECT_ROOT=" + repos, "GIT_HTTP_EXPORT_ALL=1", "REMOTE_USER=owner"}})
	sock = filepath.Join(dir, "git.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: mux}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return sock, repos
}

func gitApp(t *testing.T, sock string) (tc, string) {
	dir := t.TempDir()
	a, err := newApp(dir, sock)
	if err != nil {
		t.Fatal(err)
	}
	return tc{t: t, h: a.handler()}, dir
}

func (c tc) ok(method, target string, body any) map[string]any {
	c.t.Helper()
	rec, out := c.call(method, target, body)
	if rec.Code/100 != 2 {
		c.t.Fatalf("%s %s = %d %s", method, target, rec.Code, rec.Body)
	}
	return out
}

func files(st map[string]any) map[string]string {
	out := map[string]string{}
	for _, f := range st["files"].([]any) {
		m := f.(map[string]any)
		out[m["path"].(string)] = m["staging"].(string) + m["worktree"].(string)
	}
	return out
}

func TestGitWithTheGitApp(t *testing.T) {
	sock, repos := fakeGitApp(t)
	c, _ := gitApp(t, sock)

	if st := c.ok("GET", "/api/git/status?project=x", nil); st["repo"] != false || st["link"] != true {
		// project x does not exist: not a repo, but the link is up
		t.Fatalf("status %v", st)
	}
	if out, _ := c.call("GET", "/api/git/repos", nil); !strings.Contains(out.Body.String(), `"notes"`) {
		t.Fatalf("repos %s", out.Body)
	}
	// Clone the empty repository, write, stage, commit, push.
	c.ok("POST", "/api/git/clone", map[string]string{"repo": "notes"})
	c.ok("PUT", "/api/file?path=notes/README.md", map[string]string{"content": "# Notes\n"})
	c.ok("POST", "/api/new", map[string]string{"path": "notes/src/a.go"})
	st := c.ok("GET", "/api/git/status?project=notes", nil)
	if st["repo"] != true || st["remote"] != "notes" || st["branch"] != "main" || files(st)["README.md"] != "??" {
		t.Fatalf("status after edit %v", st)
	}
	if rec, _ := c.call("POST", "/api/git/commit", map[string]any{"project": "notes", "message": "x"}); rec.Code != 400 {
		t.Fatal("commit with nothing staged")
	}
	c.ok("POST", "/api/git/stage", map[string]any{"project": "notes", "paths": []string{"README.md"}})
	if f := files(c.ok("GET", "/api/git/status?project=notes", nil)); f["README.md"] != "A " || f["src/a.go"] != "??" {
		t.Fatalf("staged %v", f)
	}
	c.ok("POST", "/api/git/unstage", map[string]any{"project": "notes", "paths": []string{"README.md"}})
	if f := files(c.ok("GET", "/api/git/status?project=notes", nil)); f["README.md"] != "??" {
		t.Fatalf("unstaged before first commit %v", f)
	}
	// Smart commit: nothing staged + all = stage everything.
	c.ok("POST", "/api/git/commit", map[string]any{"project": "notes", "message": "First", "all": true, "name": "Ada", "email": "ada@example.org"})
	if f := files(c.ok("GET", "/api/git/status?project=notes", nil)); len(f) != 0 {
		t.Fatalf("clean after commit %v", f)
	}
	c.ok("POST", "/api/git/push", map[string]string{"project": "notes"})
	out, err := exec.Command("git", "-C", filepath.Join(repos, "notes.git"), "log", "--format=%an %s", "main").CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "Ada First" {
		t.Fatalf("pushed log %q %v", out, err)
	}

	// A second copy changes the file; the first pulls it.
	c.ok("POST", "/api/git/clone", map[string]string{"repo": "notes", "project": "notes2"})
	c.ok("PUT", "/api/file?path=notes2/README.md", map[string]string{"content": "# Notes v2\n"})
	c.ok("POST", "/api/git/commit", map[string]any{"project": "notes2", "message": "Second", "all": true})
	c.ok("POST", "/api/git/push", map[string]string{"project": "notes2"})
	if st := c.ok("GET", "/api/git/status?project=notes", nil); st["behind"].(float64) != 0 {
		t.Fatalf("behind before fetch %v", st)
	}
	c.ok("POST", "/api/git/pull", map[string]string{"project": "notes"})
	if _, f := c.call("GET", "/api/file?path=notes/README.md", nil); f["content"] != "# Notes v2\n" {
		t.Fatalf("pulled content %v", f)
	}

	// Diff sources, discard.
	c.ok("PUT", "/api/file?path=notes/README.md", map[string]string{"content": "mine\n"})
	if s := c.ok("GET", "/api/git/show?project=notes&path=README.md&ref=HEAD", nil); s["content"] != "# Notes v2\n" {
		t.Fatalf("show HEAD %v", s)
	}
	c.ok("POST", "/api/git/discard", map[string]any{"project": "notes", "paths": []string{"README.md"}})
	if _, f := c.call("GET", "/api/file?path=notes/README.md", nil); f["content"] != "# Notes v2\n" {
		t.Fatalf("discarded content %v", f)
	}

	// Branches: create, switch back, list.
	c.ok("POST", "/api/git/checkout", map[string]any{"project": "notes", "branch": "feature", "create": true})
	b := c.ok("GET", "/api/git/branches?project=notes", nil)
	if b["current"] != "feature" || len(b["local"].([]any)) != 2 {
		t.Fatalf("branches %v", b)
	}
	if rec, _ := c.call("POST", "/api/git/checkout", map[string]any{"project": "notes", "branch": "bad..name"}); rec.Code != 400 {
		t.Fatal("bad branch name accepted")
	}

	// Publish a new local project as a new Git app repository.
	c.ok("POST", "/api/projects", map[string]string{"name": "fresh"})
	c.ok("POST", "/api/git/init", map[string]string{"project": "fresh"})
	c.ok("PUT", "/api/file?path=fresh/a.txt", map[string]string{"content": "a\n"})
	c.ok("POST", "/api/git/commit", map[string]any{"project": "fresh", "message": "Start", "all": true})
	c.ok("POST", "/api/git/publish", map[string]string{"project": "fresh", "repo": "fresh"})
	if _, err := os.Stat(filepath.Join(repos, "fresh.git", "refs", "heads", "main")); err != nil {
		t.Fatalf("published branch missing: %v", err)
	}

	// The file API never touches .git, and the tree hides it.
	if rec, _ := c.call("GET", "/api/file?path=notes/.git/config", nil); rec.Code != 400 {
		t.Errorf(".git readable through the file API: %d", rec.Code)
	}
	if rec, _ := c.call("GET", "/api/list?path=notes", nil); strings.Contains(rec.Body.String(), `".git"`) {
		t.Errorf(".git listed: %s", rec.Body)
	}
}

func TestGitWithoutTheGitApp(t *testing.T) {
	c, _ := gitApp(t, filepath.Join(t.TempDir(), "absent.sock"))
	c.ok("POST", "/api/projects", map[string]string{"name": "solo"})
	if st := c.ok("GET", "/api/git/status?project=solo", nil); st["link"] != false || st["repo"] != false {
		t.Fatalf("status %v", st)
	}
	// Local source control works without the Git app.
	c.ok("POST", "/api/git/init", map[string]string{"project": "solo"})
	c.ok("PUT", "/api/file?path=solo/a.txt", map[string]string{"content": "a\n"})
	c.ok("POST", "/api/git/commit", map[string]any{"project": "solo", "message": "Local", "all": true})
	if l, _ := c.call("GET", "/api/git/log?project=solo", nil); !strings.Contains(l.Body.String(), "Local") {
		t.Fatalf("log %s", l.Body)
	}
	for _, p := range []string{"/api/git/repos"} {
		if rec, _ := c.call("GET", p, nil); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("%s without the Git app = %d", p, rec.Code)
		}
	}
	if rec, _ := c.call("POST", "/api/git/clone", map[string]string{"repo": "x"}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("clone without the Git app = %d", rec.Code)
	}
}
