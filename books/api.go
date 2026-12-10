package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// summary is one book as the shelf lists it.
type summary struct {
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Author    string   `json:"author"`
	Language  string   `json:"language,omitempty"`
	Folder    string   `json:"folder,omitempty"`
	Tags      []string `json:"tags"`
	Favorite  bool     `json:"favorite"`
	Finished  bool     `json:"finished"`
	Trashed   bool     `json:"trashed"`
	Size      int64    `json:"size"`
	Chapters  int      `json:"chapters"`
	HasCover  bool     `json:"hasCover"`
	Progress  float64  `json:"progress"`
	Added     string   `json:"added"`
	Opened    string   `json:"opened,omitempty"`
	Deleted   string   `json:"deleted,omitempty"`
	Bookmarks int      `json:"bookmarks"`
	Notes     int      `json:"notes"`
}

func summarize(b *book, pos Position, hasPos bool) summary {
	s := summary{
		ID: b.ID, Title: b.Title, Author: b.Author, Language: b.Language,
		Folder: b.FolderID, Tags: b.Tags, Favorite: b.Favorite, Finished: b.Finished,
		Trashed: b.Deleted != "", Size: b.Size, Chapters: len(b.Spine),
		HasCover: b.Cover != "", Added: b.Added, Opened: b.Opened, Deleted: b.Deleted,
		Bookmarks: len(b.Bookmarks), Notes: len(b.Highlights),
	}
	if hasPos && len(b.Spine) > 0 {
		s.Progress = progressOf(pos, len(b.Spine))
	}
	if b.Finished {
		s.Progress = 1
	}
	return s
}

func progressOf(p Position, chapters int) float64 {
	if chapters == 0 {
		return 0
	}
	v := (float64(p.Chapter) + p.Ratio) / float64(chapters)
	return min(max(v, 0), 1)
}

type handler func(w http.ResponseWriter, r *http.Request, l *library)

// signedIn finds the person's shelf from the platform headers. nginx sets
// them, so they can be trusted; without them the request is refused.
func (a *app) signedIn(h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := r.Header.Get("X-Platform-User-Id")
		if user == "" {
			user = r.Header.Get("X-Platform-Username")
		}
		if user == "" {
			web.Headers(w, web.NoScript)
			jsonErr(w, http.StatusUnauthorized, "Sign in to see your books.")
			return
		}
		a.store.mu.Lock()
		defer a.store.mu.Unlock()
		l, err := a.store.lib(user)
		if err != nil {
			log.Printf("shelf: %v", err)
			jsonErr(w, http.StatusInternalServerError, "Your books could not be opened.")
			return
		}
		web.Headers(w, web.NoScript)
		h(w, r, l)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func jsonErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		jsonErr(w, http.StatusBadRequest, "That request could not be read.")
		return false
	}
	return true
}

// fail writes the error for a library operation.
func fail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errNoID):
		jsonErr(w, http.StatusNotFound, "That book is not on the shelf any more.")
	case errors.Is(err, errFull):
		jsonErr(w, http.StatusUnprocessableEntity, "The library is full. Remove some books first.")
	default:
		log.Printf("books: %v", err)
		jsonErr(w, http.StatusInternalServerError, "The change could not be saved. Try again.")
	}
}

func (a *app) shelf(w http.ResponseWriter, _ *http.Request, l *library) {
	l.purgeTrash(time.Now())
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	pos, err := l.positions()
	if err != nil {
		fail(w, err)
		return
	}
	fs, err := l.folders()
	if err != nil {
		fail(w, err)
		return
	}
	out := make([]summary, 0, len(list))
	for _, b := range list {
		p, ok := pos[b.ID]
		out = append(out, summarize(b, p, ok))
	}
	writeJSON(w, http.StatusOK, map[string]any{"books": out, "folders": fs, "prefs": l.prefs()})
}

func (a *app) getPrefs(w http.ResponseWriter, _ *http.Request, l *library) {
	writeJSON(w, http.StatusOK, l.prefs())
}

func (a *app) putPrefs(w http.ResponseWriter, r *http.Request, l *library) {
	var p prefs
	if !decode(w, r, &p) {
		return
	}
	if err := l.savePrefs(p); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, l.prefs())
}

// bookDetail is one book with its marks and place. Its spine is left out:
// the reader asks for chapters by number.
type bookDetail struct {
	*book
	Chapters int       `json:"chapters"`
	Position Position  `json:"position"`
	Contents []content `json:"contents"`
}

