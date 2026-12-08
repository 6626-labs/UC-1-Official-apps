package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

func testApp(t *testing.T) (*app, string) {
	t.Helper()
	dir := t.TempDir()
	a, err := newApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	a.now = func() time.Time { return time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC) }
	return a, dir
}

func do(h http.Handler, method, target string, form url.Values, hdr ...string) *httptest.ResponseRecorder {
	body := ""
	if form != nil {
		body = form.Encode()
	}
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func firstList(a *app) *list {
	var l *list
	a.st.view(func(d *data) { l = d.Lists[0] })
	return l
}

func texts(l *list) string {
	var out []string
	for _, t := range l.Tasks {
		out = append(out, t.Text)
	}
	return strings.Join(out, ",")
}

func TestStoreStartsWithInboxAndPersists(t *testing.T) {
	a, dir := testApp(t)
	l := firstList(a)
	if l.Name != "Inbox" {
		t.Fatalf("first list %q", l.Name)
	}
	if err := a.st.update(func(d *data) error { _, err := addTask(d, l.ID, "  buy milk \n"); return err }); err != nil {
		t.Fatal(err)
	}
	b, err := newApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := texts(firstList(b)); got != "buy milk" {
		t.Fatalf("reloaded tasks %q", got)
	}
	info, _ := os.Stat(filepath.Join(dir, "todo.json"))
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("file mode %v", info.Mode())
	}
}

func TestStoreRefusesCorruptFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "todo.json")
	os.WriteFile(path, []byte("{not json"), 0o600)
	if _, err := newApp(dir); err == nil {
		t.Fatal("corrupt file accepted")
	}
	if raw, _ := os.ReadFile(path); string(raw) != "{not json" {
		t.Fatal("corrupt file was overwritten")
	}
}

func TestStoreRollsBackFailedChange(t *testing.T) {
	a, _ := testApp(t)
	l := firstList(a)
	err := a.st.update(func(d *data) error {
		d.Lists[0].Name = "changed"
		return userError("no")
	})
	if err == nil || firstList(a).Name != "Inbox" {
		t.Fatalf("not rolled back: %v %q", err, firstList(a).Name)
	}
	// A write failure also rolls back.
	a.st.path = filepath.Join(t.TempDir(), "missing", "todo.json")
	if err := a.st.update(func(d *data) error { _, err := addTask(d, l.ID, "x"); return err }); err == nil {
		t.Fatal("write to a missing directory succeeded")
	}
	if len(firstList(a).Tasks) != 0 {
		t.Fatal("unsaved task kept in memory")
	}
}

