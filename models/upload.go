package main

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// partSize is the most a request may carry: the platform allows 8 MB.
const partSize = 4 << 20

// thumbLimit caps the preview the browser sends with an import.
const thumbLimit = 256 << 10

// upload is an unfinished import. Its bytes are in uploads/<ID>.part and
// its confirmed length in uploads/<ID>.json.
type upload struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Size    int64  `json:"size"`
	Offset  int64  `json:"offset"`
	Folder  string `json:"folder,omitempty"`
	Info    *info  `json:"info,omitempty"`
	Thumb   bool   `json:"thumb,omitempty"`
	Created string `json:"created"`
}

func (l *library) uploadPath(id, ext string) string {
	return filepath.Join(l.dir, "uploads", id+ext)
}

func (l *library) loadUpload(id string) (*upload, error) {
	if !idRE.MatchString(id) {
		return nil, errNoID
	}
	data, err := os.ReadFile(l.uploadPath(id, ".json"))
	if err != nil {
		return nil, errNoID
	}
	var u upload
	if err := json.Unmarshal(data, &u); err != nil {
		return nil, errNoID
	}
	return &u, nil
}

func (l *library) saveUpload(u *upload) error {
	data, err := json.Marshal(u)
	if err != nil {
		return err
	}
	return web.AtomicWrite(l.uploadPath(u.ID, ".json"), data, 0o600)
}

func (l *library) unfinished() ([]upload, error) {
	entries, err := os.ReadDir(filepath.Join(l.dir, "uploads"))
	if err != nil {
		return nil, err
	}
	var out []upload
	for _, e := range entries {
		if filepath.Ext(e.Name()) != ".json" {
			continue
		}
		u, err := l.loadUpload(e.Name()[:len(e.Name())-5])
		if err == nil {
			out = append(out, *u)
		}
	}
	return out, nil
}

func (l *library) discard(id string) {
	for _, ext := range []string{".json", ".part", ".thumb"} {
		os.Remove(l.uploadPath(id, ext))
	}
}

// --- API: /api/uploads ----------------------------------------------------

type startReq struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Folder string `json:"folder"`
}

func (a *app) startUpload(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	var req startReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		jsonErr(w, http.StatusBadRequest, "The file details were not understood.")
		return
	}
	name := cleanFileName(req.Name)
	kind := kindOf(name)
	if kind == "" {
		jsonErr(w, http.StatusUnsupportedMediaType, "Only STL and 3MF files can be opened here.")
		return
	}
	if req.Size < 1 || req.Size > maxSize {
		jsonErr(w, http.StatusBadRequest, "This file has no size or is larger than 200 MB.")
		return
	}
	if req.Folder != "" {
		l.mu.Lock()
		_, known := l.folders[req.Folder]
		l.mu.Unlock()
		if !known {
			req.Folder = ""
		}
	}
	_, free, err := a.store.freeSpace()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The device could not report its free space.")
		return
	}
	if uint64(req.Size)+reserveBytes > free {
		jsonErr(w, http.StatusInsufficientStorage, "There is not enough space for this file. Free up space or add less.")
		return
	}
	u := &upload{
		ID:      web.NewID(),
		Name:    name,
		Kind:    kind,
		Size:    req.Size,
		Folder:  req.Folder,
		Created: time.Now().UTC().Format(time.RFC3339),
	}
	if err := os.WriteFile(l.uploadPath(u.ID, ".part"), nil, 0o600); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The file could not be started.")
		return
	}
	if err := l.saveUpload(u); err != nil {
		os.Remove(l.uploadPath(u.ID, ".part"))
		jsonErr(w, http.StatusInternalServerError, "The file could not be started.")
		return
	}
	writeJSON(w, http.StatusCreated, u)
}

func (a *app) listUploads(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	list, err := l.unfinished()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "Unfinished files could not be listed.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"uploads": list})
}

func (a *app) discardUpload(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if !idRE.MatchString(id) {
		jsonErr(w, http.StatusNotFound, "No such file.")
		return
	}
	l.discard(id)
	w.WriteHeader(http.StatusNoContent)
}

