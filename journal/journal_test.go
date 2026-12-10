package main

import (
	"archive/zip"
	"bytes"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
)

func init() { vault.KDF = vault.Params{Time: 1, MemoryKiB: 64, Threads: 1} }

// afterFailure waits out the unlock throttle that follows a wrong passphrase.
func afterFailure() { time.Sleep(2100 * time.Millisecond) }

// clock is a fixed "today" for every test.
var clock = time.Date(2026, 12, 9, 12, 0, 0, 0, time.Local)

func newTestApp(t *testing.T) *app {
	t.Helper()
	a, err := newApp(t.TempDir(), "/apps/journal/", func() time.Time { return clock })
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// call sends a request and returns the recorder. form is url-encoded unless
// body is set (for multipart).
func call(t *testing.T, h http.Handler, method, path string, form url.Values, cookie string, body *bytes.Buffer, ctype string) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	switch {
	case body != nil:
		req = httptest.NewRequest(method, path, body)
		req.Header.Set("Content-Type", ctype)
	case form != nil:
		req = httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	default:
		req = httptest.NewRequest(method, path, nil)
	}
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: "uc1_journal", Value: cookie})
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func get(t *testing.T, h http.Handler, path, cookie string) *httptest.ResponseRecorder {
	return call(t, h, "GET", path, nil, cookie, nil, "")
}

func post(t *testing.T, h http.Handler, path string, form url.Values, cookie string) *httptest.ResponseRecorder {
	return call(t, h, "POST", path, form, cookie, nil, "")
}

// multi posts a multipart form; files maps field name to bytes.
func multi(t *testing.T, h http.Handler, path string, fields url.Values, files map[string][]byte, cookie string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, vs := range fields {
		for _, v := range vs {
			_ = mw.WriteField(k, v)
		}
	}
	for name, data := range files {
		fw, err := mw.CreateFormFile(name, name+".png")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = fw.Write(data)
	}
	_ = mw.Close()
	return call(t, h, "POST", path, nil, cookie, &buf, mw.FormDataContentType())
}

// sessionOf returns the cookie value a response set, or "".
func sessionOf(rec *httptest.ResponseRecorder) string {
	for _, c := range rec.Result().Cookies() {
		if c.Name == "uc1_journal" && c.Value != "" {
			return c.Value
		}
	}
	return ""
}

const pass = "correct horse"

// setUp creates a journal and returns its session cookie.
func setUp(t *testing.T, a *app, passphrase string) string {
	t.Helper()
	rec := post(t, a.handler(), "/setup", url.Values{"passphrase": {passphrase}, "confirm": {passphrase}}, "")
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("setup: %d %s", rec.Code, rec.Body.String())
	}
	return sessionOf(rec)
}

func pngBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 8, 6))
	for x := 0; x < 8; x++ {
		img.Set(x, 2, color.RGBA{R: 200, A: 255})
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestSetupUnlockLock(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	if !strings.Contains(get(t, h, "/", "").Body.String(), "Create journal") {
		t.Fatal("setup page missing")
	}
	rec := post(t, h, "/setup", url.Values{"passphrase": {pass}, "confirm": {"nope nope"}}, "")
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "do not match") {
		t.Fatalf("mismatch: %d", rec.Code)
	}
	rec = post(t, h, "/setup", url.Values{"passphrase": {"short"}, "confirm": {"short"}}, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("short passphrase accepted: %d", rec.Code)
	}
	cookie := setUp(t, a, pass)
	if cookie == "" {
		t.Fatal("no session")
	}
	if rec := get(t, h, "/day", cookie); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Save entry") {
		t.Fatalf("day page: %d", rec.Code)
	}
	if rec := get(t, h, "/day", ""); rec.Code != http.StatusSeeOther {
		t.Fatalf("locked day page should redirect: %d", rec.Code)
	}
	if rec := post(t, h, "/lock", nil, cookie); rec.Code != http.StatusSeeOther {
		t.Fatalf("lock: %d", rec.Code)
	}
	if rec := get(t, h, "/day", cookie); rec.Code != http.StatusSeeOther {
		t.Fatal("session survived lock")
	}
	if rec := post(t, h, "/unlock", url.Values{"passphrase": {"wrong wrong"}}, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("wrong passphrase: %d", rec.Code)
	}
	afterFailure()
	if rec := post(t, h, "/unlock", url.Values{"passphrase": {pass}}, ""); sessionOf(rec) == "" {
		t.Fatal("right passphrase did not open")
	}
}