// content is one line of the reader's contents list, mapped to a chapter.
type content struct {
	Label   string `json:"label"`
	Depth   int    `json:"depth"`
	Chapter int    `json:"chapter"`
	Frag    string `json:"frag,omitempty"`
}

// contentsOf maps the table of contents onto chapter numbers. Entries that
// point outside the reading order are left out. With no table of contents,
// each chapter is listed by number.
func contentsOf(b *book) []content {
	index := make(map[string]int, len(b.Spine))
	for i, p := range b.Spine {
		index[p] = i
	}
	out := []content{}
	for _, t := range b.TOC {
		p, frag, _ := strings.Cut(t.Href, "#")
		idx, ok := index[p]
		if !ok {
			continue
		}
		out = append(out, content{Label: t.Label, Depth: t.Depth, Chapter: idx, Frag: frag})
	}
	if len(out) == 0 {
		for i := range b.Spine {
			out = append(out, content{Label: "Chapter " + strconv.Itoa(i+1), Chapter: i})
		}
	}
	return out
}

func (a *app) getBook(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if r.URL.Query().Get("open") == "1" {
		b.Opened = time.Now().UTC().Format(time.RFC3339)
		if err := l.save(b); err != nil {
			fail(w, err)
			return
		}
	}
	pos, err := l.positions()
	if err != nil {
		fail(w, err)
		return
	}
	d := bookDetail{Chapters: len(b.Spine), Position: pos[b.ID], Contents: contentsOf(b)}
	b.Spine = nil
	d.book = b
	writeJSON(w, http.StatusOK, d)
}

type bookPatch struct {
	Title    *string   `json:"title"`
	Author   *string   `json:"author"`
	Folder   *string   `json:"folder"`
	Tags     *[]string `json:"tags"`
	Favorite *bool     `json:"favorite"`
	Finished *bool     `json:"finished"`
}

func (a *app) editBook(w http.ResponseWriter, r *http.Request, l *library) {
	var p bookPatch
	if !decode(w, r, &p) {
		return
	}
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if p.Title != nil {
		if t := cleanText(*p.Title, 300); t != "" {
			b.Title = t
		}
	}
	if p.Author != nil {
		b.Author = cleanText(*p.Author, 300)
	}
	if p.Folder != nil {
		if !folderExists(l, *p.Folder) {
			jsonErr(w, http.StatusUnprocessableEntity, "That folder is not on the shelf any more.")
			return
		}
		b.FolderID = *p.Folder
	}
	if p.Tags != nil {
		b.Tags = cleanTags(*p.Tags)
	}
	if p.Favorite != nil {
		b.Favorite = *p.Favorite
	}
	if p.Finished != nil {
		b.Finished = *p.Finished
	}
	if err := l.save(b); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summarize(b, Position{}, false))
}

func folderExists(l *library, id string) bool {
	if id == "" {
		return true
	}
	fs, err := l.folders()
	if err != nil {
		return false
	}
	for _, f := range fs {
		if f.ID == id {
			return true
		}
	}
	return false
}

type batchRequest struct {
	IDs    []string `json:"ids"`
	Action string   `json:"action"`
	Value  bool     `json:"value"`
	Folder string   `json:"folder"`
	Tag    string   `json:"tag"`
}