func TestValidation(t *testing.T) {
	d := &data{Lists: []*list{{ID: "L", Name: "Inbox"}}}
	if _, err := addTask(d, "L", "   "); err == nil {
		t.Fatal("empty task accepted")
	}
	if _, err := addTask(d, "L", strings.Repeat("é", maxText+1)); err == nil {
		t.Fatal("long task accepted")
	}
	if _, err := addTask(d, "nope", "x"); err != errNotFound {
		t.Fatalf("unknown list: %v", err)
	}
	id, err := addTask(d, "L", "a\tb\x00c\r\nd")
	if err != nil || d.Lists[0].Tasks[0].Text != "a bc d" {
		t.Fatalf("clean text: %q %v", d.Lists[0].Tasks[0].Text, err)
	}
	if err := editTask(d, "L", id, "a", "2026-13-01", ""); err == nil {
		t.Fatal("bad date accepted")
	}
	if err := editTask(d, "L", id, "a", "2026-12-24", "line 1\r\nline 2"); err != nil {
		t.Fatal(err)
	}
	if tk := d.Lists[0].Tasks[0]; tk.Due != "2026-12-24" || tk.Note != "line 1\nline 2" {
		t.Fatalf("edited %+v", tk)
	}
	if err := editTask(d, "L", id, "a", "", strings.Repeat("x", maxNote+1)); err == nil {
		t.Fatal("long note accepted")
	}
	if _, err := addList(d, strings.Repeat("x", maxName+1)); err == nil {
		t.Fatal("long list name accepted")
	}
	if err := deleteList(d, "L"); err == nil {
		t.Fatal("deleted the only list")
	}
	for len(d.Lists) < maxLists {
		if _, err := addList(d, "x"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := addList(d, "one too many"); err == nil {
		t.Fatal("list cap not enforced")
	}
}

func TestMoveAndClear(t *testing.T) {
	d := &data{Lists: []*list{{ID: "L", Name: "Inbox"}}}
	ids := map[string]string{}
	for _, s := range []string{"a", "b", "c", "d"} {
		ids[s], _ = addTask(d, "L", s)
	}
	l := d.Lists[0]
	moveTask(d, "L", ids["c"], -1, "all")
	if texts(l) != "a,c,b,d" {
		t.Fatal(texts(l))
	}
	moveTask(d, "L", ids["a"], -1, "all") // already first
	moveTask(d, "L", ids["a"], 1, "all")
	if texts(l) != "c,a,b,d" {
		t.Fatal(texts(l))
	}
	// Under a filter, a task skips past hidden ones.
	toggleTask(d, "L", ids["b"])
	moveTask(d, "L", ids["d"], -1, "active")
	if texts(l) != "c,d,a,b" {
		t.Fatal(texts(l))
	}
	moveTask(d, "L", ids["c"], 1, "active")
	if texts(l) != "d,c,a,b" {
		t.Fatal(texts(l))
	}
	if n, _ := clearDone(d, "L"); n != 1 || texts(l) != "d,c,a" || l.left() != 3 {
		t.Fatalf("clear: %d %s", n, texts(l))
	}
}

func TestHandlers(t *testing.T) {
	a, _ := testApp(t)
	h := a.handler()
	inbox := firstList(a).ID

	rec := do(h, "GET", "/", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "No tasks here yet") || !strings.Contains(rec.Body.String(), `class="uc-bar"`) {
		t.Fatalf("home %d", rec.Code)
	}
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "script-src 'self';") {
		t.Fatalf("csp %q", csp)
	}

	// Add redirects (POST-redirect-GET) to a relative address.
	rec = do(h, "POST", "/add", url.Values{"l": {inbox}, "text": {"Water plants"}})
	if rec.Code != http.StatusSeeOther || !strings.HasPrefix(rec.Header().Get("Location"), "./?l="+inbox) {
		t.Fatalf("add %d %q", rec.Code, rec.Header().Get("Location"))
	}
	do(h, "POST", "/add", url.Values{"l": {inbox}, "text": {"Call <Ann>"}})
	l := firstList(a)
	water, call := l.Tasks[0].ID, l.Tasks[1].ID

	// Empty text shows the page with an error instead of redirecting.
	rec = do(h, "POST", "/add", url.Values{"l": {inbox}, "text": {" "}})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `role="alert"`) {
		t.Fatalf("empty add %d", rec.Code)
	}

	rec = do(h, "GET", "/", nil)
	body := rec.Body.String()
	if !strings.Contains(body, "Call &lt;Ann&gt;") || strings.Contains(body, "<Ann>") {
		t.Fatal("task text not escaped")
	}
	if !strings.Contains(body, "2 left") {
		t.Fatal("no remaining count")
	}

	// Toggle with the script answers JSON; without it, redirects.
	rec = do(h, "POST", "/task", url.Values{"l": {inbox}, "t": {water}, "op": {"toggle"}, "js": {"1"}})
	var out struct {
		Done bool
		Left int
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || !out.Done || out.Left != 1 {
		t.Fatalf("toggle json %s", rec.Body.String())
	}
	if rec = do(h, "POST", "/task", url.Values{"l": {inbox}, "t": {call}, "op": {"up"}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("move %d", rec.Code)
	}
	if texts(firstList(a)) != "Call <Ann>,Water plants" {
		t.Fatal(texts(firstList(a)))
	}

	// Filters.
	if b := do(h, "GET", "/?l="+inbox+"&f=active", nil).Body.String(); strings.Contains(b, "Water plants") || !strings.Contains(b, "Call &lt;Ann&gt;") {
		t.Fatal("active filter")
	}
	if b := do(h, "GET", "/?l="+inbox+"&f=done", nil).Body.String(); !strings.Contains(b, "Water plants") || strings.Contains(b, "Call &lt;Ann&gt;") {
		t.Fatal("done filter")
	}

	// Edit: an overdue due date is marked.
	if rec = do(h, "GET", "/edit?l="+inbox+"&t="+call, nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), "Edit task") {
		t.Fatalf("edit form %d", rec.Code)
	}
	rec = do(h, "POST", "/edit", url.Values{"l": {inbox}, "t": {call}, "text": {"Call Ann"}, "due": {"2026-12-01"}, "note": {"About the trip"}})
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("edit %d %s", rec.Code, rec.Body.String())
	}
	b := do(h, "GET", "/", nil).Body.String()
	if !strings.Contains(b, "Overdue · Tue 1 Dec") || !strings.Contains(b, "About the trip") {
		t.Fatal("overdue task not marked")
	}
	if rec = do(h, "POST", "/edit", url.Values{"l": {inbox}, "t": {call}, "text": {"Call Ann"}, "due": {"tomorrow"}}); !strings.Contains(rec.Body.String(), "YYYY-MM-DD") {
		t.Fatal("bad date not reported")
	}

	// Clear done.
	do(h, "POST", "/clear", url.Values{"l": {inbox}})
	if texts(firstList(a)) != "Call Ann" {
		t.Fatal(texts(firstList(a)))
	}

	// Lists: create, rename, delete.
	rec = do(h, "POST", "/newlist", url.Values{"name": {"Groceries"}})
	loc := rec.Header().Get("Location")
	gid := strings.TrimPrefix(loc, "./?l=")
	if rec.Code != http.StatusSeeOther || gid == loc {
		t.Fatalf("new list %d %q", rec.Code, loc)
	}
	do(h, "POST", "/renamelist", url.Values{"l": {gid}, "name": {"Shopping"}})
	if b := do(h, "GET", "/?l="+gid, nil).Body.String(); !strings.Contains(b, "<span>Shopping</span>") {
		t.Fatal("rename")
	}
	if rec = do(h, "POST", "/deletelist", url.Values{"l": {gid}}); rec.Code != http.StatusSeeOther {
		t.Fatalf("delete list %d", rec.Code)
	}
	if rec = do(h, "POST", "/deletelist", url.Values{"l": {inbox}}); !strings.Contains(rec.Body.String(), "at least one list") {
		t.Fatal("deleted the only list")
	}

	// Delete a task; unknown ids are 404.
	do(h, "POST", "/task", url.Values{"l": {inbox}, "t": {call}, "op": {"delete"}})
	if len(firstList(a).Tasks) != 0 {
		t.Fatal("task not deleted")
	}
	if rec = do(h, "POST", "/task", url.Values{"l": {inbox}, "t": {"nope"}, "op": {"toggle"}}); rec.Code != 404 {
		t.Fatalf("unknown task %d", rec.Code)
	}
}