func TestDaySaveSearchAndEmpty(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	form := url.Values{
		"d": {"2026-12-09"}, "was": {"free"}, "title": {"A good walk"}, "mood": {"great"},
		"weather": {"sunny"}, "body": {"Hello journal\r\nsecond line  "}, "tags": {"work, #ideas, work"},
		"place": {"the lake"}, "star": {"1"},
	}
	rec := post(t, h, "/day", form, c)
	if rec.Code != http.StatusSeeOther || !strings.Contains(rec.Header().Get("Location"), "s=saved") {
		t.Fatalf("save: %d %s", rec.Code, rec.Header().Get("Location"))
	}
	d, err := a.read([]byte(nil))
	_ = d
	_ = err
	key, _ := a.key(&http.Request{Header: http.Header{"Cookie": []string{"uc1_journal=" + c}}})
	if key == nil {
		t.Fatal("no key for the session")
	}
	data, err := a.read(key)
	if err != nil {
		t.Fatal(err)
	}
	e := data.Entries["2026-12-09"]
	if e == nil || e.Title != "A good walk" || e.Mood != "great" || e.Body != "Hello journal\nsecond line" {
		t.Fatalf("entry: %+v", e)
	}
	if len(e.Tags) != 2 || e.Tags[0] != "work" || e.Tags[1] != "ideas" || !e.Star || e.Place != "the lake" {
		t.Fatalf("tags/place/star: %+v", e)
	}
	if got := get(t, h, "/entries?q=journal", c).Body.String(); !strings.Contains(got, "A good walk") {
		t.Fatal("search missed the entry")
	}
	if got := get(t, h, "/entries?mood=rough", c).Body.String(); strings.Contains(got, "A good walk") {
		t.Fatal("mood filter did not filter")
	}
	if got := get(t, h, "/entries?tag=ideas&star=1", c).Body.String(); !strings.Contains(got, "A good walk") {
		t.Fatal("tag and star filter missed")
	}
	if got := get(t, h, "/calendar?m=2026-12", c).Body.String(); !strings.Contains(got, "December 2026") {
		t.Fatal("calendar missing")
	}

	// A day with nothing in it is not kept.
	blank := url.Values{"d": {"2026-12-09"}, "was": {"free"}, "title": {""}, "body": {""}, "mood": {""}, "weather": {""}, "tags": {""}, "place": {""}}
	post(t, h, "/day", blank, c)
	data, _ = a.read(key)
	if _, ok := data.Entries["2026-12-09"]; ok {
		t.Fatal("empty entry was kept")
	}
}

func TestLayoutDecidesFieldsAndPreservesHiddenData(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	post(t, h, "/day", url.Values{"d": {"2026-12-08"}, "was": {"tracker"}, "layout": {"tracker"},
		"energy": {"4"}, "sleep": {"7,5"}, "water": {"6"}, "habit_exercise": {"1"}, "scale_focus": {"8"}, "scale_calm": {"99"},
		"body": {"not shown in tracker"}}, c)
	key, _ := a.key(&http.Request{Header: http.Header{"Cookie": []string{"uc1_journal=" + c}}})
	data, _ := a.read(key)
	e := data.Entries["2026-12-08"]
	if e == nil || e.Energy != 4 || e.Sleep != 7.5 || e.Water != 6 || !e.Habits["exercise"] || e.Scales["focus"] != 8 {
		t.Fatalf("tracker fields: %+v", e)
	}
	if _, ok := e.Scales["calm"]; ok {
		t.Fatal("out-of-range scale accepted")
	}
	if e.Body != "" {
		t.Fatal("hidden block was saved")
	}
	// Free writing shows no energy; a save there keeps energy untouched.
	post(t, h, "/day", url.Values{"d": {"2026-12-08"}, "was": {"free"}, "layout": {"free"}, "body": {"now writing"}}, c)
	data, _ = a.read(key)
	e = data.Entries["2026-12-08"]
	if e.Energy != 4 || e.Body != "now writing" {
		t.Fatalf("hidden data changed: %+v", e)
	}
}

