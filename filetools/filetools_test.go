package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"image/gif"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

func keys(r report) string {
	var s []string
	for _, f := range r.Findings {
		s = append(s, f.Key+"="+f.Value)
	}
	return strings.Join(s, "; ")
}

func TestJPEG(t *testing.T) {
	in := jpegWithMetadata()
	var r report
	if _, err := jpegInspect(in, &r); err != nil {
		t.Fatal(err)
	}
	got := keys(r)
	for _, want := range []string{"Camera maker=SpyCam Inc", "GPS position=40.71278, -74.00583", "XMP xmp:CreatorTool=SecretEditor", "Comment=shot from the balcony", "Data after the picture"} {
		if !strings.Contains(got, want) {
			t.Errorf("inspect misses %q in %s", want, got)
		}
	}
	out, err := jpegScrub(in)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"SpyCam", "SecretEditor", "balcony", "MOTIONPHOTO"} {
		if bytes.Contains(out, []byte(leak)) {
			t.Errorf("%s survived", leak)
		}
	}
	var after report
	o, err := jpegInspect(out, &after)
	if err != nil || o != 6 {
		t.Fatalf("orientation after scrub = %d, %v (%s)", o, err, keys(after))
	}
	for _, f := range after.Findings {
		if f.Risk {
			t.Errorf("risky finding left: %+v", f)
		}
	}
	if _, err := jpeg.Decode(bytes.NewReader(out)); err != nil {
		t.Fatalf("scrubbed JPEG does not decode: %v", err)
	}
	// The picture is not re-encoded: the entropy-coded data is identical.
	_, scanIn, _, _ := splitJPEG(in)
	_, scanOut, _, _ := splitJPEG(out)
	if !bytes.Equal(scanIn, scanOut) {
		t.Error("image data changed")
	}
}

func TestPNGAndGIF(t *testing.T) {
	in := pngWithMetadata()
	var r report
	if err := pngInspect(in, &r); err != nil || !strings.Contains(keys(r), "Jane Secret") || !strings.Contains(keys(r), "SpyCam") {
		t.Fatalf("png inspect %v %s", err, keys(r))
	}
	out, err := pngScrub(in)
	if err != nil || bytes.Contains(out, []byte("Jane")) || bytes.Contains(out, []byte("SpyCam")) {
		t.Fatalf("png scrub %v", err)
	}
	if _, err := png.Decode(bytes.NewReader(out)); err != nil {
		t.Fatal(err)
	}
	g := gifWithComment()
	r = report{}
	if err := gifInspect(g, &r); err != nil || !strings.Contains(keys(r), "Jane Secret") {
		t.Fatalf("gif inspect %v %s", err, keys(r))
	}
	out, err = gifScrub(g)
	if err != nil || bytes.Contains(out, []byte("Jane")) {
		t.Fatalf("gif scrub %v", err)
	}
	anim, err := gif.DecodeAll(bytes.NewReader(out))
	if err != nil || len(anim.Image) != 2 {
		t.Fatalf("gif frames after scrub: %v", err)
	}
}

func TestWebP(t *testing.T) {
	chunk := func(id string, data []byte) []byte {
		out := append([]byte(id), 0, 0, 0, 0)
		out[4] = byte(len(data))
		out = append(out, data...)
		if len(data)%2 == 1 {
			out = append(out, 0)
		}
		return out
	}
	body := append([]byte("WEBP"), chunk("VP8X", []byte{0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0})...)
	body = append(body, chunk("VP8L", []byte("pixels"))...)
	body = append(body, chunk("EXIF", exifBlock(1)[6:])...)
	body = append(body, chunk("XMP ", []byte("<x:xmpmeta>SecretEditor</x:xmpmeta>"))...)
	in := append([]byte("RIFF\x00\x00\x00\x00"), body...)
	in[4] = byte(len(body))
	in[5] = byte(len(body) >> 8)
	out, err := webpScrub(in)
	if err != nil || bytes.Contains(out, []byte("SpyCam")) || bytes.Contains(out, []byte("SecretEditor")) {
		t.Fatalf("webp %v", err)
	}
	chunks, err := splitWebP(out)
	if err != nil || len(chunks) != 2 || chunks[0].data[0] != 0 {
		t.Fatalf("webp structure %v %v", chunks, err)
	}
}

func TestOffice(t *testing.T) {
	in := docxWithMetadata()
	var r report
	if err := officeInspect(in, &r); err != nil {
		t.Fatal(err)
	}
	got := keys(r)
	for _, want := range []string{"Author=Jane Secret", "Company=Acme Leaks Ltd", "Tracked changes", "Comments=1", "Editing session IDs"} {
		if !strings.Contains(got, want) {
			t.Errorf("inspect misses %q in %s", want, got)
		}
	}
	out, err := officeScrub(in)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(out), int64(len(out)))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range zr.File {
		data, _ := readPart(f)
		for _, leak := range []string{"Jane Secret", "Acme", "00AB12CD", `w:initials="JS"`} {
			if bytes.Contains(data, []byte(leak)) {
				t.Errorf("%s still in %s", leak, f.Name)
			}
		}
		if f.Name == "word/fontTable.xml" && !bytes.Contains(data, []byte(`w:name="Calibri"`)) {
			t.Error("font names were damaged")
		}
		if f.Modified.Year() != 1980 {
			t.Errorf("%s keeps its timestamp %v", f.Name, f.Modified)
		}
	}
}

