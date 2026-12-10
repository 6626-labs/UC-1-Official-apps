package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// partSize is the most one request carries. The platform caps request bodies
// at 8 MB, so a book arrives in 4 MB parts and resumes after an interruption.
const partSize = 4 << 20

// upload is a book being added. Its bytes are in uploads/<ID>.part until the
// last part arrives and the file checks out as an EPUB.
type upload struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Received int64  `json:"received"`
	Created  string `json:"created"`
}

func (l *library) uploadPath(id string) string {
	return filepath.Join(l.dir, "uploads", id+".part")
}

func (l *library) uploadMeta(id string) string {
	return filepath.Join(l.dir, "uploads", id+".json")
}

func (l *library) loadUpload(id string) (*upload, error) {
	if !idRE.MatchString(id) {
		return nil, errNoID
	}
	data, err := os.ReadFile(l.uploadMeta(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, errNoID
	}
	if err != nil {
		return nil, err
	}
	var u upload
	if err := json.Unmarshal(data, &u); err != nil {
		return nil, err
	}
	return &u, nil
}

func (l *library) saveUpload(u *upload) error {
	data, err := json.Marshal(u)
	if err != nil {
		return err
	}
	return web.AtomicWrite(l.uploadMeta(u.ID), data, 0o600)
}

func (l *library) discardUpload(id string) {
	_ = os.Remove(l.uploadPath(id))
	_ = os.Remove(l.uploadMeta(id))
}

// clearStaleUploads removes parts left by an upload that was never finished.
func (l *library) clearStaleUploads(now time.Time) {
	ents, err := os.ReadDir(filepath.Join(l.dir, "uploads"))
	if err != nil {
		return
	}
	for _, e := range ents {
		info, err := e.Info()
		if err == nil && now.Sub(info.ModTime()) > 24*time.Hour {
			_ = os.Remove(filepath.Join(l.dir, "uploads", e.Name()))
		}
	}
}

func (a *app) startUpload(w http.ResponseWriter, r *http.Request, l *library) {
	var req struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
	}
	if !decode(w, r, &req) {
		return
	}
	if req.Size <= 0 || req.Size > maxBookSize {
		jsonErr(w, http.StatusUnprocessableEntity, "This book is too large to add. Books up to 200 MB work.")
		return
	}
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	if len(list) >= maxBooks {
		fail(w, errFull)
		return
	}
	free, err := a.store.freeSpace()
	if err != nil {
		fail(w, err)
		return
	}
	if free < uint64(req.Size)+reserveBytes {
		jsonErr(w, http.StatusInsufficientStorage, "Not enough space on the device for this book.")
		return
	}
	l.clearStaleUploads(time.Now())
	u := &upload{ID: web.NewID(), Name: cleanText(req.Name, 200), Size: req.Size, Created: time.Now().UTC().Format(time.RFC3339)}
	if err := l.saveUpload(u); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// putPart appends one part. The offset must be the number of bytes already
// received, so a retried part never lands twice.
func (a *app) putPart(w http.ResponseWriter, r *http.Request, l *library) {
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	off, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || off != u.Received {
		jsonErr(w, http.StatusConflict, "The upload is out of step. Start again.")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, partSize)
	f, err := os.OpenFile(l.uploadPath(u.ID), os.O_WRONLY|os.O_CREATE, 0o600)
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		fail(w, err)
		return
	}
	n, err := io.Copy(f, r.Body)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, "That part did not arrive whole. Send it again.")
		return
	}
	if u.Received+n > u.Size {
		jsonErr(w, http.StatusBadRequest, "The book is longer than it said it would be.")
		return
	}
	if err := f.Sync(); err != nil {
		fail(w, err)
		return
	}
	u.Received += n
	if err := l.saveUpload(u); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// finishUpload checks the whole file is an EPUB, that the shelf does not have
// it already, and moves it onto the shelf.
func (a *app) finishUpload(w http.ResponseWriter, r *http.Request, l *library) {
	u, err := l.loadUpload(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if u.Received != u.Size {
		jsonErr(w, http.StatusConflict, "Not all of the book has arrived yet.")
		return
	}
	part := l.uploadPath(u.ID)
	info, err := readEPUB(part)
	if err != nil {
		l.discardUpload(u.ID)
		jsonErr(w, http.StatusUnprocessableEntity, "This file is not an EPUB book, so it was not added.")
		return
	}
	sum, err := hashFile(part)
	if err != nil {
		fail(w, err)
		return
	}
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	for _, b := range list {
		if b.SHA256 == sum {
			l.discardUpload(u.ID)
			jsonErr(w, http.StatusConflict, "This book is already on the shelf.")
			return
		}
	}
	id := web.NewID()
	if err := os.Rename(part, l.bookPath(id)); err != nil {
		fail(w, err)
		return
	}
	b := &book{
		ID: id, Name: u.Name, Title: info.Title, Author: info.Author, Language: info.Language,
		Publisher: info.Publisher, Published: info.Published, Identifier: info.Identifier,
		Description: info.Description, Size: u.Size, SHA256: sum, Cover: info.Cover,
		Spine: info.Spine, TOC: info.TOC, Tags: []string{}, Bookmarks: []Bookmark{},
		Highlights: []Highlight{}, Added: time.Now().UTC().Format(time.RFC3339),
	}
	if err := l.save(b); err != nil {
		_ = os.Remove(l.bookPath(id))
		fail(w, err)
		return
	}
	l.discardUpload(u.ID)
	log.Printf("books: added %s", id)
	writeJSON(w, http.StatusOK, summarize(b, Position{}, false))
}

// hashFile returns the SHA-256 of a file, read in pieces.
func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
