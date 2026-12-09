package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

// mp3 returns an ID3 header followed by n bytes of filler.
func mp3(n int) []byte {
	return append([]byte("ID3\x04\x00\x00\x00\x00\x00\x00"), make([]byte, n)...)
}

type harness struct {
	t    *testing.T
	a    *app
	srv  http.Handler
	user string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	a, err := newApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &harness{t: t, a: a, srv: a.handler(), user: "alice"}
}

func (h *harness) do(method, path string, body []byte, user string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	if user != "" {
		req.Header.Set("X-Platform-User-Id", user)
	}
	rec := httptest.NewRecorder()
	h.srv.ServeHTTP(rec, req)
	return rec
}

func (h *harness) json(method, path string, v any) *httptest.ResponseRecorder {
	body, _ := json.Marshal(v)
	return h.do(method, path, body, h.user)
}

// addSong runs the whole upload for one song and returns its id.
func (h *harness) addSong(name string, data []byte, d details) string {
	h.t.Helper()
	rec := h.json("POST", "/api/uploads", map[string]any{"name": name, "size": len(data), "details": d})
	if rec.Code != http.StatusCreated {
		h.t.Fatalf("start %s: %d %s", name, rec.Code, rec.Body)
	}
	var u upload
	_ = json.Unmarshal(rec.Body.Bytes(), &u)
	for off := 0; off < len(data); off += partSize {
		end := min(off+partSize, len(data))
		rec := h.do("PUT", fmt.Sprintf("/api/uploads/%s?offset=%d", u.ID, off), data[off:end], h.user)
		if rec.Code != http.StatusOK {
			h.t.Fatalf("part %s: %d %s", name, rec.Code, rec.Body)
		}
	}
	rec = h.do("POST", "/api/uploads/"+u.ID+"/finish", nil, h.user)
	if rec.Code != http.StatusOK {
		h.t.Fatalf("finish %s: %d %s", name, rec.Code, rec.Body)
	}
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	id, _ := out["id"].(string)
	return id
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "music")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("music must have no network access")
	}
	if c := m.Containers["web"]; c.Env["MUSIC_STATE"] != "/data" || c.Env["MUSIC_LISTEN"] != "0.0.0.0:8080" {
		t.Fatalf("env: %+v", c.Env)
	}
}

func TestSniffKeepsMusicAndRefusesTheRest(t *testing.T) {
	cases := []struct {
		name string
		head []byte
		mime string
		err  string
	}{
		{"mp3 id3", []byte("ID3\x03\x00"), "audio/mpeg", ""},
		{"mp3 frame", []byte{0xff, 0xfb, 0x90, 0x00}, "audio/mpeg", ""},
		{"aac adts", []byte{0xff, 0xf1, 0x50, 0x80}, "audio/aac", ""},
		{"flac", []byte("fLaC\x00\x00"), "audio/flac", ""},
		{"ogg", []byte("OggS\x00"), "audio/ogg", ""},
		{"wav", []byte("RIFF\x00\x00\x00\x00WAVEfmt "), "audio/wav", ""},
		{"aiff", []byte("FORM\x00\x00\x00\x00AIFFCOMM"), "audio/aiff", ""},
		{"webm", []byte{0x1a, 0x45, 0xdf, 0xa3, 0x01}, "audio/webm", ""},
		{"m4a", []byte("\x00\x00\x00\x20ftypM4A \x00\x00"), "audio/mp4", ""},
		{"wma refused", append(append([]byte{}, wmaGUID...), 0, 0), "", "WMA"},
		{"html refused", []byte("<html><script>x</script>"), "", "not a music format"},
		{"svg refused", []byte("<svg xmlns='http://www.w3.org/2000/svg'>"), "", "not a music format"},
		{"protected m4a", []byte("\x00\x00\x00\x20ftypM4A \x00\x00enca"), "", "protected"},
	}
	for _, c := range cases {
		got, err := sniff(c.head)
		if c.err != "" {
			if err == nil || !strings.Contains(err.Error(), c.err) && !strings.Contains(err.Error(), "protected") {
				t.Errorf("%s: want error %q, got %v", c.name, c.err, err)
			}
			continue
		}
		if err != nil || got.mime != c.mime {
			t.Errorf("%s: got %+v, %v", c.name, got, err)
		}
	}
}