// batch applies one action to several books: favourites, folder, tags,
// finished, moving to Recently deleted, restoring, or deleting for good.
func (a *app) batch(w http.ResponseWriter, r *http.Request, l *library) {
	var req batchRequest
	if !decode(w, r, &req) {
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > 1000 {
		jsonErr(w, http.StatusBadRequest, "Choose between 1 and 1000 books.")
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	tag := cleanTag(req.Tag)
	if req.Action == "folder" && !folderExists(l, req.Folder) {
		jsonErr(w, http.StatusUnprocessableEntity, "That folder is not on the shelf any more.")
		return
	}
	changed := 0
	for _, id := range req.IDs {
		b, err := l.load(id)
		if errors.Is(err, errNoID) {
			continue
		}
		if err != nil {
			fail(w, err)
			return
		}
		switch req.Action {
		case "favorite":
			b.Favorite = req.Value
		case "finished":
			b.Finished = req.Value
		case "folder":
			b.FolderID = req.Folder
		case "addTag":
			if tag != "" {
				b.Tags = cleanTags(append(b.Tags, tag))
			}
		case "removeTag":
			b.Tags = removeTag(b.Tags, tag)
		case "trash":
			if b.Deleted == "" {
				b.Deleted = now
			}
		case "restore":
			b.Deleted = ""
		case "delete":
			if err := l.remove(id); err != nil {
				fail(w, err)
				return
			}
			changed++
			continue
		default:
			jsonErr(w, http.StatusBadRequest, "That action is not known.")
			return
		}
		if err := l.save(b); err != nil {
			fail(w, err)
			return
		}
		changed++
	}
	if req.Action == "delete" {
		a.dropPositions(l, req.IDs)
	}
	writeJSON(w, http.StatusOK, map[string]int{"changed": changed})
}

func removeTag(tags []string, tag string) []string {
	out := []string{}
	for _, t := range tags {
		if t != tag {
			out = append(out, t)
		}
	}
	return out
}

// dropPositions forgets the reading place of books that are gone.
func (a *app) dropPositions(l *library, ids []string) {
	pos, err := l.positions()
	if err != nil {
		return
	}
	for _, id := range ids {
		delete(pos, id)
	}
	if err := l.savePositions(pos); err != nil {
		log.Printf("books: positions: %v", err)
	}
}

func (a *app) emptyTrash(w http.ResponseWriter, _ *http.Request, l *library) {
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	var ids []string
	for _, b := range list {
		if b.Deleted != "" {
			if err := l.remove(b.ID); err != nil {
				fail(w, err)
				return
			}
			ids = append(ids, b.ID)
		}
	}
	a.dropPositions(l, ids)
	writeJSON(w, http.StatusOK, map[string]int{"removed": len(ids)})
}

func (a *app) deleteBook(w http.ResponseWriter, r *http.Request, l *library) {
	id := r.PathValue("id")
	if _, err := l.load(id); err != nil {
		fail(w, err)
		return
	}
	if err := l.remove(id); err != nil {
		fail(w, err)
		return
	}
	a.dropPositions(l, []string{id})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// chapter returns one chapter as sanitised markup.
func (a *app) chapter(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	n, err := strconv.Atoi(r.PathValue("n"))
	if err != nil || n < 0 || n >= len(b.Spine) {
		jsonErr(w, http.StatusNotFound, "That chapter is not in this book.")
		return
	}
	zr, files, err := zipFile(l.bookPath(b.ID))
	if err != nil {
		fail(w, err)
		return
	}
	defer zr.Close()
	src, err := readEntry(files, b.Spine[n])
	if err != nil {
		jsonErr(w, http.StatusUnprocessableEntity, "This chapter could not be read.")
		return
	}
	index := make(map[string]int, len(b.Spine))
	for i, p := range b.Spine {
		index[p] = i
	}
	lk := chapterLinks{
		bookID:  b.ID,
		chapter: b.Spine[n],
		index:   index,
		current: n,
		hasEntry: func(name string) bool {
			_, ok := files[name]
			return ok
		},
	}
	out := renderChapter(src, lk)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(out)
}

// resource serves a picture from inside the book (a chapter's image, or the
// cover). Only picture formats are served.
func (a *app) resource(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	name := r.URL.Query().Get("p")
	if strings.HasSuffix(r.URL.Path, "/cover") {
		name = b.Cover
	}
	typ := contentTypeFor(name)
	if name == "" || typ == "" {
		http.NotFound(w, r)
		return
	}
	zr, files, err := zipFile(l.bookPath(b.ID))
	if err != nil {
		fail(w, err)
		return
	}
	defer zr.Close()
	f, ok := files[name]
	if !ok || f.UncompressedSize64 > maxEntry {
		http.NotFound(w, r)
		return
	}
	rc, err := f.Open()
	if err != nil {
		fail(w, err)
		return
	}
	defer rc.Close()
	w.Header().Set("Content-Type", typ)
	_, _ = io.Copy(w, io.LimitReader(rc, maxEntry))
}

func (a *app) download(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	f, err := os.Open(l.bookPath(b.ID))
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/epub+zip")
	w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
	w.Header().Set("Content-Disposition", `attachment; filename="`+fileName(b.Title)+`.epub"`)
	_, _ = io.Copy(w, f)
}

// fileName makes a safe, ASCII-only file name from a title.
func fileName(title string) string {
	var b strings.Builder
	for _, r := range title {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == ' ', r == '-', r == '_':
			b.WriteRune('-')
		}
		if b.Len() >= 60 {
			break
		}
	}
	s := strings.Trim(b.String(), "-")
	if s == "" {
		return "book"
	}
	return s
}

type positionRequest struct {
	Chapter int     `json:"chapter"`
	Ratio   float64 `json:"ratio"`
}

func (a *app) putPosition(w http.ResponseWriter, r *http.Request, l *library) {
	var req positionRequest
	if !decode(w, r, &req) {
		return
	}
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if req.Chapter < 0 || req.Chapter >= len(b.Spine) {
		jsonErr(w, http.StatusUnprocessableEntity, "That chapter is not in this book.")
		return
	}
	pos, err := l.positions()
	if err != nil {
		fail(w, err)
		return
	}
	pos[b.ID] = Position{
		Chapter: req.Chapter,
		Ratio:   min(max(req.Ratio, 0), 1),
		Updated: time.Now().UTC().Format(time.RFC3339),
	}
	if err := l.savePositions(pos); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, pos[b.ID])
}

type bookmarkRequest struct {
	Chapter int    `json:"chapter"`
	Offset  int    `json:"offset"`
	Label   string `json:"label"`
}

func (a *app) addBookmark(w http.ResponseWriter, r *http.Request, l *library) {
	var req bookmarkRequest
	if !decode(w, r, &req) {
		return
	}
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if req.Chapter < 0 || req.Chapter >= len(b.Spine) || req.Offset < 0 {
		jsonErr(w, http.StatusUnprocessableEntity, "That place is not in this book.")
		return
	}
	if len(b.Bookmarks) >= maxBookmarks {
		jsonErr(w, http.StatusUnprocessableEntity, "This book has too many bookmarks. Remove some first.")
		return
	}
	bm := Bookmark{
		ID: web.NewID(), Chapter: req.Chapter, Offset: req.Offset,
		Label: cleanText(req.Label, 200), Created: time.Now().UTC().Format(time.RFC3339),
	}
	b.Bookmarks = append(b.Bookmarks, bm)
	if err := l.save(b); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, bm)
}

