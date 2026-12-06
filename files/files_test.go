package main

import (
	"bytes"
	"crypto/rand"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

func newTestApp(t *testing.T) (*app, http.Handler, string) {
	t.Helper()
	state := t.TempDir()
	st, err := openStore(state)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.root.Close() })
	a := &app{st: st}
	return a, web.Guard(a.handler()), state
}

type upFile struct {
	name string
	data []byte
}

func uploadReq(t *testing.T, dir string, files ...upFile) *http.Request {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for _, f := range files {
		fw, err := mw.CreateFormFile("files", f.name)
		if err != nil {
			t.Fatal(err)
		}
		fw.Write(f.data)
	}
	mw.Close()
	target := "/upload"
	if dir != "" {
		target += "?" + url.Values{"p": {dir}}.Encode()
	}
	req := httptest.NewRequest("POST", target, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	return req
}

func post(h http.Handler, target string, form url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", target, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func get(h http.Handler, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", target, nil))
	return rec
}

func do(h http.Handler, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestValidName(t *testing.T) {
	good := []string{"a", "report.pdf", "Photo (2).jpg", "été", "a b", strings.Repeat("x", 255), "日本語.txt", "a..b"}
	for _, n := range good {
		if !validName(n) {
			t.Errorf("validName(%q) = false", n)
		}
	}
	bad := []string{"", ".", "..", ".hidden", "a/b", `a\b`, "a\x00b", "a\nb", " a", "a ", strings.Repeat("x", 256),
		"\xff", "evil\u202egpj.exe", "a\u0085"}
	for _, n := range bad {
		if validName(n) {
			t.Errorf("validName(%q) = true", n)
		}
	}
}

func TestParseRel(t *testing.T) {
	for _, p := range []string{"..", "../etc", "a/../../etc", "/etc/passwd", "/", "a//b", "a/", "a/./b", `..\..\x`, "a\x00", ".git/config",
		strings.Repeat("a/", 70) + "a", strings.Repeat("x", 5000)} {
		if _, err := parseRel(p); err == nil {
			t.Errorf("parseRel(%q) accepted", p)
		}
	}
	segs, err := parseRel("Photos/2026")
	if err != nil || len(segs) != 2 {
		t.Fatalf("parseRel = %v, %v", segs, err)
	}
}

func TestCleanName(t *testing.T) {
	cases := map[string]string{
		"report.pdf":            "report.pdf",
		"../../etc/passwd":      "passwd",
		`C:\Users\me\notes.txt`: "notes.txt",
		".bashrc":               "_bashrc",
		"..":                    "_.",
		"":                      "upload",
		"a\x00b":                "a_b",
		"evil\u202egpj.exe":     "evil_gpj.exe",
	}
	for in, want := range cases {
		if got := cleanName(in); got != want {
			t.Errorf("cleanName(%q) = %q, want %q", in, got, want)
		}
	}
	long := strings.Repeat("é", 200) + ".txt"
	got := cleanName(long)
	if len(got) > maxName || !validName(got) || !strings.HasSuffix(got, ".txt") {
		t.Errorf("long name -> %q (%d bytes)", got, len(got))
	}
}

func TestUploadDownloadRoundTrip(t *testing.T) {
	_, h, state := newTestApp(t)
	big := make([]byte, 7<<20)
	rand.Read(big)
	rec := do(h, uploadReq(t, "", upFile{"big.bin", big}, upFile{"a.txt", []byte("hello")}, upFile{"page.html", []byte("<script>alert(1)</script>")}))
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("upload %d %s", rec.Code, rec.Body.String())
	}
	if loc := rec.Header().Get("Location"); !strings.Contains(loc, "n=3") {
		t.Fatalf("location %q", loc)
	}
	rec = get(h, "/download?p=big.bin")
	if rec.Code != 200 || !bytes.Equal(rec.Body.Bytes(), big) {
		t.Fatalf("download %d, %d bytes", rec.Code, rec.Body.Len())
	}
	rec = get(h, "/download?p=page.html")
	hd := rec.Header()
	if hd.Get("Content-Type") != "application/octet-stream" || hd.Get("X-Content-Type-Options") != "nosniff" ||
		!strings.HasPrefix(hd.Get("Content-Disposition"), "attachment;") || !strings.Contains(hd.Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("download headers %v", hd)
	}
	// No temporary files are left behind.
	if left, _ := os.ReadDir(filepath.Join(state, tmpDir)); len(left) != 0 {
		t.Fatalf("tmp not empty: %v", left)
	}
	// The listing shows them.
	rec = get(h, "/")
	for _, s := range []string{"big.bin", "a.txt", "7.0 MB", "used of"} {
		if !strings.Contains(rec.Body.String(), s) {
			t.Errorf("listing lacks %q", s)
		}
	}
}

