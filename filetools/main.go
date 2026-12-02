// Command filetools is a set of file utilities for people who share files
// they cannot afford to leak: see what a file gives away, strip that
// metadata, redact PDFs and pictures for real, hash files for evidence, and
// combine or split PDFs. Everything runs on the UC-1 and nothing is kept:
// files live in memory (or the container's temporary file system) only for
// as long as the task takes.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"hash"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	maxUpload = 9 << 20 // the platform proxy accepts 8 MB per request
	maxFiles  = 20
)

type app struct {
	held   *hold.Store
	redact *redactor
}

func main() {
	listen := flag.String("listen", web.EnvOr("FILETOOLS_LISTEN", "127.0.0.1:8305"), "listen address")
	tmp := flag.String("tmp", web.EnvOr("FILETOOLS_TMP", os.TempDir()), "scratch directory (tmpfs in the container)")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	a := newApp(filepath.Join(*tmp, "uc1-filetools"))
	go func() {
		for range time.Tick(time.Minute) {
			a.redact.sweep()
		}
	}()
	log.Printf("filetools listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(tmp string) *app {
	return &app{
		held:   &hold.Store{MaxBytes: 48 << 20, TTL: 10 * time.Minute},
		redact: newRedactor(tmp),
	}
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /static/redact.js", serveJS)
	mux.HandleFunc("GET /{$}", page("home"))
	mux.HandleFunc("GET /inspect", page("inspect"))
	mux.HandleFunc("POST /inspect", a.inspect)
	mux.HandleFunc("GET /scrub", page("scrub"))
	mux.HandleFunc("POST /scrub", a.scrub)
	mux.HandleFunc("GET /redact", page("redact"))
	mux.HandleFunc("POST /redact", a.redactStart)
	mux.HandleFunc("GET /redact/edit", a.redactEdit)
	mux.HandleFunc("GET /redact/page", a.redactPage)
	mux.HandleFunc("GET /redact/find", a.redactFind)
	mux.HandleFunc("POST /redact/apply", a.redactApply)
	mux.HandleFunc("GET /hash", page("hash"))
	mux.HandleFunc("POST /hash", a.hash)
	mux.HandleFunc("GET /pdf", page("pdf"))
	mux.HandleFunc("POST /pdf/merge", a.pdfMerge)
	mux.HandleFunc("POST /pdf/pages", a.pdfPages)
	mux.HandleFunc("POST /pdf/images", a.pdfImages)
	mux.HandleFunc("POST /pdf/flatten", a.pdfFlatten)
	mux.HandleFunc("GET /download", a.held.Serve)
	return web.Guard(mux)
}

func page(mode string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { render(w, view{Mode: mode}) }
}

type upload struct {
	Name string
	Data []byte
}

// uploads reads every file in the "file" field, in the order chosen.
func uploads(w http.ResponseWriter, r *http.Request) ([]upload, error) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload)
	if err := r.ParseMultipartForm(maxUpload); err != nil {
		return nil, errors.New("the upload is too large; the UC-1 accepts up to 8 MB at a time")
	}
	var out []upload
	for _, fh := range r.MultipartForm.File["file"] {
		if len(out) >= maxFiles {
			return nil, fmt.Errorf("choose at most %d files at a time", maxFiles)
		}
		data, err := readFile(fh)
		if err != nil {
			return nil, err
		}
		out = append(out, upload{Name: filepath.Base(fh.Filename), Data: data})
	}
	if len(out) == 0 {
		return nil, errors.New("choose a file first")
	}
	return out, nil
}

func readFile(fh *multipart.FileHeader) ([]byte, error) {
	f, err := fh.Open()
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, maxUpload))
}

func sentence(err error) string {
	s := err.Error()
	if s == "" {
		return s
	}
	s = strings.ToUpper(s[:1]) + s[1:]
	if !strings.HasSuffix(s, ".") {
		s += "."
	}
	return s
}

