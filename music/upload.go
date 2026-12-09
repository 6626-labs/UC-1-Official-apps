package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// partSize is the most one request may carry: the platform allows 8 MB.
const partSize = 4 << 20

// upload is an unfinished song. Its bytes are in uploads/<ID>.part and its
// confirmed length in uploads/<ID>.json.
type upload struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Size    int64   `json:"size"`
	Offset  int64   `json:"offset"`
	Details details `json:"details"`
	Cover   string  `json:"cover,omitempty"`
	Created string  `json:"created"`
}

// details are the tags the browser read. The device stores them as labels
// only: they never choose a path, a type or a size.
type details struct {
	Title       string  `json:"title"`
	Artist      string  `json:"artist"`
	AlbumArtist string  `json:"albumArtist"`
	Album       string  `json:"album"`
	Track       int     `json:"track"`
	Disc        int     `json:"disc"`
	Year        int     `json:"year"`
	Genre       string  `json:"genre"`
	Duration    float64 `json:"duration"`
}

func (d details) clean(name string) details {
	out := details{
		Title:       cleanText(d.Title, maxText),
		Artist:      cleanText(d.Artist, maxText),
		AlbumArtist: cleanText(d.AlbumArtist, maxText),
		Album:       cleanText(d.Album, maxText),
		Track:       clampInt(d.Track, 0, 9999),
		Disc:        clampInt(d.Disc, 0, 99),
		Year:        clampInt(d.Year, 0, 9999),
		Genre:       cleanText(d.Genre, maxText),
	}
	if d.Duration >= 0 && d.Duration <= 60*60*24*7 && !math.IsNaN(d.Duration) {
		out.Duration = d.Duration
	}
	if out.Title == "" {
		out.Title = fileTitle(name)
	}
	if out.Artist == "" {
		out.Artist = "Unknown artist"
	}
	return out
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// fileTitle is the file name without its extension, for songs with no tags.
func fileTitle(name string) string {
	for i := len(name) - 1; i > 0; i-- {
		if name[i] == '.' {
			return name[:i]
		}
	}
	return name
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
	out := []upload{}
	for _, e := range entries {
		if filepath.Ext(e.Name()) != ".json" {
			continue
		}
		if u, err := l.loadUpload(e.Name()[:len(e.Name())-5]); err == nil {
			out = append(out, *u)
		}
	}
	return out, nil
}

func (l *library) discard(id string) {
	for _, ext := range []string{".json", ".part"} {
		os.Remove(l.uploadPath(id, ext))
	}
}

// sniffed is what the first bytes say a file is. Names and the browser's
// claims are never trusted.
type sniffed struct {
	mime, codec string
}

var errProtected = errors.New("protected")

var wmaGUID = []byte{0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11}

// sniff decides from the start of the file whether this is a song the app
// keeps. head is up to 1 MB, read once.
func sniff(head []byte) (sniffed, error) {
	switch {
	case len(head) >= 8 && bytes.Equal(head[:8], wmaGUID):
		return sniffed{}, errors.New("This file is WMA, which this app cannot keep.")
	case len(head) >= 12 && string(head[4:8]) == "ftyp":
		brand := string(head[8:12])
		if brand == "M4P " || bytes.Contains(head, []byte("drms")) || bytes.Contains(head, []byte("enca")) {
			return sniffed{}, errProtected
		}
		if brand == "M4A " || brand == "M4B " || brand == "mp42" || brand == "isom" || brand == "M4V " || brand == "qt  " {
			codec := ""
			if bytes.Contains(head, []byte("alac")) {
				codec = "alac"
			}
			return sniffed{mime: "audio/mp4", codec: codec}, nil
		}
		return sniffed{}, errors.New("This file is not a music format this app keeps.")
	case bytes.HasPrefix(head, []byte("ID3")):
		return sniffed{mime: "audio/mpeg"}, nil
	case len(head) >= 2 && head[0] == 0xff && head[1]&0xf6 == 0xf0:
		return sniffed{mime: "audio/aac"}, nil // ADTS
	case len(head) >= 2 && head[0] == 0xff && head[1]&0xe0 == 0xe0 && (head[1]>>1)&3 == 1:
		return sniffed{mime: "audio/mpeg"}, nil // MPEG layer III
	case bytes.HasPrefix(head, []byte("fLaC")):
		return sniffed{mime: "audio/flac"}, nil
	case bytes.HasPrefix(head, []byte("OggS")):
		return sniffed{mime: "audio/ogg"}, nil
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WAVE":
		return sniffed{mime: "audio/wav"}, nil
	case len(head) >= 12 && string(head[:4]) == "FORM" && (string(head[8:12]) == "AIFF" || string(head[8:12]) == "AIFC"):
		return sniffed{mime: "audio/aiff"}, nil
	case len(head) >= 4 && bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}):
		return sniffed{mime: "audio/webm"}, nil
	}
	return sniffed{}, errors.New("This file is not a music format this app keeps.")
}

// --- API: /api/uploads ------------------------------------------------------

type startReq struct {
	Name    string  `json:"name"`
	Size    int64   `json:"size"`
	Details details `json:"details"`
	Cover   string  `json:"cover"`
}