// putPart appends one part at the offset the device has confirmed. A wrong
// offset is refused with the right one, so the browser resumes there.
func (a *app) putPart(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This import is gone. Choose the file again.")
		return
	}
	off, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || off < 0 {
		jsonErr(w, http.StatusBadRequest, "The offset is not a number.")
		return
	}
	if off != u.Offset {
		writeJSON(w, http.StatusConflict, map[string]any{"offset": u.Offset, "error": "Resuming from the saved place."})
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, partSize+1))
	if err != nil || len(body) > partSize {
		jsonErr(w, http.StatusRequestEntityTooLarge, "A part was too large.")
		return
	}
	if len(body) == 0 || off+int64(len(body)) > u.Size {
		jsonErr(w, http.StatusBadRequest, "The part does not fit the file.")
		return
	}
	f, err := os.OpenFile(l.uploadPath(u.ID, ".part"), os.O_WRONLY, 0)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The part could not be saved.")
		return
	}
	defer f.Close()
	if _, err := f.WriteAt(body, off); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The part could not be saved.")
		return
	}
	if err := f.Sync(); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The part could not be saved.")
		return
	}
	u.Offset = off + int64(len(body))
	if err := l.saveUpload(u); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The part could not be saved.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"offset": u.Offset})
}

// putInfo stores the numbers the browser measured. Each is checked, so a
// bad client cannot store nonsense the pages would then show.
func (a *app) putInfo(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This import is gone. Choose the file again.")
		return
	}
	var in info
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in); err != nil || !validInfo(&in) {
		jsonErr(w, http.StatusBadRequest, "The model measurements were not understood.")
		return
	}
	in.Format = cleanText(in.Format, 40)
	u.Info = &in
	if err := l.saveUpload(u); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The measurements could not be saved.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func validInfo(in *info) bool {
	if in.Triangles < 1 || in.Triangles > maxTriangles || in.Vertices < 0 || in.Vertices > 3*maxTriangles {
		return false
	}
	for _, v := range append(in.Size[:], in.Volume, in.Area) {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 1e9 {
			return false
		}
	}
	return true
}

// putThumb stores the browser's preview. It must be a JPEG and small.
func (a *app) putThumb(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This import is gone. Choose the file again.")
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, thumbLimit+1))
	if err != nil || len(body) > thumbLimit || !bytes.HasPrefix(body, []byte{0xff, 0xd8, 0xff}) {
		u.Thumb = false
		l.saveUpload(u)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err := web.AtomicWrite(l.uploadPath(u.ID, ".thumb"), body, 0o600); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The preview could not be saved.")
		return
	}
	u.Thumb = true
	l.saveUpload(u)
	w.WriteHeader(http.StatusNoContent)
}

// finishUpload checks the whole file, refuses what is not an STL or 3MF,
// skips exact duplicates and moves the file into the library.
func (a *app) finishUpload(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This import is gone. Choose the file again.")
		return
	}
	part := l.uploadPath(u.ID, ".part")
	if u.Offset != u.Size {
		jsonErr(w, http.StatusConflict, "The file is not complete yet.")
		return
	}
	kind, ok := sniffModel(part, u.Size)
	if !ok || kind != u.Kind {
		l.discard(u.ID)
		jsonErr(w, http.StatusUnsupportedMediaType, u.Name+" is not a valid STL or 3MF file.")
		return
	}
	sum, err := hashFile(part)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The file could not be read.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if id, dup := l.bySHA[sum]; dup {
		l.discard(u.ID)
		writeJSON(w, http.StatusOK, map[string]any{"duplicate": true, "id": id})
		return
	}
	id := u.ID
	if err := os.Rename(part, filepath.Join(l.dir, "media", id)); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The file could not be saved.")
		return
	}
	hasThumb := false
	if u.Thumb {
		if err := os.Rename(l.uploadPath(u.ID, ".thumb"), l.thumbPath(id)); err == nil {
			hasThumb = true
		}
	}
	it := &item{
		ID:     id,
		Name:   u.Name,
		Kind:   kind,
		Size:   u.Size,
		Added:  time.Now().UTC().Format(time.RFC3339),
		SHA256: sum,
		Folder: u.Folder,
		Thumb:  hasThumb,
		Info:   u.Info,
	}
	if err := l.save(it); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The file could not be recorded.")
		return
	}
	l.items[id] = it
	l.bySHA[sum] = id
	os.Remove(l.uploadPath(u.ID, ".json"))
	writeJSON(w, http.StatusOK, map[string]any{"id": id})
}

// --- helpers ---------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func jsonErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