func (a *app) deleteBookmark(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	id := r.PathValue("bid")
	out := []Bookmark{}
	for _, bm := range b.Bookmarks {
		if bm.ID != id {
			out = append(out, bm)
		}
	}
	b.Bookmarks = out
	if err := l.save(b); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

var colours = map[string]bool{"yellow": true, "green": true, "blue": true, "red": true}

type highlightSegment struct {
	Chapter int    `json:"chapter"`
	Start   int    `json:"start"`
	End     int    `json:"end"`
	Text    string `json:"text"`
}

type highlightRequest struct {
	Segments []highlightSegment `json:"segments"`
	Color    string             `json:"color"`
	Note     string             `json:"note"`
}

// addHighlight stores a selection. One selection that crosses several
// elements arrives as several segments; they share a group, so removing one
// removes the whole selection.
func (a *app) addHighlight(w http.ResponseWriter, r *http.Request, l *library) {
	var req highlightRequest
	if !decode(w, r, &req) {
		return
	}
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if !colours[req.Color] || len(req.Segments) == 0 || len(req.Segments) > 200 {
		jsonErr(w, http.StatusUnprocessableEntity, "That highlight could not be saved.")
		return
	}
	if len(b.Highlights)+len(req.Segments) > maxHighlight {
		jsonErr(w, http.StatusUnprocessableEntity, "This book has too many highlights. Remove some first.")
		return
	}
	group := web.NewID()
	now := time.Now().UTC().Format(time.RFC3339)
	created := []Highlight{}
	for _, s := range req.Segments {
		if s.Chapter < 0 || s.Chapter >= len(b.Spine) || s.Start < 0 || s.End <= s.Start {
			jsonErr(w, http.StatusUnprocessableEntity, "That selection is not in this book.")
			return
		}
		h := Highlight{
			ID: web.NewID(), Group: group, Chapter: s.Chapter, Start: s.Start, End: s.End,
			Text: cleanText(s.Text, 2000), Color: req.Color, Note: cleanText(req.Note, 1000), Created: now,
		}
		created = append(created, h)
	}
	b.Highlights = append(b.Highlights, created...)
	if err := l.save(b); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, created)
}

type highlightPatch struct {
	Note  *string `json:"note"`
	Color *string `json:"color"`
}