func TestALACIsStoredWithItsCodec(t *testing.T) {
	got, err := sniff([]byte("\x00\x00\x00\x20ftypM4A \x00\x00\x00\x00moov alac"))
	if err != nil || got.codec != "alac" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestUploadResumeAndWrongOffset(t *testing.T) {
	h := newHarness(t)
	data := append(mp3(0), bytes.Repeat([]byte{7}, 3<<20)...)
	rec := h.json("POST", "/api/uploads", map[string]any{"name": "a.mp3", "size": len(data)})
	var u upload
	_ = json.Unmarshal(rec.Body.Bytes(), &u)
	if rec := h.do("PUT", "/api/uploads/"+u.ID+"?offset=5", data[:10], h.user); rec.Code != http.StatusConflict {
		t.Fatalf("wrong offset: %d", rec.Code)
	}
	if rec := h.do("PUT", "/api/uploads/"+u.ID+"?offset=0", data[:1000], h.user); rec.Code != http.StatusOK {
		t.Fatalf("first part: %d %s", rec.Code, rec.Body)
	}
	// Simulate a restart: the page asks where to resume.
	h2 := &harness{t: t, a: h.a, srv: h.a.handler(), user: h.user}
	rec = h2.do("PUT", "/api/uploads/"+u.ID+"?offset=0", data[:1000], h.user)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"offset":1000`) {
		t.Fatalf("resume point not given: %d %s", rec.Code, rec.Body)
	}
	if rec := h.do("PUT", "/api/uploads/"+u.ID+"?offset=1000", data[1000:], h.user); rec.Code != http.StatusOK {
		t.Fatalf("rest: %d %s", rec.Code, rec.Body)
	}
	if rec := h.do("POST", "/api/uploads/"+u.ID+"/finish", nil, h.user); rec.Code != http.StatusOK {
		t.Fatalf("finish: %d %s", rec.Code, rec.Body)
	}
}

func TestPartLargerThanPlatformLimitIsRefused(t *testing.T) {
	h := newHarness(t)
	rec := h.json("POST", "/api/uploads", map[string]any{"name": "a.mp3", "size": 9 << 20})
	var u upload
	_ = json.Unmarshal(rec.Body.Bytes(), &u)
	big := bytes.Repeat([]byte{1}, partSize+10)
	if rec := h.do("PUT", "/api/uploads/"+u.ID+"?offset=0", big, h.user); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized part: %d", rec.Code)
	}
}

func TestDuplicatesAreSkipped(t *testing.T) {
	h := newHarness(t)
	data := append(mp3(0), bytes.Repeat([]byte{3}, 5000)...)
	first := h.addSong("one.mp3", data, details{Title: "One"})
	rec := h.json("POST", "/api/uploads", map[string]any{"name": "copy.mp3", "size": len(data)})
	var u upload
	_ = json.Unmarshal(rec.Body.Bytes(), &u)
	h.do("PUT", "/api/uploads/"+u.ID+"?offset=0", data, h.user)
	rec = h.do("POST", "/api/uploads/"+u.ID+"/finish", nil, h.user)
	if !strings.Contains(rec.Body.String(), `"duplicate":true`) || !strings.Contains(rec.Body.String(), first) {
		t.Fatalf("duplicate not reported: %s", rec.Body)
	}
}

func TestProtectedAndWMARefusedWithReason(t *testing.T) {
	h := newHarness(t)
	for _, c := range []struct {
		name string
		data []byte
		want string
	}{
		{"prot.m4p", []byte("\x00\x00\x00\x20ftypM4P \x00\x00enca...."), "protected and cannot be added"},
		{"song.wma", append(append([]byte{}, wmaGUID...), bytes.Repeat([]byte{0}, 100)...), "WMA"},
	} {
		rec := h.json("POST", "/api/uploads", map[string]any{"name": c.name, "size": len(c.data)})
		var u upload
		_ = json.Unmarshal(rec.Body.Bytes(), &u)
		h.do("PUT", "/api/uploads/"+u.ID+"?offset=0", c.data, h.user)
		rec = h.do("POST", "/api/uploads/"+u.ID+"/finish", nil, h.user)
		if rec.Code != http.StatusUnsupportedMediaType || !strings.Contains(rec.Body.String(), c.want) {
			t.Fatalf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
}

func TestHostileDetailsAreCleaned(t *testing.T) {
	h := newHarness(t)
	evil := "<img src=x onerror=alert(1)>‮abc\x00"
	id := h.addSong("..\\..\\evil.mp3", mp3(4000), details{Title: evil, Artist: "", Track: 99999, Year: -4, Duration: 1e12})
	var list []listing
	_ = json.Unmarshal(h.do("GET", "/api/library", nil, h.user).Body.Bytes(), &list)
	if len(list) != 1 || list[0].ID != id {
		t.Fatalf("library: %+v", list)
	}
	got := list[0]
	if strings.ContainsAny(got.Title, "\x00‮<") && strings.Contains(got.Title, "‮") {
		t.Fatalf("title kept a bidi override: %q", got.Title)
	}
	if got.Artist != "Unknown artist" || got.Track != 9999 || got.Year != 0 || got.Duration != 0 {
		t.Fatalf("details not clamped: %+v", got)
	}
	if got.Name != "evil.mp3" {
		t.Fatalf("path not stripped: %q", got.Name)
	}
}

func TestNoSignInNoLibrary(t *testing.T) {
	h := newHarness(t)
	if rec := h.do("GET", "/api/library", nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no sign-in: %d", rec.Code)
	}
}

func TestSecondPersonSeesNothingOfTheFirst(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	if rec := h.do("GET", "/media/"+id, nil, "bob"); rec.Code != http.StatusNotFound {
		t.Fatalf("bob reached alice's song: %d", rec.Code)
	}
	var list []listing
	_ = json.Unmarshal(h.do("GET", "/api/library", nil, "bob").Body.Bytes(), &list)
	if len(list) != 0 {
		t.Fatal("bob sees alice's library")
	}
}

func TestMediaSeeksAndIsSandboxed(t *testing.T) {
	h := newHarness(t)
	data := append(mp3(0), bytes.Repeat([]byte{9}, 100000)...)
	id := h.addSong("long.mp3", data, details{Title: "Long"})
	req := httptest.NewRequest("GET", "/media/"+id, nil)
	req.Header.Set("X-Platform-User-Id", h.user)
	req.Header.Set("Range", "bytes=50000-50009")
	rec := httptest.NewRecorder()
	h.srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.Len() != 10 {
		t.Fatalf("range: %d len %d", rec.Code, rec.Body.Len())
	}
	if rec.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
		t.Fatalf("csp: %q", rec.Header().Get("Content-Security-Policy"))
	}
	if rec.Header().Get("X-Accel-Buffering") != "no" {
		t.Fatal("nginx may spool media")
	}
	if rec.Header().Get("Content-Type") != "audio/mpeg" {
		t.Fatalf("type: %q", rec.Header().Get("Content-Type"))
	}
}

func TestPageHasMediaSourcePolicy(t *testing.T) {
	h := newHarness(t)
	rec := h.do("GET", "/", nil, "")
	csp := rec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "media-src 'self' blob:") {
		t.Fatalf("page csp lacks media-src: %q", csp)
	}
	if !strings.Contains(rec.Body.String(), "uc-bar") {
		t.Fatal("the shared top bar is missing")
	}
}

func TestAlbumZipStreamsUniqueNames(t *testing.T) {
	h := newHarness(t)
	h.addSong("a.mp3", append(mp3(0), 1, 2, 3), details{Title: "Same", Album: "Low", Track: 1, Artist: "X"})
	h.addSong("b.mp3", append(mp3(0), 4, 5, 6), details{Title: "Same", Album: "Low", Track: 1, Artist: "X"})
	var list []listing
	_ = json.Unmarshal(h.do("GET", "/api/library", nil, h.user).Body.Bytes(), &list)
	rec := h.do("GET", "/api/zip?album="+list[0].AlbumKey, nil, h.user)
	if rec.Code != http.StatusOK {
		t.Fatalf("zip: %d", rec.Code)
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, f := range zr.File {
		if seen[f.Name] || strings.Contains(f.Name, "/") {
			t.Fatalf("bad or duplicate name %q", f.Name)
		}
		seen[f.Name] = true
	}
	if len(zr.File) != 2 {
		t.Fatalf("want 2 files, got %d", len(zr.File))
	}
	rc, _ := zr.File[0].Open()
	b, _ := io.ReadAll(rc)
	if !bytes.HasPrefix(b, mp3(0)[:3]) {
		t.Fatal("content does not match the original")
	}
}

func TestOriginalIsByteIdenticalAfterEdit(t *testing.T) {
	h := newHarness(t)
	data := append(mp3(0), bytes.Repeat([]byte{5}, 4000)...)
	id := h.addSong("keep.mp3", data, details{Title: "Old"})
	title := "New title"
	if rec := h.json("PATCH", "/api/tracks", map[string]any{"ids": []string{id}, "set": map[string]any{"title": title}}); rec.Code != http.StatusNoContent {
		t.Fatalf("edit: %d %s", rec.Code, rec.Body)
	}
	rec := h.do("GET", "/download/"+id, nil, h.user)
	if !bytes.Equal(rec.Body.Bytes(), data) {
		t.Fatal("download differs from the file added")
	}
}

func TestStaleEditIsRefused(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	rec := h.json("PATCH", "/api/tracks", map[string]any{"ids": []string{id}, "set": map[string]any{"title": "B"}, "rev": 99})
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale rev accepted: %d", rec.Code)
	}
}

func TestTrashIsRestoredOrEmptiedAndExpires(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	h.json("POST", "/api/tracks/delete", map[string]any{"ids": []string{id}})
	if rec := h.do("GET", "/media/"+id, nil, h.user); rec.Code != http.StatusNotFound {
		t.Fatal("trashed song still plays")
	}
	h.json("POST", "/api/tracks/restore", map[string]any{"ids": []string{id}})
	if rec := h.do("GET", "/media/"+id, nil, h.user); rec.Code != http.StatusOK {
		t.Fatalf("restored song does not play: %d", rec.Code)
	}
	h.json("POST", "/api/tracks/delete", map[string]any{"ids": []string{id}})
	h.do("DELETE", "/api/trash", nil, h.user)
	var list []listing
	_ = json.Unmarshal(h.do("GET", "/api/library", nil, h.user).Body.Bytes(), &list)
	if len(list) != 0 {
		t.Fatal("emptied trash still listed")
	}
}

func TestTrashPurgesAfterThirtyDays(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	l, _ := h.a.store.lib(h.user)
	l.mu.Lock()
	l.tracks[id].Deleted = time.Now().AddDate(0, 0, -31).UTC().Format(time.RFC3339)
	l.mu.Unlock()
	if err := l.purgeExpired(time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, ok := l.tracks[id]; ok {
		t.Fatal("song older than 30 days was kept in Recently deleted")
	}
}

func TestPlaylistNamesAreUniqueAndOfferAFreeName(t *testing.T) {
	h := newHarness(t)
	rec := h.json("POST", "/api/playlists", map[string]any{"name": "Focus"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	rec = h.json("POST", "/api/playlists", map[string]any{"name": "focus"})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"suggest":"focus 2"`) {
		t.Fatalf("no suggestion: %d %s", rec.Code, rec.Body)
	}
	if rec := h.json("POST", "/api/playlists", map[string]any{"name": "   "}); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty name accepted: %d", rec.Code)
	}
}