func TestMP4(t *testing.T) {
	in := mp4WithMetadata()
	var r report
	if err := mp4Inspect(in, &r); err != nil || !strings.Contains(keys(r), "+40.7128-074.0060") || !strings.Contains(keys(r), "Recorded=2") {
		t.Fatalf("inspect %v %s", err, keys(r))
	}
	out, err := mp4Scrub(in)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != len(in) {
		t.Fatal("scrub must not move bytes")
	}
	if bytes.Contains(out, []byte("+40.7128")) || bytes.Contains(out, []byte("iPhone")) || !bytes.Contains(out, []byte("VIDEO-SAMPLES")) {
		t.Fatal("location or model survived, or samples were damaged")
	}
	var after report
	_ = mp4Inspect(out, &after)
	for _, f := range after.Findings {
		if f.Risk {
			t.Errorf("left: %+v", f)
		}
	}
}

func TestHEICRefused(t *testing.T) {
	if _, err := detect([]byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic")); err != errHEIF {
		t.Fatalf("heic: %v", err)
	}
}

func TestPDFScrub(t *testing.T) {
	in := pdfWithText("Hello")
	var r report
	if err := pdfInspect(in, &r); err != nil {
		t.Fatal(err)
	}
	got := keys(r)
	for _, want := range []string{"Author=Jane Secret", "Created with=SecretWriter 9", "XMP", "Document ID"} {
		if !strings.Contains(got, want) {
			t.Errorf("inspect misses %q in %s", want, got)
		}
	}
	out, err := pdfScrub(in)
	if err != nil {
		t.Fatal(err)
	}
	var after report
	if err := pdfInspect(out, &after); err != nil {
		t.Fatal(err)
	}
	for _, f := range after.Findings {
		if f.Risk {
			t.Errorf("left after scrub: %+v", f)
		}
	}
	for _, leak := range []string{"Jane Secret", "SecretWriter", "LeakyPDF", "pdfcpu", "0011223344556677"} {
		if bytes.Contains(out, []byte(leak)) {
			t.Errorf("%q in output", leak)
		}
	}
	if path, err := exec.LookPath("pdftotext"); err == nil {
		f := filepath.Join(t.TempDir(), "o.pdf")
		os.WriteFile(f, out, 0o600)
		txt, _ := exec.Command(path, f, "-").Output()
		if !strings.Contains(string(txt), "Hello") {
			t.Error("content lost")
		}
	}
}

func TestRedactPDF(t *testing.T) {
	for _, tool := range []string{"pdftoppm", "pdftotext"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skip(tool + " not installed")
		}
	}
	rd := newRedactor(t.TempDir())
	s, err := rd.start("memo.pdf", pdfWithText("Source: John Smith", "Meet at the harbour"))
	if err != nil {
		t.Fatal(err)
	}
	boxes, err := s.find("john smith")
	if err != nil || len(boxes) != 1 {
		t.Fatalf("find: %v %v", boxes, err)
	}
	if p, err := s.preview(1); err != nil || !bytes.HasPrefix(p, pngSig) {
		t.Fatalf("preview %v", err)
	}
	out, name, err := s.apply(boxes, 150)
	if err != nil || name != "memo-redacted.pdf" {
		t.Fatal(name, err)
	}
	f := filepath.Join(t.TempDir(), "r.pdf")
	os.WriteFile(f, out, 0o600)
	txt, err := exec.Command("pdftotext", f, "-").Output()
	if err != nil {
		t.Fatalf("output is not a readable PDF: %v", err)
	}
	if strings.Contains(string(txt), "John") || strings.Contains(string(txt), "harbour") {
		t.Fatal("text survived flattening")
	}
	// The box area is black in the rendered result.
	png1, err := exec.Command("pdftoppm", "-png", "-r", "72", "-singlefile", f).Output()
	if err != nil {
		t.Fatal(err)
	}
	img, _ := png.Decode(bytes.NewReader(png1))
	b := boxes[0]
	w, h := float64(img.Bounds().Dx()), float64(img.Bounds().Dy())
	cx, cy := int((b.X+b.W/2)*w), int((b.Y+b.H/2)*h)
	if r, g, bl, _ := img.At(cx, cy).RGBA(); r > 0x1000 || g > 0x1000 || bl > 0x1000 {
		t.Fatalf("box centre is not black: %v", img.At(cx, cy))
	}
	if bytes.Contains(out, []byte("/Info")) || bytes.Contains(out, []byte("/ID")) {
		t.Fatal("redacted PDF carries an information dictionary or ID")
	}
}