func TestDownloadUnicodeName(t *testing.T) {
	_, h, _ := newTestApp(t)
	do(h, uploadReq(t, "", upFile{"résumé \"final\".pdf", []byte("x")}))
	rec := get(h, "/download?p="+url.QueryEscape("résumé \"final\".pdf"))
	cd := rec.Header().Get("Content-Disposition")
	if rec.Code != 200 || !strings.Contains(cd, "filename*=UTF-8''r%C3%A9sum%C3%A9%20_final_.pdf") || strings.Count(cd, `"`) != 2 {
		t.Fatalf("%d %q", rec.Code, cd)
	}
}

func TestUploadConflictNaming(t *testing.T) {
	_, h, state := newTestApp(t)
	for i := 0; i < 3; i++ {
		rec := do(h, uploadReq(t, "", upFile{"report.pdf", []byte{byte(i)}}))
		if rec.Code != http.StatusSeeOther {
			t.Fatal(rec.Code)
		}
		if i > 0 && !strings.Contains(rec.Header().Get("Location"), "r=1") {
			t.Fatalf("rename not reported: %s", rec.Header().Get("Location"))
		}
	}
	for i, n := range []string{"report.pdf", "report (2).pdf", "report (3).pdf"} {
		b, err := os.ReadFile(filepath.Join(state, filesDir, n))
		if err != nil || len(b) != 1 || b[0] != byte(i) {
			t.Fatalf("%s: %v %v", n, b, err)
		}
	}
	do(h, uploadReq(t, "", upFile{"README", []byte("1")}, upFile{"README", []byte("2")}))
	if _, err := os.Stat(filepath.Join(state, filesDir, "README (2)")); err != nil {
		t.Fatal(err)
	}
}

func TestUploadTooLarge(t *testing.T) {
	_, h, state := newTestApp(t)
	rec := do(h, uploadReq(t, "", upFile{"small.txt", []byte("ok")}, upFile{"huge.bin", make([]byte, 9<<20)}))
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "larger than 8 MB") {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(filepath.Join(state, filesDir, "huge.bin")); err == nil {
		t.Fatal("partial file kept")
	}
	if left, _ := os.ReadDir(filepath.Join(state, tmpDir)); len(left) != 0 {
		t.Fatalf("tmp not empty: %v", left)
	}
}

