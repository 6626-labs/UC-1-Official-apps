package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func newTestApp(t *testing.T) (http.Handler, *store) {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return (&app{store: st}).handler(), st
}

func do(t *testing.T, h http.Handler, method, target, user string, body []byte, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, bytes.NewReader(body))
	if user != "" {
		req.Header.Set("X-Platform-User-Id", user)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func sampleJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 32, 24))
	for x := 0; x < 32; x++ {
		img.Set(x, 3, color.RGBA{uint8(x * 8), 90, 200, 255})
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// startUpload opens an upload and returns its id.
func startUpload(t *testing.T, h http.Handler, user, name string, size int, taken string) string {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"name": name, "size": size, "taken": taken, "camera": "Canon EOS R7"})
	rec := do(t, h, "POST", "/api/uploads", user, body, map[string]string{"Content-Type": "application/json"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("start %s: %d %s", name, rec.Code, rec.Body)
	}
	var u upload
	json.Unmarshal(rec.Body.Bytes(), &u)
	return u.ID
}

func TestResumableUploadKeepsOriginalByteForByte(t *testing.T) {
	h, _ := newTestApp(t)
	data := sampleJPEG(t)
	id := startUpload(t, h, "alice", "../../holiday.jpg", len(data), "2026-12-08T14:22")

	half := len(data) / 2
	if rec := do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data[:half], nil); rec.Code != 200 {
		t.Fatalf("part 1: %d", rec.Code)
	}
	// A part sent at the wrong place is refused with the right place.
	rec := do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data[:10], nil)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"offset":`) {
		t.Fatalf("wrong offset: %d %s", rec.Code, rec.Body)
	}
	if rec := do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil); rec.Code != http.StatusConflict {
		t.Fatalf("finish early: %d", rec.Code)
	}
	if rec := do(t, h, "PUT", "/api/uploads/"+id+"?offset="+strconv.Itoa(half), "alice", data[half:], nil); rec.Code != 200 {
		t.Fatalf("part 2: %d", rec.Code)
	}
	rec = do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil)
	if rec.Code != 200 {
		t.Fatalf("finish: %d %s", rec.Code, rec.Body)
	}
	var fin struct{ ID string }
	json.Unmarshal(rec.Body.Bytes(), &fin)

	got := do(t, h, "GET", "/download/"+fin.ID, "alice", nil, nil)
	if !bytes.Equal(got.Body.Bytes(), data) {
		t.Fatal("downloaded file differs from the uploaded one")
	}
	if cd := got.Header().Get("Content-Disposition"); strings.Contains(cd, "..") || !strings.Contains(cd, "holiday.jpg") {
		t.Fatalf("name: %q", cd)
	}
}

func TestRefusesWhatIsNotPhotoOrVideo(t *testing.T) {
	h, st := newTestApp(t)
	text := []byte("<html><script>alert(1)</script></html>")
	id := startUpload(t, h, "alice", "page.jpg", len(text), "")
	do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", text, nil)
	rec := do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("html accepted: %d", rec.Code)
	}
	l, _ := st.lib("alice")
	if len(l.items) != 0 {
		t.Fatal("refused file was kept")
	}
	if _, err := os.Stat(l.uploadPath(id, ".part")); err == nil {
		t.Fatal("refused part was left behind")
	}
}

func TestDuplicatesAreSkipped(t *testing.T) {
	h, _ := newTestApp(t)
	data := sampleJPEG(t)
	for i, want := range []bool{false, true} {
		id := startUpload(t, h, "alice", "a.jpg", len(data), "")
		do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
		rec := do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil)
		var r map[string]any
		json.Unmarshal(rec.Body.Bytes(), &r)
		if (r["duplicate"] == true) != want {
			t.Fatalf("upload %d: %v", i, r)
		}
	}
}

func TestPeopleSeeOnlyTheirOwnPhotos(t *testing.T) {
	h, _ := newTestApp(t)
	data := sampleJPEG(t)
	id := startUpload(t, h, "alice", "mine.jpg", len(data), "")
	do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
	var fin struct{ ID string }
	json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)

	for _, u := range []string{"/media/" + fin.ID, "/thumb/" + fin.ID, "/download/" + fin.ID, "/view?id=" + fin.ID} {
		if rec := do(t, h, "GET", u, "bob", nil, nil); rec.Code != http.StatusNotFound {
			t.Fatalf("bob reached %s: %d", u, rec.Code)
		}
	}
	if rec := do(t, h, "GET", "/", "bob", nil, nil); strings.Contains(rec.Body.String(), "mine.jpg") {
		t.Fatal("bob sees alice's photo name")
	}
	if rec := do(t, h, "GET", "/", "", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no user: %d", rec.Code)
	}
}

func TestNamesAndCaptionsCannotInjectMarkup(t *testing.T) {
	h, st := newTestApp(t)
	data := sampleJPEG(t)
	id := startUpload(t, h, "alice", "x‮exe.jpg", len(data), "")
	do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
	var fin struct{ ID string }
	json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)

	form := strings.NewReader("id=" + fin.ID + "&caption=%3Cscript%3Ealert(1)%3C%2Fscript%3E&tags=trip%2C%20trip%2C%20bc")
	req := httptest.NewRequest("POST", "/details", form)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("X-Platform-User-Id", "alice")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("save details: %d", rec.Code)
	}
	view := do(t, h, "GET", "/view?id="+fin.ID, "alice", nil, nil).Body.String()
	if strings.Contains(view, "<script>alert") || strings.Contains(view, "‮") {
		t.Fatal("markup or bidi control reached the page")
	}
	l, _ := st.lib("alice")
	if it := l.items[fin.ID]; it.Name != "xexe.jpg" || len(it.Tags) != 2 {
		t.Fatalf("name %q tags %v", it.Name, it.Tags)
	}
	if got := cleanFileName("../../etc/passwd"); got != "passwd" {
		t.Fatalf("path name: %q", got)
	}
}

func TestRecentlyDeletedRestoresAndExpires(t *testing.T) {
	h, st := newTestApp(t)
	data := sampleJPEG(t)
	id := startUpload(t, h, "alice", "a.jpg", len(data), "")
	do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
	var fin struct{ ID string }
	json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)

	do(t, h, "POST", "/delete", "alice", []byte("ids="+fin.ID), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
	if strings.Contains(do(t, h, "GET", "/", "alice", nil, nil).Body.String(), `view?id=`+fin.ID) {
		t.Fatal("deleted photo still on the timeline")
	}
	do(t, h, "POST", "/restore", "alice", []byte("ids="+fin.ID), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
	if !strings.Contains(do(t, h, "GET", "/", "alice", nil, nil).Body.String(), `view?id=`+fin.ID) {
		t.Fatal("restored photo missing")
	}

	// "Delete now" removes the original at once.
	do(t, h, "POST", "/delete", "alice", []byte("ids="+fin.ID), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
	if rec := do(t, h, "POST", "/purge", "alice", []byte("ids="+fin.ID), map[string]string{"Content-Type": "application/x-www-form-urlencoded"}); rec.Code != http.StatusSeeOther {
		t.Fatalf("purge: %d", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(st.root, "users")); err != nil {
		t.Fatal(err)
	}
	if l3, _ := st.lib("alice"); len(l3.items) != 0 {
		t.Fatal("purged item still in library")
	}
	id2 := startUpload(t, h, "alice", "b.jpg", len(data), "")
	do(t, h, "PUT", "/api/uploads/"+id2+"?offset=0", "alice", data, nil)
	var fin2 struct{ ID string }
	json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id2+"/finish", "alice", nil, nil).Body.Bytes(), &fin2)
	fin = fin2

	// Thirty-one days in the bin: the next open removes it for good.
	do(t, h, "POST", "/delete", "alice", []byte("ids="+fin.ID), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
	l, _ := st.lib("alice")
	old := time.Now().Add(-31 * 24 * time.Hour).UTC().Format(time.RFC3339)
	l.items[fin.ID].Deleted = old
	l.save(l.items[fin.ID])
	// A fresh store on the same folder is what a restart looks like.
	restarted, err := openStore(st.root)
	if err != nil {
		t.Fatal(err)
	}
	l2, err := restarted.lib("alice")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := l2.items[fin.ID]; ok {
		t.Fatal("expired item kept")
	}
	if _, err := os.Stat(filepath.Join(l2.dir, "media", fin.ID)); err == nil {
		t.Fatal("expired original left on disk")
	}
}

// --- metadata removal -----------------------------------------------------

func withExif(t *testing.T, jpg []byte) []byte {
	t.Helper()
	payload := append([]byte("Exif\x00\x00"), []byte("II*\x00GPSfakeLocation")...)
	seg := append([]byte{0xff, 0xe1}, be16(len(payload)+2)...)
	seg = append(seg, payload...)
	out := append([]byte{}, jpg[:2]...)
	out = append(out, seg...)
	return append(out, jpg[2:]...)
}

func be16(n int) []byte { return []byte{byte(n >> 8), byte(n)} }

func TestStripJPEGRemovesExifAndKeepsPicture(t *testing.T) {
	src := withExif(t, sampleJPEG(t))
	var out bytes.Buffer
	if err := stripJPEG(&out, bytes.NewReader(src)); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(out.Bytes(), []byte("fakeLocation")) {
		t.Fatal("location survived")
	}
	if _, err := jpeg.Decode(bytes.NewReader(out.Bytes())); err != nil {
		t.Fatalf("stripped JPEG does not decode: %v", err)
	}
}

func TestStripPNGRemovesTextChunks(t *testing.T) {
	var b bytes.Buffer
	png.Encode(&b, image.NewGray(image.Rect(0, 0, 4, 4)))
	raw := b.Bytes()
	text := []byte("Comment\x00GPS 51.0,-114.0")
	chunk := append(be32(len(text)), []byte("tEXt")...)
	chunk = append(chunk, text...)
	chunk = append(chunk, be32(int(crc32.ChecksumIEEE(append([]byte("tEXt"), text...))))...)
	// insert after the 33-byte IHDR chunk
	src := append(append(append([]byte{}, raw[:33]...), chunk...), raw[33:]...)
	var out bytes.Buffer
	if err := stripPNG(&out, bytes.NewReader(src)); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(out.Bytes(), []byte("GPS")) {
		t.Fatal("PNG text survived")
	}
	if _, err := png.Decode(bytes.NewReader(out.Bytes())); err != nil {
		t.Fatalf("stripped PNG does not decode: %v", err)
	}
}

func be32(n int) []byte {
	b := make([]byte, 4)
	binary.BigEndian.PutUint32(b, uint32(n))
	return b
}

func TestExportZipHasUniqueNamesAndStrippedCopies(t *testing.T) {
	h, _ := newTestApp(t)
	data := withExif(t, sampleJPEG(t))
	var ids []string
	for i := 0; i < 1; i++ {
		id := startUpload(t, h, "alice", "same.jpg", len(data), "")
		do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
		var fin struct{ ID string }
		json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)
		ids = append(ids, fin.ID)
	}
	// both files are the same bytes, so the second is a duplicate; add a
	// different one to get two entries.
	other := sampleJPEG(t)
	other[len(other)-3] ^= 0x01
	id := startUpload(t, h, "alice", "same.jpg", len(other), "")
	do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", other, nil)
	var fin struct{ ID string }
	json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)
	ids = append(ids, fin.ID)

	form := "strip=on&ids=" + ids[0] + "&ids=" + ids[len(ids)-1]
	rec := do(t, h, "POST", "/export", "alice", []byte(form), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
	if rec.Code != 200 {
		t.Fatalf("export: %d", rec.Code)
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, f := range zr.File {
		if names[f.Name] {
			t.Fatalf("duplicate entry %s", f.Name)
		}
		names[f.Name] = true
		r, _ := f.Open()
		body, _ := io.ReadAll(r)
		if bytes.Contains(body, []byte("fakeLocation")) {
			t.Fatalf("%s kept its location", f.Name)
		}
	}
	if len(zr.File) != 2 {
		t.Fatalf("entries: %d", len(zr.File))
	}
}

func TestPagesAreLockedDownAndMediaCannotRunScripts(t *testing.T) {
	h, _ := newTestApp(t)
	data := sampleJPEG(t)
	id := startUpload(t, h, "alice", "a.jpg", len(data), "")
	do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
	var fin struct{ ID string }
	json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)

	page := do(t, h, "GET", "/", "alice", nil, nil)
	csp := page.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "media-src 'self'") || strings.Contains(csp, "unsafe-inline'; script") {
		t.Fatalf("page CSP: %q", csp)
	}
	m := do(t, h, "GET", "/media/"+fin.ID, "alice", nil, nil)
	if m.Header().Get("Content-Type") != "image/jpeg" || m.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("media headers: %v", m.Header())
	}
	if !strings.Contains(m.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatal("media not sandboxed")
	}
	if m.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("media may be cached")
	}
}

func TestSniffLabelsOnlyWhatItIs(t *testing.T) {
	cases := map[string]string{
		"ftypheic": "other", "ftypavif": "other", "ftypM4A ": "other",
		"ftypqt  ": "video", "ftypisom": "video",
	}
	for brand, want := range cases {
		head := append([]byte{0, 0, 0, 0x18}, []byte(brand)...)
		head = append(head, make([]byte, 16)...)
		got, ok := sniff(head)
		if !ok || got.kind != want {
			t.Fatalf("%q: %+v %v, want %s", brand, got, ok, want)
		}
		if want == "other" && got.mime != "" {
			t.Fatalf("%q: store-only type given mime %q", brand, got.mime)
		}
	}
	if got, ok := sniff([]byte("<svg xmlns=")); ok {
		t.Fatalf("SVG accepted: %+v", got)
	}
}