func TestPhotosAreEncryptedOnDisk(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	png := pngBytes(t)
	rec := multi(t, h, "/photo", url.Values{"d": {"2026-12-09"}, "was": {"free"}, "caption": {"the lake"}, "body": {"with a photo"}}, map[string][]byte{"file": png}, c)
	if rec.Code != http.StatusSeeOther || !strings.Contains(rec.Header().Get("Location"), "s=photo") {
		t.Fatalf("photo add: %d %s", rec.Code, rec.Header().Get("Location"))
	}
	key, _ := a.key(&http.Request{Header: http.Header{"Cookie": []string{"uc1_journal=" + c}}})
	data, _ := a.read(key)
	photos := data.Entries["2026-12-09"].Photos
	if len(photos) != 1 || photos[0].Type != "image/png" || photos[0].Caption != "the lake" {
		t.Fatalf("photo meta: %+v", photos)
	}
	raw, err := os.ReadFile(a.photoPath(photos[0].ID))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte("PNG")) || bytes.Contains(raw, []byte("IHDR")) {
		t.Fatal("photo stored in the clear")
	}
	view := get(t, h, "/photo?d=2026-12-09&id="+photos[0].ID, c)
	if view.Code != http.StatusOK || view.Header().Get("Content-Type") != "image/png" || !bytes.Equal(view.Body.Bytes(), png) {
		t.Fatalf("photo view: %d %s", view.Code, view.Header().Get("Content-Type"))
	}
	if get(t, h, "/photo?d=2026-12-09&id=../../etc", c).Code != http.StatusNotFound {
		t.Fatal("bad id served")
	}
	if rec := multi(t, h, "/photo", url.Values{"d": {"2026-12-09"}}, map[string][]byte{"file": []byte("not a picture")}, c); !strings.Contains(rec.Header().Get("Location"), "photo-type") {
		t.Fatalf("non-picture accepted: %s", rec.Header().Get("Location"))
	}
	post(t, h, "/photo/delete", url.Values{"d": {"2026-12-09"}, "remove": {photos[0].ID}}, c)
	if _, err := os.Stat(a.photoPath(photos[0].ID)); !os.IsNotExist(err) {
		t.Fatal("removed photo still on disk")
	}
}

func TestSettingsListsAndLayouts(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	key, _ := a.key(&http.Request{Header: http.Header{"Cookie": []string{"uc1_journal=" + c}}})

	post(t, h, "/settings/items", url.Values{"list": {"moods"}, "op": {"add"}, "emoji_new": {"🤩"}, "label_new": {"Wired"}, "score_new": {"5"}}, c)
	data, _ := a.read(key)
	if len(data.Settings.Moods) != 6 {
		t.Fatalf("mood not added: %d", len(data.Settings.Moods))
	}
	wired := data.Settings.Moods[5].ID
	post(t, h, "/settings/items", url.Values{"list": {"moods"}, "op": {"del:" + wired}}, c)
	data, _ = a.read(key)
	if len(data.Settings.Moods) != 5 {
		t.Fatal("mood not deleted")
	}
	// Saving a row keeps its edits even when a move button is pressed.
	first := data.Settings.Moods[0]
	post(t, h, "/settings/items", url.Values{"list": {"moods"}, "op": {"down:" + first.ID},
		"emoji_" + first.ID: {"😁"}, "label_" + first.ID: {"Brilliant"}, "score_" + first.ID: {"5"}}, c)
	data, _ = a.read(key)
	if data.Settings.Moods[1].Label != "Brilliant" {
		t.Fatalf("edit lost on move: %+v", data.Settings.Moods)
	}
	post(t, h, "/settings/items", url.Values{"list": {"habits"}, "op": {"add"}, "name_new": {"Stretch"}}, c)
	post(t, h, "/settings/items", url.Values{"list": {"scales"}, "op": {"add"}, "name_new": {"Energy"}, "min_new": {"5"}, "max_new": {"3"}}, c)
	data, _ = a.read(key)
	if len(data.Settings.Habits) != 4 || len(data.Settings.Scales) != 2 {
		t.Fatalf("habits/scales: %d %d", len(data.Settings.Habits), len(data.Settings.Scales))
	}

	post(t, h, "/settings/layout", url.Values{"op": {"new"}, "preset": {"review"}, "name": {"Sunday"}}, c)
	post(t, h, "/settings/layout", url.Values{"op": {"new"}, "preset": {"nope"}}, c)
	data, _ = a.read(key)
	if len(data.Settings.Layouts) != 9 {
		t.Fatalf("layouts: %d", len(data.Settings.Layouts))
	}
	sunday := data.Settings.Layouts[7]
	if sunday.Name != "Sunday" || !sunday.on(kHighlight) {
		t.Fatalf("new layout: %+v", sunday)
	}
	// Turning every block off is refused, and nothing changes.
	rec := post(t, h, "/settings/layout", url.Values{"id": {sunday.ID}, "op": {"save"}, "name": {"Sunday"}}, c)
	if !strings.Contains(rec.Header().Get("Location"), "layout-blocks") {
		t.Fatalf("empty layout accepted: %s", rec.Header().Get("Location"))
	}
	// Move a block: the body moves up one place.
	rec = post(t, h, "/settings/layout", url.Values{"id": {sunday.ID}, "op": {"up:1"}, "name": {"Sunday"}, "on": {"mood", "highlight", "body"}}, c)
	data, _ = a.read(key)
	moved := data.Settings.Layouts[7]
	if moved.Blocks[0].Kind != kScales || moved.Blocks[1].Kind != kMood {
		t.Fatalf("move: %+v (%s)", moved.Blocks[:3], rec.Header().Get("Location"))
	}
	post(t, h, "/settings/layout", url.Values{"id": {sunday.ID}, "op": {"default"}}, c)
	data, _ = a.read(key)
	if data.Settings.Default != sunday.ID {
		t.Fatal("default not set")
	}
	post(t, h, "/settings/layout", url.Values{"id": {sunday.ID}, "op": {"delete"}}, c)
	data, _ = a.read(key)
	if len(data.Settings.Layouts) != 8 || data.Settings.Default == sunday.ID {
		t.Fatal("delete did not fall back to a remaining default")
	}
	// Journal settings: name, goal, and a weekday layout.
	post(t, h, "/settings/journal", url.Values{"name": {"Félix's log"}, "water": {"10"}, "default": {"guided"}, "wd0": {"review"}}, c)
	data, _ = a.read(key)
	if data.Settings.Name != "Félix's log" || data.Settings.WaterGoal != 10 || data.Settings.Weekdays[0] != "review" {
		t.Fatalf("journal settings: %+v", data.Settings)
	}
	if rec := post(t, h, "/settings/journal", url.Values{"name": {"x"}, "water": {"0"}}, c); !strings.Contains(rec.Header().Get("Location"), "journal-water") {
		t.Fatal("bad water goal accepted")
	}
}

