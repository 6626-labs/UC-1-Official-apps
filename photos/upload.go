package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// partSize is the most a request may carry: the platform allows 8 MB.
const partSize = 4 << 20

// thumbLimit caps a preview the browser sends with an upload.
const thumbLimit = 256 << 10

// upload is an unfinished file. Its bytes are in uploads/<ID>.part and its
// confirmed length in uploads/<ID>.json.
type upload struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Offset  int64  `json:"offset"`
	Taken   string `json:"taken"`
	Camera  string `json:"camera,omitempty"`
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

// sniffed is what the first bytes of a file say it is. Only these kinds are
// kept; the name and the browser's claim are never trusted.
type sniffed struct {
	kind, mime string
}

func sniff(head []byte) (sniffed, bool) {
	switch {
	case bytes.HasPrefix(head, []byte{0xff, 0xd8, 0xff}):
		return sniffed{"image", "image/jpeg"}, true
	case bytes.HasPrefix(head, []byte("\x89PNG\r\n\x1a\n")):
		return sniffed{"image", "image/png"}, true
	case bytes.HasPrefix(head, []byte("GIF87a")), bytes.HasPrefix(head, []byte("GIF89a")):
		return sniffed{"image", "image/gif"}, true
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP":
		return sniffed{"image", "image/webp"}, true
	case len(head) >= 12 && string(head[4:8]) == "ftyp":
		switch brand := string(head[8:12]); brand {
		case "heic", "heix", "heim", "heis", "mif1", "msf1", "avif", "avis", "M4A ", "M4B ":
			// Stored, but no preview: most browsers cannot show these here.
			return sniffed{"other", ""}, true
		case "qt  ":
			return sniffed{"video", ""}, true
		default:
			return sniffed{"video", "video/mp4"}, true
		}
	case len(head) >= 4 && bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}):
		return sniffed{"video", "video/webm"}, true
	}
	return sniffed{}, false
}

// --- API: /api/uploads ----------------------------------------------------

type startReq struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Taken  string `json:"taken"`
	Camera string `json:"camera"`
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
	if req.Size < 1 || req.Size > maxSize {
		jsonErr(w, http.StatusBadRequest, "This file has no size or is too large.")
		return
	}
	taken := time.Now().Format("2006-01-02T15:04")
	if takenRE.MatchString(req.Taken) {
		taken = req.Taken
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
		ID:      newID(),
		Name:    cleanFileName(req.Name),
		Size:    req.Size,
		Taken:   taken,
		Camera:  cleanText(req.Camera, maxCamera),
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
// offset is refused with the right one, so the browser can resume there.
func (a *app) putPart(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This upload is gone. Choose the file again.")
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

// putThumb stores the browser's preview. It must be a JPEG and small.
func (a *app) putThumb(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This upload is gone. Choose the file again.")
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

// finishUpload checks the whole file, refuses what is not a photo or video,
// skips exact duplicates and moves the file into the library.
func (a *app) finishUpload(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This upload is gone. Choose the file again.")
		return
	}
	part := l.uploadPath(u.ID, ".part")
	if u.Offset != u.Size {
		jsonErr(w, http.StatusConflict, "The file is not complete yet.")
		return
	}
	f, err := os.Open(part)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The file could not be read.")
		return
	}
	head := make([]byte, 512)
	n, _ := io.ReadFull(f, head)
	kind, ok := sniff(head[:n])
	f.Close()
	if !ok {
		l.discard(u.ID)
		jsonErr(w, http.StatusUnsupportedMediaType, u.Name+" is not a photo or video format this app keeps.")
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
	if u.Thumb && kind.kind == "image" {
		if err := os.Rename(l.uploadPath(u.ID, ".thumb"), l.thumbPath(id)); err == nil {
			hasThumb = true
		}
	}
	it := &item{
		ID:     id,
		Name:   u.Name,
		Kind:   kind.kind,
		Mime:   kind.mime,
		Size:   u.Size,
		Taken:  u.Taken,
		Added:  time.Now().UTC().Format(time.RFC3339),
		SHA256: sum,
		Camera: u.Camera,
		Thumb:  hasThumb,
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

func (a *app) status(w http.ResponseWriter, r *http.Request) {
	_, free, err := a.store.freeSpace()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The device could not report its free space.")
		return
	}
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	var used int64
	for _, it := range l.items {
		used += it.Size
	}
	fits := int64(free) - reserveBytes
	if fits < 0 {
		fits = 0
	}
	writeJSON(w, http.StatusOK, map[string]any{"used": used, "free": fits, "reserve": reserveBytes})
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