// editHighlight changes the note or colour of a whole selection.
func (a *app) editHighlight(w http.ResponseWriter, r *http.Request, l *library) {
	var p highlightPatch
	if !decode(w, r, &p) {
		return
	}
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if p.Color != nil && !colours[*p.Color] {
		jsonErr(w, http.StatusUnprocessableEntity, "That colour is not one of the four.")
		return
	}
	group, ok := groupOf(b, r.PathValue("hid"))
	if !ok {
		jsonErr(w, http.StatusNotFound, "That highlight is not in this book.")
		return
	}
	for i := range b.Highlights {
		if b.Highlights[i].Group != group {
			continue
		}
		if p.Note != nil {
			b.Highlights[i].Note = cleanText(*p.Note, 1000)
		}
		if p.Color != nil {
			b.Highlights[i].Color = *p.Color
		}
	}
	if err := l.save(b); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) deleteHighlight(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	group, ok := groupOf(b, r.PathValue("hid"))
	if !ok {
		jsonErr(w, http.StatusNotFound, "That highlight is not in this book.")
		return
	}
	out := []Highlight{}
	for _, h := range b.Highlights {
		if h.Group != group {
			out = append(out, h)
		}
	}
	b.Highlights = out
	if err := l.save(b); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func groupOf(b *book, id string) (string, bool) {
	for _, h := range b.Highlights {
		if h.ID == id {
			return h.Group, true
		}
	}
	return "", false
}

type folderRequest struct {
	Name string `json:"name"`
}

func (a *app) addFolder(w http.ResponseWriter, r *http.Request, l *library) {
	var req folderRequest
	if !decode(w, r, &req) {
		return
	}
	name := cleanText(req.Name, 60)
	fs, err := l.folders()
	if err != nil {
		fail(w, err)
		return
	}
	if name == "" || len(fs) >= maxFolders {
		jsonErr(w, http.StatusUnprocessableEntity, "Give the folder a name.")
		return
	}
	f := folder{ID: web.NewID(), Name: name, Created: time.Now().UTC().Format(time.RFC3339)}
	fs = append(fs, f)
	if err := l.saveFolders(fs); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (a *app) renameFolder(w http.ResponseWriter, r *http.Request, l *library) {
	var req folderRequest
	if !decode(w, r, &req) {
		return
	}
	name := cleanText(req.Name, 60)
	fs, err := l.folders()
	if err != nil {
		fail(w, err)
		return
	}
	if name == "" {
		jsonErr(w, http.StatusUnprocessableEntity, "Give the folder a name.")
		return
	}
	id := r.PathValue("id")
	found := false
	for i := range fs {
		if fs[i].ID == id {
			fs[i].Name = name
			found = true
		}
	}
	if !found {
		jsonErr(w, http.StatusNotFound, "That folder is not on the shelf any more.")
		return
	}
	if err := l.saveFolders(fs); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// deleteFolder removes a folder. Its books stay on the shelf, outside any folder.
func (a *app) deleteFolder(w http.ResponseWriter, r *http.Request, l *library) {
	id := r.PathValue("id")
	fs, err := l.folders()
	if err != nil {
		fail(w, err)
		return
	}
	out := []folder{}
	for _, f := range fs {
		if f.ID != id {
			out = append(out, f)
		}
	}
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	for _, b := range list {
		if b.FolderID == id {
			b.FolderID = ""
			if err := l.save(b); err != nil {
				fail(w, err)
				return
			}
		}
	}
	if err := l.saveFolders(out); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type tagRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// renameTag renames a tag on every book. Renaming onto an existing tag merges them.
func (a *app) renameTag(w http.ResponseWriter, r *http.Request, l *library) {
	var req tagRequest
	if !decode(w, r, &req) {
		return
	}
	from, to := cleanTag(req.From), cleanTag(req.To)
	if from == "" || to == "" {
		jsonErr(w, http.StatusUnprocessableEntity, "Give the tag a name.")
		return
	}
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	for _, b := range list {
		if !contains(b.Tags, from) {
			continue
		}
		var next []string
		for _, t := range b.Tags {
			if t == from {
				next = append(next, to)
			} else {
				next = append(next, t)
			}
		}
		b.Tags = cleanTags(next)
		if err := l.save(b); err != nil {
			fail(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *app) deleteTag(w http.ResponseWriter, r *http.Request, l *library) {
	tag := cleanTag(r.PathValue("name"))
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	for _, b := range list {
		if !contains(b.Tags, tag) {
			continue
		}
		b.Tags = removeTag(b.Tags, tag)
		if err := l.save(b); err != nil {
			fail(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}