func TestStatsAndStreaks(t *testing.T) {
	d := defaultData()
	today := time.Date(2026, 12, 9, 0, 0, 0, 0, time.Local)
	for i := 0; i < 3; i++ {
		k := dayKey(today.AddDate(0, 0, -i))
		d.Entries[k] = &Entry{Date: k, Mood: "great", Body: "one two three", Tags: []string{"Work"},
			Habits: map[string]bool{"read": true}, Energy: 4, Water: 6}
	}
	d.Entries["2026-12-01"] = &Entry{Date: "2026-12-01", Mood: "rough", Body: "x", Star: true}
	s := ComputeStats(d, today)
	if s.Entries != 4 || s.Streak != 3 || s.Longest != 3 {
		t.Fatalf("streaks: entries=%d streak=%d longest=%d", s.Entries, s.Streak, s.Longest)
	}
	if !s.HasMood || s.MoodAvg != 4 {
		t.Fatalf("mood average: %v", s.MoodAvg)
	}
	if len(s.Tags) != 1 || s.Tags[0].Name != "work" || s.Tags[0].N != 3 {
		t.Fatalf("tags: %+v", s.Tags)
	}
	var read HabitStat
	for _, h := range s.Habits {
		if h.Name == "Read" {
			read = h
		}
	}
	if read.Done != 3 || read.Streak != 3 {
		t.Fatalf("habit: %+v", read)
	}
	if s.Favourites != 1 {
		t.Fatalf("favourites: %d", s.Favourites)
	}
}

func TestLayoutForDay(t *testing.T) {
	s := defaultData().Settings
	sunday := time.Date(2026, 12, 6, 0, 0, 0, 0, time.Local)
	s.Weekdays[sunday.Weekday()] = "review"
	if got := s.layoutFor(sunday, "").ID; got != "review" {
		t.Fatalf("weekday layout: %s", got)
	}
	if got := s.layoutFor(sunday, "tracker").ID; got != "tracker" {
		t.Fatalf("entry choice should win: %s", got)
	}
	monday := sunday.AddDate(0, 0, 1)
	if got := s.layoutFor(monday, "").ID; got != "free" {
		t.Fatalf("default layout: %s", got)
	}
}