func TestRedactImage(t *testing.T) {
	rd := newRedactor(t.TempDir())
	s, err := rd.start("photo.jpg", jpegWithMetadata())
	if err != nil {
		t.Fatal(err)
	}
	// Orientation 6 turns the 40x20 picture upright as 20x40.
	if b := s.img.Bounds(); b.Dx() != 20 || b.Dy() != 40 {
		t.Fatalf("not oriented: %v", b)
	}
	out, name, err := s.apply([]rectJSON{{Page: 1, X: 0, Y: 0, W: 0.5, H: 0.5}}, 0)
	if err != nil || name != "photo-redacted.jpg" {
		t.Fatal(name, err)
	}
	if bytes.Contains(out, []byte("SpyCam")) {
		t.Fatal("metadata in redacted picture")
	}
	img, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, _, _ := img.At(2, 2).RGBA(); r > 0x1000 {
		t.Fatal("box not painted")
	}
	if _, _, err := s.apply([]rectJSON{{Page: 2, W: 1, H: 1}}, 0); err == nil {
		t.Fatal("box on a missing page accepted")
	}
}

func multipartBody(t *testing.T, fields map[string]string, files map[string][]byte) (*bytes.Buffer, string) {
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, v := range fields {
		mw.WriteField(k, v)
	}
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	for _, n := range names {
		fw, _ := mw.CreateFormFile("file", n)
		fw.Write(files[n])
	}
	mw.Close()
	return &body, mw.FormDataContentType()
}

func TestHTTP(t *testing.T) {
	a := newApp(t.TempDir())
	h := a.handler()
	post := func(target string, fields map[string]string, files map[string][]byte) *httptest.ResponseRecorder {
		body, ct := multipartBody(t, fields, files)
		req := httptest.NewRequest("POST", target, body)
		req.Header.Set("Content-Type", ct)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	download := func(page string) []byte {
		m := regexp.MustCompile(`download\?id=([A-Za-z0-9_-]+)`).FindStringSubmatch(page)
		if m == nil {
			t.Fatalf("no download in page: %s", page)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", "/download?id="+m[1], nil))
		return rec.Body.Bytes()
	}
	rec := post("/scrub", map[string]string{"rename": "yes"}, map[string][]byte{"IMG_20261202.jpg": jpegWithMetadata()})
	if !strings.Contains(rec.Body.String(), "Removed") || !strings.Contains(rec.Body.String(), "file-1.jpg") {
		t.Fatalf("scrub page: %s", rec.Body.String())
	}
	if out := download(rec.Body.String()); bytes.Contains(out, []byte("SpyCam")) || len(out) == 0 {
		t.Fatal("downloaded file not clean")
	}
	rec = post("/scrub", nil, map[string][]byte{"a.png": pngWithMetadata(), "b.docx": docxWithMetadata()})
	zipped := download(rec.Body.String())
	zr, err := zip.NewReader(bytes.NewReader(zipped), int64(len(zipped)))
	if err != nil || len(zr.File) != 2 {
		t.Fatalf("zip of cleaned files: %v", err)
	}
	rec = post("/hash", map[string]string{"expected": "a591a6d40bf420404a011733cfb7b190d62c65bf0bcda32b57b277d9ad9f146e"}, map[string][]byte{"hello.txt": []byte("Hello World")})
	if !strings.Contains(rec.Body.String(), "Match.") {
		t.Fatal("hash compare")
	}
	rec = post("/inspect", nil, map[string][]byte{"x.heic": []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic")})
	if !strings.Contains(rec.Body.String(), "HEIC") {
		t.Fatal("heic message")
	}
	rec = post("/pdf/merge", nil, map[string][]byte{"1.pdf": pdfWithText("one"), "2.pdf": pdfWithText("two")})
	if out := download(rec.Body.String()); !bytes.HasPrefix(out, []byte("%PDF")) {
		t.Fatalf("merge: %s", rec.Body.String())
	}
	if _, err := exec.LookPath("pdftoppm"); err == nil {
		rec = post("/redact", nil, map[string][]byte{"memo.pdf": pdfWithText("Agent X")})
		loc := rec.Header().Get("Location")
		id := strings.TrimPrefix(loc, "redact/edit?id=")
		body, _ := json.Marshal(map[string]any{"id": id, "boxes": []rectJSON{{Page: 1, X: 0.1, Y: 0.1, W: 0.3, H: 0.05}}})
		req := httptest.NewRequest("POST", "/redact/apply", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		r2 := httptest.NewRecorder()
		h.ServeHTTP(r2, req)
		if r2.Code != 200 || !strings.Contains(r2.Body.String(), "memo-redacted.pdf") {
			t.Fatalf("apply %d %s", r2.Code, r2.Body)
		}
		if _, ok := a.redact.get(id); ok {
			t.Fatal("redaction session kept after apply")
		}
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "filetools")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("file tools must have no network access")
	}
}