func TestGuardAndLimits(t *testing.T) {
	a, _ := testApp(t)
	h := a.handler()
	inbox := firstList(a).ID
	rec := do(h, "POST", "/add", url.Values{"l": {inbox}, "text": {"evil"}}, "Sec-Fetch-Site", "cross-site")
	if rec.Code != http.StatusForbidden || len(firstList(a).Tasks) != 0 {
		t.Fatalf("cross-site post %d", rec.Code)
	}
	big := url.Values{"l": {inbox}, "text": {strings.Repeat("x", maxBody)}}
	if rec = do(h, "POST", "/add", big); rec.Code != http.StatusBadRequest {
		t.Fatalf("oversized body %d", rec.Code)
	}
	if rec = do(h, "GET", "/healthz", nil); rec.Body.String() != "ok\n" {
		t.Fatal("healthz")
	}
	if rec = do(h, "GET", "/static/todo.js", nil); rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("script %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	// Inside the dashboard iframe the page is marked for embedding.
	if b := do(h, "GET", "/", nil, "Sec-Fetch-Dest", "iframe").Body.String(); !strings.Contains(b, "<body data-embed") {
		t.Fatal("not marked as embedded")
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "todo")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("to-do must have no network access")
	}
	c := m.Containers["web"]
	if c.Env["TODO_STATE"] != "/data" || c.MemoryLimitMiB > 64 {
		t.Fatalf("container %+v", c)
	}
}