func TestParsing(t *testing.T) {
	if got := parseTags(" work, #Ideas,, ideas ,  family  "); strings.Join(got, "|") != "work|Ideas|family" {
		t.Fatalf("tags: %q", got)
	}
	if parseHours("7,5") != 7.5 || parseHours("99") != 24 || parseHours("-2") != 0 || parseHours("x") != 0 {
		t.Fatal("hours")
	}
	if got := clip("héllo wörld", 5); got != "héllo" {
		t.Fatalf("clip: %q", got)
	}
	if _, ok := parseDay("2026-02-30"); ok {
		t.Fatal("impossible date accepted")
	}
}

func TestExportsAndBackupRestore(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	post(t, h, "/day", url.Values{"d": {"2026-12-09"}, "was": {"free"}, "title": {"Exported day"}, "body": {"plain text here"}}, c)
	md := get(t, h, "/export/markdown", c)
	if md.Code != http.StatusOK || !strings.Contains(md.Body.String(), "Exported day") || !strings.Contains(md.Body.String(), "plain text here") {
		t.Fatalf("markdown export: %d", md.Code)
	}
	if !strings.Contains(md.Header().Get("Content-Disposition"), "journal.md") {
		t.Fatal("markdown export not a download")
	}
	zr := get(t, h, "/export/backup", c)
	if zr.Code != http.StatusOK {
		t.Fatalf("backup: %d", zr.Code)
	}
	backup := filepath.Join(t.TempDir(), "backup.zip")
	if err := os.WriteFile(backup, zr.Body.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	names := zipNames(t, backup)
	if !strings.Contains(names, vaultFile) || !strings.Contains(names, "README.txt") {
		t.Fatalf("backup contents: %s", names)
	}
	if strings.Contains(zr.Body.String(), "plain text here") {
		t.Fatal("backup leaks plaintext")
	}

	// A second UC-1 with its own journal restores the backup.
	b := newTestApp(t)
	cb := setUp(t, b, "another passphrase")
	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	_ = mw.WriteField("passphrase", pass)
	_ = mw.WriteField("confirm", "yes")
	fw, _ := mw.CreateFormFile("backup", "backup.zip")
	_, _ = fw.Write(zr.Body.Bytes())
	_ = mw.Close()
	rec := call(t, b.handler(), "POST", "/settings/restore", nil, cb, &form, mw.FormDataContentType())
	if !strings.Contains(rec.Header().Get("Location"), "restored") {
		t.Fatalf("restore: %d %s", rec.Code, rec.Header().Get("Location"))
	}
	if rec := post(t, b.handler(), "/unlock", url.Values{"passphrase": {"another passphrase"}}, ""); sessionOf(rec) != "" {
		t.Fatal("old passphrase still opens the restored journal")
	}
	afterFailure()
	if rec := post(t, b.handler(), "/unlock", url.Values{"passphrase": {pass}}, ""); sessionOf(rec) == "" {
		t.Fatal("restored journal does not open with the backup passphrase")
	}
}

func TestBadRestoreChangesNothing(t *testing.T) {
	a := newTestApp(t)
	c := setUp(t, a, pass)
	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	_ = mw.WriteField("passphrase", pass)
	_ = mw.WriteField("confirm", "yes")
	fw, _ := mw.CreateFormFile("backup", "backup.zip")
	_, _ = fw.Write([]byte("not a zip"))
	_ = mw.Close()
	rec := call(t, a.handler(), "POST", "/settings/restore", nil, c, &form, mw.FormDataContentType())
	if !strings.Contains(rec.Header().Get("Location"), "restore-bad") {
		t.Fatalf("bad backup: %s", rec.Header().Get("Location"))
	}
	if rec := get(t, a.handler(), "/day", c); rec.Code != http.StatusOK {
		t.Fatal("the session should still be open")
	}
}

func zipNames(t *testing.T, path string) string {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	var names []string
	for _, f := range zr.File {
		names = append(names, f.Name)
	}
	return strings.Join(names, " ")
}

func TestChangePassphraseKeepsPhotos(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	png := pngBytes(t)
	multi(t, h, "/photo", url.Values{"d": {"2026-12-09"}}, map[string][]byte{"file": png}, c)

	rec := post(t, h, "/settings/passphrase", url.Values{"current": {"wrong one"}, "new": {"fresh phrase"}, "confirm": {"fresh phrase"}}, c)
	if !strings.Contains(rec.Header().Get("Location"), "pass-wrong") {
		t.Fatal("wrong current passphrase accepted")
	}
	rec = post(t, h, "/settings/passphrase", url.Values{"current": {pass}, "new": {"fresh phrase"}, "confirm": {"fresh phrase"}}, c)
	if !strings.Contains(rec.Header().Get("Location"), "changed") {
		t.Fatalf("change: %s", rec.Header().Get("Location"))
	}
	if rec := post(t, h, "/unlock", url.Values{"passphrase": {pass}}, ""); sessionOf(rec) != "" {
		t.Fatal("old passphrase still works")
	}
	afterFailure()
	rec = post(t, h, "/unlock", url.Values{"passphrase": {"fresh phrase"}}, "")
	c2 := sessionOf(rec)
	if c2 == "" {
		t.Fatal("new passphrase does not open")
	}
	data, _ := a.read(mustKey(t, a, c2))
	if len(data.Entries) != 1 {
		t.Fatalf("entries after change: %d", len(data.Entries))
	}
	id := data.Entries["2026-12-09"].Photos[0].ID
	if view := get(t, h, "/photo?d=2026-12-09&id="+id, c2); view.Code != http.StatusOK || !bytes.Equal(view.Body.Bytes(), png) {
		t.Fatalf("photo after passphrase change: %d", view.Code)
	}
}

func mustKey(t *testing.T, a *app, c string) []byte {
	t.Helper()
	key, ok := a.key(&http.Request{Header: http.Header{"Cookie": []string{"uc1_journal=" + c}}})
	if !ok {
		t.Fatal("no session key")
	}
	return key
}

func TestEraseRemovesEverything(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	multi(t, h, "/photo", url.Values{"d": {"2026-12-09"}}, map[string][]byte{"file": pngBytes(t)}, c)
	if rec := post(t, h, "/settings/erase", url.Values{"confirm": {"erase"}}, c); !strings.Contains(rec.Header().Get("Location"), "erase-confirm") {
		t.Fatal("erase without ERASE accepted")
	}
	post(t, h, "/settings/erase", url.Values{"confirm": {"ERASE"}}, c)
	if a.store.Exists() {
		t.Fatal("vault survived erase")
	}
	if entries, _ := os.ReadDir(filepath.Join(a.dir, photosDir)); len(entries) != 0 {
		t.Fatal("photos survived erase")
	}
}

func TestEveryPageRenders(t *testing.T) {
	a := newTestApp(t)
	h := a.handler()
	c := setUp(t, a, pass)
	post(t, h, "/day", url.Values{"d": {"2026-12-09"}, "was": {"everything"}, "layout": {"everything"}, "title": {"T"}, "mood": {"great"},
		"weather": {"sunny"}, "energy": {"3"}, "sleep": {"8"}, "water": {"5"}, "habit_read": {"1"}, "scale_focus": {"7"},
		"gratitude": {"a", "b", ""}, "highlight": {"h"}, "prompt_different": {"yes"}, "body": {"body"}, "tags": {"x"}, "place": {"p"}, "star": {"1"}}, c)
	paths := []string{"/day?d=2026-12-09", "/day?d=2026-12-10", "/day/delete?d=2026-12-09", "/entries", "/entries?q=zzz",
		"/calendar", "/calendar?m=2027-01", "/stats", "/settings", "/settings?tab=moods", "/settings?tab=weather", "/settings?tab=habits",
		"/settings?tab=scales", "/settings?tab=prompts", "/settings?tab=journal", "/settings?tab=security", "/settings?tab=bogus",
		"/export/zip", "/export/backup"}
	for _, p := range paths {
		rec := get(t, h, p, c)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: %d", p, rec.Code)
			continue
		}
		if p != "/export/zip" && p != "/export/backup" && strings.Contains(rec.Body.String(), "<script") {
			t.Errorf("%s: a page with scripts", p)
		}
	}
	// The day form renders the chosen layout's blocks.
	body := get(t, h, "/day?d=2026-12-09", c).Body.String()
	for _, want := range []string{`name="mood" value="great"`, `name="gratitude"`, `name="prompt_different"`, "Favourite day", "Add picture"} {
		if !strings.Contains(body, want) {
			t.Errorf("day page missing %q", want)
		}
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "journal")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("journal must have no network access")
	}
	if c := m.Containers["web"]; c.Env["JOURNAL_STATE"] != "/data" || c.Env["JOURNAL_LISTEN"] != "0.0.0.0:8080" {
		t.Fatalf("env: %+v", c.Env)
	}
}