func TestFolders(t *testing.T) {
	_, h, state := newTestApp(t)
	if rec := post(h, "/mkdir", url.Values{"name": {"Photos"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("mkdir %d", rec.Code)
	}
	if rec := post(h, "/mkdir", url.Values{"name": {"Photos"}}); rec.Code != 400 || !strings.Contains(rec.Body.String(), "already here") {
		t.Fatalf("mkdir twice %d", rec.Code)
	}
	if rec := post(h, "/mkdir", url.Values{"p": {"Photos"}, "name": {"2026"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("nested mkdir %d", rec.Code)
	}
	for _, bad := range []string{"..", ".x", "a/b", `a\b`, ""} {
		if rec := post(h, "/mkdir", url.Values{"name": {bad}}); rec.Code != 400 {
			t.Errorf("mkdir %q = %d", bad, rec.Code)
		}
	}
	do(h, uploadReq(t, "Photos/2026", upFile{"cat.jpg", []byte("meow")}))
	if _, err := os.Stat(filepath.Join(state, filesDir, "Photos", "2026", "cat.jpg")); err != nil {
		t.Fatal(err)
	}
	rec := get(h, "/?p=Photos/2026")
	if !strings.Contains(rec.Body.String(), "cat.jpg") || !strings.Contains(rec.Body.String(), `href="./?p=Photos"`) {
		t.Fatalf("listing/breadcrumbs: %s", rec.Body.String())
	}
	// Empty state tells what to do.
	if rec := get(h, "/?p=Photos"); !strings.Contains(rec.Body.String(), "2026") {
		t.Fatal("subfolder not listed")
	}
	post(h, "/mkdir", url.Values{"name": {"Empty"}})
	if rec := get(h, "/?p=Empty"); !strings.Contains(rec.Body.String(), "This folder is empty") {
		t.Fatal("no empty state")
	}
	// Search finds nested files.
	if rec := get(h, "/?q=CAT"); !strings.Contains(rec.Body.String(), "Photos/2026/cat.jpg") {
		t.Fatalf("search: %s", rec.Body.String())
	}
}

func TestRenameMoveDelete(t *testing.T) {
	_, h, state := newTestApp(t)
	root := filepath.Join(state, filesDir)
	post(h, "/mkdir", url.Values{"name": {"A"}})
	post(h, "/mkdir", url.Values{"name": {"B"}})
	do(h, uploadReq(t, "A", upFile{"x.txt", []byte("x")}, upFile{"y.txt", []byte("y")}))
	do(h, uploadReq(t, "B", upFile{"x.txt", []byte("other")}))

	// Rename, and refuse to rename over an existing name.
	if rec := post(h, "/rename", url.Values{"p": {"A/x.txt"}, "name": {"z.txt"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("rename %d %s", rec.Code, rec.Body.String())
	}
	if rec := post(h, "/rename", url.Values{"p": {"A/z.txt"}, "name": {"y.txt"}}); rec.Code != 400 {
		t.Fatalf("rename over = %d", rec.Code)
	}
	for _, bad := range []string{"../z", ".z", "a/b", ""} {
		if rec := post(h, "/rename", url.Values{"p": {"A/z.txt"}, "name": {bad}}); rec.Code != 400 {
			t.Errorf("rename to %q = %d", bad, rec.Code)
		}
	}
	// Move, and refuse to overwrite in the target folder.
	if rec := post(h, "/move", url.Values{"p": {"A/z.txt"}, "to": {"B"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("move %d", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(root, "B", "z.txt")); err != nil {
		t.Fatal(err)
	}
	post(h, "/rename", url.Values{"p": {"B/x.txt"}, "name": {"y.txt"}})
	if rec := post(h, "/move", url.Values{"p": {"A/y.txt"}, "to": {"B"}}); rec.Code != 400 {
		t.Fatalf("move over = %d", rec.Code)
	}
	if b, _ := os.ReadFile(filepath.Join(root, "B", "y.txt")); string(b) != "other" {
		t.Fatal("file overwritten")
	}
	// A folder cannot move into itself.
	post(h, "/mkdir", url.Values{"p": {"A"}, "name": {"Sub"}})
	if rec := post(h, "/move", url.Values{"p": {"A"}, "to": {"A/Sub"}}); rec.Code != 400 {
		t.Fatalf("move into self = %d", rec.Code)
	}
	// Move to the top folder.
	if rec := post(h, "/move", url.Values{"p": {"A/Sub"}, "to": {""}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("move to top = %d", rec.Code)
	}
	// Delete needs confirmation.
	if rec := get(h, "/delete?p=A"); !strings.Contains(rec.Body.String(), "cannot be undone") {
		t.Fatal("no confirmation page")
	}
	if rec := post(h, "/delete", url.Values{"p": {"A"}}); rec.Code != http.StatusSeeOther || !strings.HasPrefix(rec.Header().Get("Location"), "delete?") {
		t.Fatalf("unconfirmed delete %d", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(root, "A")); err != nil {
		t.Fatal("deleted without confirmation")
	}
	if rec := post(h, "/delete", url.Values{"p": {"A"}, "confirm": {"yes"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("delete %d", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(root, "A")); err == nil {
		t.Fatal("folder still there")
	}
	if rec := post(h, "/delete", url.Values{"p": {"B/y.txt"}, "confirm": {"yes"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("delete file %d", rec.Code)
	}
	// The top folder itself cannot be deleted, renamed or moved.
	for _, path := range []string{"/delete", "/rename", "/move"} {
		if rec := post(h, path, url.Values{"p": {""}, "confirm": {"yes"}, "name": {"x"}}); rec.Code != 404 {
			t.Errorf("%s on top = %d", path, rec.Code)
		}
	}
}

func TestTraversalAndSymlinks(t *testing.T) {
	_, h, state := newTestApp(t)
	outside := filepath.Join(state, "secret.txt")
	os.WriteFile(outside, []byte("secret"), 0o600)
	root := filepath.Join(state, filesDir)
	os.WriteFile(filepath.Join(root, "real.txt"), []byte("real"), 0o600)
	os.Mkdir(filepath.Join(root, "d"), 0o700)
	os.Symlink(outside, filepath.Join(root, "out.txt"))
	os.Symlink("/etc", filepath.Join(root, "etc"))
	os.Symlink("real.txt", filepath.Join(root, "in.txt"))
	os.Symlink("d", filepath.Join(root, "dl"))

	for _, p := range []string{"../secret.txt", "..%2Fsecret.txt", "/etc/passwd", "%2Fetc%2Fpasswd", "out.txt", "etc/passwd", "in.txt",
		"dl", "d/../../secret.txt", "real.txt%00.png", "..", ".", "", "../tmp", "..%5Csecret.txt", "real.txt/", "dl/x"} {
		rec := get(h, "/download?p="+p)
		if rec.Code != 404 || strings.Contains(rec.Body.String(), "secret") || strings.Contains(rec.Body.String(), "root:") {
			t.Errorf("download %q = %d %q", p, rec.Code, rec.Body.String())
		}
		if p == "" {
			continue
		}
		if rec := get(h, "/?p="+p); rec.Code != 404 {
			t.Errorf("browse %q = %d", p, rec.Code)
		}
		if rec := get(h, "/item?p="+p); rec.Code != 404 {
			t.Errorf("item %q = %d", p, rec.Code)
		}
	}
	// Symlinks are not listed, searched or offered as move targets.
	body := get(h, "/").Body.String()
	for _, n := range []string{"out.txt", "etc", "in.txt", "dl"} {
		if strings.Contains(body, ">"+n+"<") {
			t.Errorf("symlink %s listed", n)
		}
	}
	if b := get(h, "/?q=passwd").Body.String(); strings.Contains(b, "etc/passwd") {
		t.Error("search followed a symlink")
	}
	// Changing things through symlinks or out of the root is refused.
	if rec := post(h, "/delete", url.Values{"p": {"out.txt"}, "confirm": {"yes"}}); rec.Code != 404 {
		t.Errorf("delete symlink %d", rec.Code)
	}
	if rec := post(h, "/move", url.Values{"p": {"real.txt"}, "to": {"dl"}}); rec.Code != 400 && rec.Code != 404 {
		t.Errorf("move into symlinked dir %d", rec.Code)
	}
	if rec := post(h, "/move", url.Values{"p": {"real.txt"}, "to": {".."}}); rec.Code != 404 {
		t.Errorf("move out %d", rec.Code)
	}
	if rec := post(h, "/rename", url.Values{"p": {"real.txt"}, "name": {"../../escaped"}}); rec.Code != 400 {
		t.Errorf("rename out %d", rec.Code)
	}
	if rec := do(h, uploadReq(t, "../", upFile{"x", []byte("x")})); rec.Code != 404 {
		t.Errorf("upload out %d", rec.Code)
	}
	if rec := do(h, uploadReq(t, "etc", upFile{"x", []byte("x")})); rec.Code != 404 {
		t.Errorf("upload into symlink %d", rec.Code)
	}
	if b, _ := os.ReadFile(outside); string(b) != "secret" {
		t.Fatal("outside file changed")
	}
	if _, err := os.Lstat(filepath.Join(root, "out.txt")); err != nil {
		t.Fatal("symlink was removed")
	}
	// A hostile upload name lands inside, cleaned.
	do(h, uploadReq(t, "", upFile{"../../escape.txt", []byte("x")}))
	if _, err := os.Stat(filepath.Join(state, "escape.txt")); err == nil {
		t.Fatal("upload escaped")
	}
}

func TestSort(t *testing.T) {
	es := []entry{{Name: "b", Size: 1}, {Name: "A", Size: 3}, {Name: "dir", Dir: true}, {Name: "c", Size: 2}}
	sortEntries(es, "size", true)
	if es[0].Name != "dir" || es[1].Name != "A" || es[3].Name != "b" {
		t.Fatalf("%v", es)
	}
	sortEntries(es, "name", false)
	if es[0].Name != "dir" || es[1].Name != "A" || es[2].Name != "b" {
		t.Fatalf("%v", es)
	}
}

func TestCrossSiteRefused(t *testing.T) {
	_, h, state := newTestApp(t)
	req := uploadReq(t, "", upFile{"x.txt", []byte("x")})
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	if rec := do(h, req); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site upload = %d", rec.Code)
	}
	req = httptest.NewRequest("POST", "/mkdir", strings.NewReader("name=evil"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Sec-Fetch-Site", "same-site")
	if rec := do(h, req); rec.Code != http.StatusForbidden {
		t.Fatalf("same-site mkdir = %d", rec.Code)
	}
	if left, _ := os.ReadDir(filepath.Join(state, filesDir)); len(left) != 0 {
		t.Fatalf("cross-site request changed files: %v", left)
	}
}

func TestPagesRender(t *testing.T) {
	_, h, _ := newTestApp(t)
	do(h, uploadReq(t, "", upFile{"<i>x<i>.txt", []byte("x")}))
	for _, target := range []string{"/", "/upload", "/mkdir", "/item?p=" + url.QueryEscape("<i>x<i>.txt"), "/delete?p=" + url.QueryEscape("<i>x<i>.txt"), "/?sort=size&order=desc", "/?q=x"} {
		rec := get(h, target)
		b := rec.Body.String()
		if rec.Code != 200 || !strings.Contains(b, `class="uc-bar"`) || strings.Contains(b, "<i>x<i>") {
			t.Errorf("%s: %d", target, rec.Code)
		}
		if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "default-src 'none'") || strings.Contains(csp, "script-src") {
			t.Errorf("%s csp %q", target, csp)
		}
	}
	if rec := get(h, "/healthz"); rec.Code != 200 {
		t.Fatal("healthz")
	}
}

func TestStartupClearsTmp(t *testing.T) {
	state := t.TempDir()
	os.MkdirAll(filepath.Join(state, tmpDir), 0o700)
	os.WriteFile(filepath.Join(state, tmpDir, "half"), []byte("x"), 0o600)
	st, err := openStore(state)
	if err != nil {
		t.Fatal(err)
	}
	st.root.Close()
	if left, _ := os.ReadDir(filepath.Join(state, tmpDir)); len(left) != 0 {
		t.Fatal("tmp kept")
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "files")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("files must have no network access")
	}
	c := m.Containers["web"]
	if c.Env["FILES_STATE"] != "/data" || c.Env["FILES_LISTEN"] != "0.0.0.0:8080" || c.MemoryLimitMiB > 64 {
		t.Fatalf("container %+v", c)
	}
	if _, ok := m.Volumes["files"]; !ok {
		t.Fatal("no files volume")
	}
}

func TestEmbeddedOnce(t *testing.T) {
	_, h, _ := newTestApp(t)
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("Sec-Fetch-Dest", "iframe")
	b := do(h, req).Body.String()
	if strings.Count(b, "<body data-embed") != 1 {
		t.Fatalf("body marked %d times", strings.Count(b, "<body data-embed"))
	}
}