func (a *app) startUpload(w http.ResponseWriter, r *http.Request, l *library) {
	var req startReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&req); err != nil {
		jsonErr(w, http.StatusBadRequest, "The song details were not understood.")
		return
	}
	if req.Size < 1 || req.Size > maxSize {
		jsonErr(w, http.StatusBadRequest, "This song has no size or is too large.")
		return
	}
	l.mu.Lock()
	songs := len(l.tracks)
	l.mu.Unlock()
	if songs >= maxSongs {
		jsonErr(w, http.StatusConflict, "This library is full. Remove songs to add more.")
		return
	}
	if req.Cover != "" && !hashRE.MatchString(req.Cover) {
		req.Cover = ""
	}
	free, err := a.store.freeSpace()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The device could not report its free space.")
		return
	}
	if uint64(req.Size)+reserveBytes > free {
		jsonErr(w, http.StatusInsufficientStorage, "There is not enough space for this song. Free up space or add less.")
		return
	}
	name := cleanFileName(req.Name)
	u := &upload{
		ID:      newID(),
		Name:    name,
		Size:    req.Size,
		Details: req.Details.clean(name),
		Cover:   req.Cover,
		Created: time.Now().UTC().Format(time.RFC3339),
	}
	if err := os.WriteFile(l.uploadPath(u.ID, ".part"), nil, 0o600); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The song could not be started.")
		return
	}
	if err := l.saveUpload(u); err != nil {
		os.Remove(l.uploadPath(u.ID, ".part"))
		jsonErr(w, http.StatusInternalServerError, "The song could not be started.")
		return
	}
	writeJSON(w, http.StatusCreated, u)
}

func (a *app) listUploads(w http.ResponseWriter, _ *http.Request, l *library) {
	list, err := l.unfinished()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "Unfinished songs could not be listed.")
		return
	}
	var size int64
	for _, u := range list {
		size += u.Offset
	}
	writeJSON(w, http.StatusOK, map[string]any{"uploads": list, "bytes": size})
}

func (a *app) discardUpload(w http.ResponseWriter, r *http.Request, l *library) {
	id := r.PathValue("id")
	if !idRE.MatchString(id) {
		jsonErr(w, http.StatusNotFound, "No such song.")
		return
	}
	l.discard(id)
	w.WriteHeader(http.StatusNoContent)
}

// putPart appends one part at the offset the device has confirmed. A wrong
// offset is refused with the right one, so the browser resumes there.
func (a *app) putPart(w http.ResponseWriter, r *http.Request, l *library) {
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This upload is gone. Choose the song again.")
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
		jsonErr(w, http.StatusBadRequest, "The part does not fit the song.")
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

// finishUpload checks the whole song, refuses what is not music, skips exact
// duplicates and moves the file into the library.
func (a *app) finishUpload(w http.ResponseWriter, r *http.Request, l *library) {
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, "This upload is gone. Choose the song again.")
		return
	}
	part := l.uploadPath(u.ID, ".part")
	if u.Offset != u.Size {
		jsonErr(w, http.StatusConflict, "The song is not complete yet.")
		return
	}
	head, err := readHead(part, 1<<20)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The song could not be read.")
		return
	}
	kind, err := sniff(head)
	if err != nil {
		l.discard(u.ID)
		msg := err.Error()
		if errors.Is(err, errProtected) {
			msg = u.Name + " is protected and cannot be added."
		}
		jsonErr(w, http.StatusUnsupportedMediaType, msg)
		return
	}
	sum, err := hashFile(part)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The song could not be read.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if id, dup := l.bySHA[sum]; dup {
		l.discard(u.ID)
		writeJSON(w, http.StatusOK, map[string]any{"duplicate": true, "id": id})
		return
	}
	if err := os.Rename(part, filepath.Join(l.dir, "media", u.ID)); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The song could not be saved.")
		return
	}
	cover := ""
	if u.Cover != "" {
		if _, err := os.Stat(filepath.Join(l.dir, "covers", u.Cover+".jpg")); err == nil {
			cover = u.Cover
		}
	}
	t := &track{
		ID:          u.ID,
		Name:        u.Name,
		Mime:        kind.mime,
		Codec:       kind.codec,
		Size:        u.Size,
		SHA256:      sum,
		Title:       u.Details.Title,
		Artist:      u.Details.Artist,
		AlbumArtist: u.Details.AlbumArtist,
		Album:       u.Details.Album,
		Track:       u.Details.Track,
		Disc:        u.Details.Disc,
		Year:        u.Details.Year,
		Genre:       u.Details.Genre,
		Duration:    u.Details.Duration,
		Cover:       cover,
		Added:       time.Now().UTC().Format(time.RFC3339),
		Rev:         1,
	}
	if err := l.saveTrack(t); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The song could not be recorded.")
		return
	}
	l.tracks[t.ID] = t
	l.bySHA[sum] = t.ID
	os.Remove(l.uploadPath(u.ID, ".json"))
	writeJSON(w, http.StatusOK, map[string]any{"id": t.ID})
}

func readHead(path string, n int) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, n)
	got, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return buf[:got], nil
}