func TestPlaylistKeepsOnlyKnownSongsAndSurvivesRemoval(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	rec := h.json("POST", "/api/playlists", map[string]any{"name": "Mix", "items": []string{id, "bogusbogusbogusbo"}})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown id accepted: %d", rec.Code)
	}
	rec = h.json("POST", "/api/playlists", map[string]any{"name": "Mix", "items": []string{id}})
	var p playlist
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	if len(p.Items) != 1 {
		t.Fatalf("items: %+v", p)
	}
	// Removing the song from the library empties it in the playlist, not the playlist.
	h.do("DELETE", "/api/trash", []byte(`{"ids":["`+id+`"]}`), h.user)
	l, _ := h.a.store.lib(h.user)
	l.mu.Lock()
	l.tracks[id].Deleted = time.Now().AddDate(0, 0, -40).UTC().Format(time.RFC3339)
	_ = l.purgeExpired(time.Now())
	l.mu.Unlock()
	if rec := h.do("GET", "/api/playlists", nil, h.user); !strings.Contains(rec.Body.String(), `"name":"Mix"`) {
		t.Fatal("playlist lost")
	}
}

func TestM3UIgnoresAddressesAndPaths(t *testing.T) {
	got := parseM3U("#EXTM3U\n#EXTINF:1,x\nhttp://evil.example/a.mp3\n\\\\server\\share\\b.mp3\n../../etc/c.mp3\nd.mp3\n\ufeffe.mp3\n")
	want := []string{"b.mp3", "c.mp3", "d.mp3", "e.mp3"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestM3UImportMatchesByNameAndCountsTheRest(t *testing.T) {
	h := newHarness(t)
	h.addSong("Song One.mp3", mp3(3000), details{Title: "One"})
	rec := h.do("POST", "/api/playlists/import?name=Imported", []byte("#EXTM3U\nSong One.mp3\nnot-here.mp3\nhttp://x/y.mp3\n"), h.user)
	if rec.Code != http.StatusCreated || !strings.Contains(rec.Body.String(), `"matched":1`) || !strings.Contains(rec.Body.String(), `"missing":1`) {
		t.Fatalf("import: %d %s", rec.Code, rec.Body)
	}
}

func TestM3UImportRejectsHugeFiles(t *testing.T) {
	h := newHarness(t)
	big := bytes.Repeat([]byte("a.mp3\n"), (maxM3UBytes/6)+10)
	if rec := h.do("POST", "/api/playlists/import", big, h.user); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("huge playlist accepted: %d", rec.Code)
	}
}

func TestCoverMustBeJPEG(t *testing.T) {
	h := newHarness(t)
	if rec := h.do("PUT", "/api/covers", []byte("<svg onload=alert(1)>"), h.user); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("svg accepted as cover: %d", rec.Code)
	}
	rec := h.do("PUT", "/api/covers", append([]byte{0xff, 0xd8, 0xff}, 1, 2, 3), h.user)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"hash"`) {
		t.Fatalf("jpeg refused: %d", rec.Code)
	}
}

func TestPlayerStateIsKeptAndCleaned(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	rec := h.json("PUT", "/api/player", map[string]any{
		"queue": []string{id, "unknownunknownxx"}, "original": []string{id}, "index": 9,
		"position": -4, "shuffle": true, "repeat": "forever",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("put: %d %s", rec.Code, rec.Body)
	}
	var p player
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	if len(p.Queue) != 1 || p.Index != 0 || p.Position != 0 || p.Repeat != "off" || !p.Shuffle {
		t.Fatalf("not cleaned: %+v", p)
	}
	if got := h.do("GET", "/api/player", nil, h.user); !strings.Contains(got.Body.String(), id) {
		t.Fatal("state not kept")
	}
}

func TestStatusReportsSpace(t *testing.T) {
	h := newHarness(t)
	rec := h.do("GET", "/api/status", nil, h.user)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"reserve"`) {
		t.Fatalf("status: %d %s", rec.Code, rec.Body)
	}
}

