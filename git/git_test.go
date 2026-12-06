package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

func post(h http.Handler, target string, form url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", target, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func get(h http.Handler, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", target, nil))
	return rec
}

// gitc runs the developer's git client in dir with a throwaway identity.
func gitc(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	home := t.TempDir()
	cmd.Env = append(os.Environ(), "HOME="+home, "GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=Tester", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=Tester", "GIT_COMMITTER_EMAIL=t@example.com")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func TestPushCloneBrowse(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	a, err := newApp(t.TempDir(), "/")
	if err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	if rec := post(h, "/new", url.Values{"name": {"notes"}, "description": {"Field notes"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("create %d %s", rec.Code, rec.Body.String())
	}
	if rec := post(h, "/new", url.Values{"name": {"notes"}}); !strings.Contains(rec.Body.String(), "already exists") {
		t.Fatal("duplicate created")
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	work := t.TempDir()
	gitc(t, work, "init", "-q", "-b", "main")
	_ = os.MkdirAll(filepath.Join(work, "docs"), 0o755)
	_ = os.WriteFile(filepath.Join(work, "README.md"), []byte("# Notes\nhello <script>\n"), 0o644)
	_ = os.WriteFile(filepath.Join(work, "docs", "a.txt"), []byte("line one\nline two\n"), 0o644)
	_ = os.WriteFile(filepath.Join(work, "blob.bin"), []byte{0, 1, 2, 3}, 0o644)
	gitc(t, work, "add", ".")
	gitc(t, work, "commit", "-q", "-m", "First commit")
	gitc(t, work, "push", "-q", srv.URL+"/notes.git", "main")

	clone := filepath.Join(t.TempDir(), "c")
	gitc(t, "", "clone", "-q", srv.URL+"/notes.git", clone)
	if b, err := os.ReadFile(filepath.Join(clone, "docs", "a.txt")); err != nil || !strings.Contains(string(b), "line two") {
		t.Fatalf("clone content %q %v", b, err)
	}

	body := get(h, "/repo?name=notes").Body.String()
	for _, want := range []string{"Field notes", "First commit", "docs/", "&lt;script&gt;"} {
		if !strings.Contains(body, want) {
			t.Errorf("summary misses %q", want)
		}
	}
	if !strings.Contains(get(h, "/blob?name=notes&path=docs/a.txt").Body.String(), "line two") {
		t.Error("blob view")
	}
	if !strings.Contains(get(h, "/blob?name=notes&path=blob.bin").Body.String(), "Binary file") {
		t.Error("binary detection")
	}
	if rec := get(h, "/blob?name=notes&path=../../etc/passwd"); rec.Code != http.StatusBadRequest {
		t.Errorf("path traversal = %d", rec.Code)
	}
	if rec := get(h, "/tree?name=notes&ref=--output=/tmp/x"); rec.Code != http.StatusNotFound {
		t.Errorf("option injection = %d", rec.Code)
	}
	if list := get(h, "/api/repos").Body.String(); !strings.Contains(list, `"name":"notes"`) || !strings.Contains(list, `"description":"Field notes"`) || !strings.Contains(list, `"empty":false`) {
		t.Errorf("repo list = %s", list)
	}
	logBody := get(h, "/log?name=notes").Body.String()
	if !strings.Contains(logBody, "First commit") {
		t.Error("log")
	}
	id := strings.TrimSpace(gitc(t, work, "rev-parse", "HEAD"))
	if !strings.Contains(get(h, "/commit?name=notes&id="+id).Body.String(), `<div class="add">&#43;line one</div>`) {
		t.Error("commit diff")
	}
	rec := get(h, "/archive?name=notes&ref=main")
	if zip, _ := io.ReadAll(rec.Body); len(zip) < 4 || string(zip[:2]) != "PK" {
		t.Error("archive is not a zip")
	}
	if rec := post(h, "/delete", url.Values{"name": {"notes"}, "confirm": {"nope"}}); !strings.Contains(rec.Body.String(), "Type the repository name") {
		t.Error("delete without confirmation")
	}
	post(h, "/delete", url.Values{"name": {"notes"}, "confirm": {"notes"}})
	if a.exists("notes") {
		t.Error("repository not deleted")
	}
}

func TestImportRefusesLocalURLs(t *testing.T) {
	a, err := newApp(t.TempDir(), "/")
	if err != nil {
		t.Skip(err)
	}
	h := a.handler()
	for _, u := range []string{"file:///etc", "ext::sh -c id", "/data/repos/x.git", "ssh://host/x"} {
		rec := post(h, "/import", url.Values{"url": {u}, "name": {"x"}})
		if !strings.Contains(rec.Body.String(), "https://") {
			t.Errorf("%q was not refused", u)
		}
	}
}

func TestNames(t *testing.T) {
	for _, ok := range []string{"a1", "my-project", "v1.2_x"} {
		if !validRepoName(ok) {
			t.Errorf("%q rejected", ok)
		}
	}
	for _, bad := range []string{"", "-x", ".hidden", "a/b", "x.git", "a..b", "a b"} {
		if validRepoName(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestManifest(t *testing.T) { manifestcheck.Load(t, "git") }
