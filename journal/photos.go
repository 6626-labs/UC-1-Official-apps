package main

import (
	"bytes"
	"errors"
	"image"
	_ "image/gif"  // GIF pictures
	_ "image/jpeg" // JPEG pictures
	_ "image/png"  // PNG pictures
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
	_ "golang.org/x/image/webp" // WebP pictures
)

const (
	maxPhotos     = 30
	maxPhotoBytes = 10 << 20
	maxFormBytes  = 12 << 20 // a photo plus the rest of the form
)

var (
	photoTypes = map[string]string{"jpeg": "image/jpeg", "png": "image/png", "gif": "image/gif", "webp": "image/webp"}
	photoID    = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
	errLimit   = errors.New("photo limit")
)

// photoPath is where a photo's sealed bytes live.
func (a *app) photoPath(id string) string {
	return filepath.Join(a.dir, photosDir, id+".bin")
}

// parseMultipart reads a form that may carry a picture, in memory only:
// nothing is written to a temporary file on the device.
func parseMultipart(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxFormBytes)
	if err := r.ParseMultipartForm(maxFormBytes); err != nil && !errors.Is(err, http.ErrNotMultipart) {
		http.Error(w, "the form could not be read", http.StatusBadRequest)
		return false
	}
	return true
}

// redirectDay goes back to the day's page with a notice or error code.
func redirectDay(w http.ResponseWriter, r *http.Request, day time.Time, query string) {
	target := "day?d=" + dayKey(day)
	if query != "" {
		target += "&" + query
	}
	redirect(w, r, target)
}

// photoAdd saves the day form and adds the picture in the same request.
func (a *app) photoAdd(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseMultipart(w, r) {
		return
	}
	day, ok := parseDay(r.PostForm.Get("d"))
	if !ok {
		redirect(w, r, "day?e=date")
		return
	}
	fail := func(code string) { redirectDay(w, r, day, "e="+code) }

	file, _, err := r.FormFile("file")
	if err != nil {
		fail("photo-missing")
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxPhotoBytes+1))
	if err != nil {
		fail("photo-failed")
		return
	}
	if len(data) > maxPhotoBytes {
		fail("photo-big")
		return
	}
	_, format, err := image.DecodeConfig(bytes.NewReader(data))
	mime, known := photoTypes[format]
	if err != nil || !known {
		fail("photo-type")
		return
	}
	id := web.NewID()
	sealed, err := vault.SealBlob(key, data)
	vault.Zero(data)
	if err != nil || web.AtomicWrite(a.photoPath(id), sealed, 0o600) != nil {
		fail("photo-failed")
		return
	}
	caption := clip(r.PostForm.Get("caption"), maxLine)
	err = a.saveDay(key, r, day, func(e *Entry, _ *Data) error {
		if len(e.Photos) >= maxPhotos {
			return errLimit
		}
		e.Photos = append(e.Photos, Photo{ID: id, Caption: caption, Type: mime, Size: len(sealed), Added: a.now()})
		return nil
	})
	if err != nil {
		_ = os.Remove(a.photoPath(id))
		if errors.Is(err, errLimit) {
			fail("photo-limit")
			return
		}
		fail("photo-failed")
		return
	}
	redirectDay(w, r, day, "s=photo")
}

// photoDelete saves the day form and removes one picture from the entry.
func (a *app) photoDelete(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseMultipart(w, r) {
		return
	}
	day, ok := parseDay(r.PostForm.Get("d"))
	if !ok {
		redirect(w, r, "day?e=date")
		return
	}
	pid := r.PostForm.Get("remove")
	var gone string
	err := a.saveDay(key, r, day, func(e *Entry, _ *Data) error {
		for i, p := range e.Photos {
			if p.ID == pid {
				gone = p.ID
				e.Photos = append(e.Photos[:i], e.Photos[i+1:]...)
				return nil
			}
		}
		return nil
	})
	if err != nil {
		redirectDay(w, r, day, "e=failed")
		return
	}
	if gone != "" {
		_ = os.Remove(a.photoPath(gone))
	}
	redirectDay(w, r, day, "s=removed")
}

// photoView sends one picture, decrypted, to a page of this journal.
func (a *app) photoView(w http.ResponseWriter, r *http.Request, key []byte) {
	day, ok := parseDay(r.URL.Query().Get("d"))
	id := r.URL.Query().Get("id")
	if !ok || !photoID.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	var meta *Photo
	for _, p := range d.Entries[dayKey(day)].photos() {
		if p.ID == id {
			meta = &p
		}
	}
	if meta == nil {
		http.NotFound(w, r)
		return
	}
	a.mu.Lock()
	raw, err := os.ReadFile(a.photoPath(id))
	a.mu.Unlock()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	plain, err := vault.OpenBlob(key, raw)
	if err != nil {
		a.fail(w, err)
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", meta.Type)
	_, _ = w.Write(plain)
	vault.Zero(plain)
}

// photos is nil-safe access to an entry's pictures.
func (e *Entry) photos() []Photo {
	if e == nil {
		return nil
	}
	return e.Photos
}