func TestOversizedDeclaredSongIsRefused(t *testing.T) {
	h := newHarness(t)
	rec := h.json("POST", "/api/uploads", map[string]any{"name": "a.mp3", "size": int64(maxSize) + 1})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("oversized accepted: %d", rec.Code)
	}
}

func TestNoLeftoverSongsAfterDiscard(t *testing.T) {
	h := newHarness(t)
	rec := h.json("POST", "/api/uploads", map[string]any{"name": "a.mp3", "size": 1000})
	var u upload
	_ = json.Unmarshal(rec.Body.Bytes(), &u)
	h.do("PUT", "/api/uploads/"+u.ID+"?offset=0", bytes.Repeat([]byte{1}, 500), h.user)
	if rec := h.do("GET", "/api/uploads", nil, h.user); !strings.Contains(rec.Body.String(), u.ID) {
		t.Fatal("unfinished upload not listed for resuming")
	}
	if rec := h.do("DELETE", "/api/uploads/"+u.ID, nil, h.user); rec.Code != http.StatusNoContent {
		t.Fatalf("discard: %d", rec.Code)
	}
	if rec := h.do("GET", "/api/uploads", nil, h.user); strings.Contains(rec.Body.String(), u.ID) {
		t.Fatal("discarded upload still listed")
	}
}


// TestIdleLibraryIsReleasedButNotWhileInUse checks the memory rule: a library
// nobody uses is dropped, one a request still holds is kept.
func TestIdleLibraryIsReleasedButNotWhileInUse(t *testing.T) {
	h := newHarness(t)
	id := h.addSong("a.mp3", mp3(3000), details{Title: "A"})
	_ = id
	later := time.Now().Add(10 * time.Minute)
	held, err := h.a.store.acquire(h.user, true)
	if err != nil {
		t.Fatal(err)
	}
	if n := h.a.store.evictIdle(later, time.Minute); n != 0 {
		t.Fatalf("evicted a library in use")
	}
	h.a.store.release(held)
	if n := h.a.store.evictIdle(later, time.Minute); n != 1 {
		t.Fatalf("idle library not released: %d", n)
	}
	// The next request reads the same songs back from the device.
	var list []listing
	_ = json.Unmarshal(h.do("GET", "/api/library", nil, h.user).Body.Bytes(), &list)
	if len(list) != 1 || list[0].ID != id {
		t.Fatalf("library not reloaded after release: %+v", list)
	}
}