func sha256hex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// ---- inspect & scrub ------------------------------------------------------

type fileResult struct {
	Name     string
	OutName  string
	Kind     string
	Size     int
	SHA256   string
	Findings []finding
	Left     []finding
	Notes    []string
	Err      string
	Download string
}

func (f fileResult) Risky() int {
	n := 0
	for _, x := range f.Findings {
		if x.Risk {
			n++
		}
	}
	return n
}

func (a *app) inspect(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "inspect", Err: sentence(err)})
		return
	}
	var results []fileResult
	for _, f := range files {
		res := fileResult{Name: f.Name, Size: len(f.Data), SHA256: sha256hex(f.Data)}
		k, err := detect(f.Data)
		if err != nil {
			res.Err = sentence(err)
			results = append(results, res)
			continue
		}
		res.Kind = k.Name
		var rep report
		if err := k.inspect(f.Data, &rep); err != nil {
			res.Err = sentence(err)
		}
		res.Findings, res.Notes = rep.Findings, rep.Notes
		results = append(results, res)
	}
	render(w, view{Mode: "inspect", Results: results})
}

func outName(name, ext string, n int, random bool) string {
	if random {
		return fmt.Sprintf("file-%d%s", n, ext)
	}
	if ext != "" && !strings.EqualFold(filepath.Ext(name), ext) && !(ext == ".jpg" && strings.EqualFold(filepath.Ext(name), ".jpeg")) {
		return name + ext
	}
	return name
}

func (a *app) scrub(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "scrub", Err: sentence(err)})
		return
	}
	random := r.FormValue("rename") == "yes"
	var results []fileResult
	var cleaned []upload
	for i, f := range files {
		res := fileResult{Name: f.Name, Size: len(f.Data)}
		k, err := detect(f.Data)
		if err != nil {
			res.Err = sentence(err)
			results = append(results, res)
			continue
		}
		res.Kind = k.Name
		var before report
		_ = k.inspect(f.Data, &before)
		out, err := k.scrub(f.Data)
		if err != nil {
			res.Err = sentence(err)
			results = append(results, res)
			continue
		}
		// Check our own work: inspect the result and report anything left.
		var after report
		if err := k.inspect(out, &after); err != nil {
			res.Err = "The cleaned file could not be checked, so it is not offered."
			results = append(results, res)
			continue
		}
		left := map[string]bool{}
		for _, x := range after.Findings {
			if x.Risk {
				res.Left = append(res.Left, x)
				left[x.Group+x.Key] = true
			}
		}
		for _, x := range before.Findings {
			if x.Risk && !left[x.Group+x.Key] {
				res.Findings = append(res.Findings, x)
			}
		}
		res.Notes = append(before.Notes, after.Notes...)
		if len(res.Left) > 0 && (k == kindPDF || strings.HasPrefix(k.Name, "Office") || strings.HasPrefix(k.Name, "OpenDocument")) {
			res.Notes = append(res.Notes, "Comments, tracked changes, form answers and attachments are part of the content. Remove them in the editing program, or use Redact to flatten a PDF.")
		}
		res.OutName = outName(f.Name, k.Ext, i+1, random)
		res.SHA256 = sha256hex(out)
		if len(files) == 1 {
			res.Download = a.held.Put(res.OutName, "application/octet-stream", out)
		}
		cleaned = append(cleaned, upload{Name: res.OutName, Data: out})
		results = append(results, res)
	}
	v := view{Mode: "scrub", Results: results}
	if len(cleaned) > 1 {
		v.ZipName = "cleaned-files.zip"
		v.Zip = a.held.Put(v.ZipName, "application/zip", zipFiles(cleaned))
	}
	render(w, v)
}

// zipFiles stores files in a ZIP with no timestamps or comments.
func zipFiles(files []upload) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	used := map[string]int{}
	for _, f := range files {
		name := f.Name
		if n := used[name]; n > 0 {
			name = strings.TrimSuffix(name, filepath.Ext(name)) + "-" + strconv.Itoa(n+1) + filepath.Ext(name)
		}
		used[f.Name]++
		fw, _ := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: fixedTime})
		_, _ = fw.Write(f.Data)
	}
	_ = zw.Close()
	return buf.Bytes()
}

// ---- hash -----------------------------------------------------------------

type hashRow struct {
	Name                      string
	Size                      int64
	MD5, SHA1, SHA256, SHA512 string
	Match                     string
}

// hash streams each upload through the digests without holding it.
func (a *app) hash(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload)
	mr, err := r.MultipartReader()
	if err != nil {
		render(w, view{Mode: "hash", Err: "Choose a file first."})
		return
	}
	var rows []hashRow
	expected := ""
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			render(w, view{Mode: "hash", Err: "The upload is too large; the UC-1 accepts up to 8 MB at a time."})
			return
		}
		if part.FormName() == "expected" {
			b, _ := io.ReadAll(io.LimitReader(part, 512))
			expected = strings.ToLower(strings.TrimSpace(string(b)))
			continue
		}
		if part.FormName() != "file" || part.FileName() == "" {
			continue
		}
		hs := []hash.Hash{md5.New(), sha1.New(), sha256.New(), sha512.New()}
		n, err := io.Copy(io.MultiWriter(hs[0], hs[1], hs[2], hs[3]), part)
		if err != nil {
			render(w, view{Mode: "hash", Err: "The upload is too large; the UC-1 accepts up to 8 MB at a time."})
			return
		}
		h := func(i int) string { return hex.EncodeToString(hs[i].Sum(nil)) }
		rows = append(rows, hashRow{Name: filepath.Base(part.FileName()), Size: n, MD5: h(0), SHA1: h(1), SHA256: h(2), SHA512: h(3)})
	}
	if len(rows) == 0 {
		render(w, view{Mode: "hash", Err: "Choose a file first."})
		return
	}
	v := view{Mode: "hash", Hashes: rows, Expected: expected}
	if expected != "" {
		v.ExpectedFound = false
		for i := range rows {
			for _, s := range []string{rows[i].MD5, rows[i].SHA1, rows[i].SHA256, rows[i].SHA512} {
				if s == expected {
					rows[i].Match = s
					v.ExpectedFound = true
				}
			}
		}
	}
	var list strings.Builder
	for _, row := range rows {
		fmt.Fprintf(&list, "%s  %s\n", row.SHA256, row.Name)
	}
	v.Zip = a.held.Put("SHA256SUMS.txt", "text/plain; charset=utf-8", []byte(list.String()))
	v.ZipName = "SHA256SUMS.txt"
	render(w, v)
}

// ---- PDF tools --------------------------------------------------------------

func (a *app) pdfResult(w http.ResponseWriter, title, name string, data []byte, err error) {
	if err != nil {
		render(w, view{Mode: "pdf", Err: sentence(err)})
		return
	}
	render(w, view{Mode: "done", Title: title, Download: a.held.Put(name, "application/pdf", data), FileName: name, Size: len(data), SHA: sha256hex(data)})
}

func baseName(name string) string {
	b := strings.TrimSuffix(name, filepath.Ext(name))
	if b == "" {
		return "document"
	}
	return b
}

func (a *app) pdfMerge(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "pdf", Err: sentence(err)})
		return
	}
	var data [][]byte
	for _, f := range files {
		data = append(data, f.Data)
	}
	out, err := pdfMerge(data)
	a.pdfResult(w, "Combined", "combined.pdf", out, err)
}

func (a *app) pdfPages(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "pdf", Err: sentence(err)})
		return
	}
	if !isPDF(files[0].Data) {
		render(w, view{Mode: "pdf", Err: "Choose a PDF."})
		return
	}
	out, err := pdfPages(files[0].Data, r.FormValue("pages"))
	a.pdfResult(w, "Pages taken out", baseName(files[0].Name)+"-pages.pdf", out, err)
}

func (a *app) pdfImages(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "pdf", Err: sentence(err)})
		return
	}
	var imgs [][]byte
	for _, f := range files {
		imgs = append(imgs, f.Data)
	}
	out, err := imagesToPDF(imgs)
	a.pdfResult(w, "Pictures turned into a PDF", "pictures.pdf", out, err)
}

// pdfFlatten is redaction without boxes: the result is pictures of the
// pages and nothing else.
func (a *app) pdfFlatten(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "pdf", Err: sentence(err)})
		return
	}
	if !isPDF(files[0].Data) {
		render(w, view{Mode: "pdf", Err: "Choose a PDF."})
		return
	}
	s, err := a.redact.start(files[0].Name, files[0].Data)
	if err != nil {
		render(w, view{Mode: "pdf", Err: sentence(err)})
		return
	}
	defer a.redact.end(s.ID)
	out, _, err := s.apply(nil, 150)
	a.pdfResult(w, "Flattened", baseName(files[0].Name)+"-flat.pdf", out, err)
}

// ---- redact -----------------------------------------------------------------

func (a *app) redactStart(w http.ResponseWriter, r *http.Request) {
	files, err := uploads(w, r)
	if err != nil {
		render(w, view{Mode: "redact", Err: sentence(err)})
		return
	}
	s, err := a.redact.start(files[0].Name, files[0].Data)
	if err != nil {
		render(w, view{Mode: "redact", Err: sentence(err)})
		return
	}
	w.Header().Set("Location", "redact/edit?id="+s.ID)
	w.WriteHeader(http.StatusSeeOther)
}

func (a *app) session(w http.ResponseWriter, r *http.Request) (*redactSession, bool) {
	s, ok := a.redact.get(r.URL.Query().Get("id"))
	if !ok {
		http.Error(w, "This redaction has expired. Upload the file again.", http.StatusGone)
	}
	return s, ok
}

func (a *app) redactEdit(w http.ResponseWriter, r *http.Request) {
	s, ok := a.redact.get(r.URL.Query().Get("id"))
	if !ok {
		render(w, view{Mode: "redact", Err: "That redaction has expired. Upload the file again."})
		return
	}
	pages := make([]int, s.Pages)
	for i := range pages {
		pages[i] = i + 1
	}
	render(w, view{Mode: "edit", Session: s, PageNums: pages})
}

func (a *app) redactPage(w http.ResponseWriter, r *http.Request) {
	s, ok := a.session(w, r)
	if !ok {
		return
	}
	n, _ := strconv.Atoi(r.URL.Query().Get("n"))
	img, err := s.preview(n)
	if err != nil {
		http.Error(w, "page", http.StatusNotFound)
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "image/png")
	_, _ = w.Write(img)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (a *app) redactFind(w http.ResponseWriter, r *http.Request) {
	s, ok := a.session(w, r)
	if !ok {
		return
	}
	boxes, err := s.find(r.URL.Query().Get("q"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sentence(err)})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"boxes": boxes})
}

func (a *app) redactApply(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string     `json:"id"`
		DPI   int        `json:"dpi"`
		Boxes []rectJSON `json:"boxes"`
	}
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req) != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request could not be read."})
		return
	}
	s, ok := a.redact.get(req.ID)
	if !ok {
		writeJSON(w, http.StatusGone, map[string]string{"error": "This redaction has expired. Upload the file again."})
		return
	}
	out, name, err := s.apply(req.Boxes, req.DPI)
	if err != nil {
		log.Printf("redact: %v", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": sentence(err)})
		return
	}
	a.redact.end(s.ID)
	writeJSON(w, http.StatusOK, map[string]any{"download": a.held.Put(name, "application/octet-stream", out), "name": name, "size": len(out), "sha256": sha256hex(out)})
}
