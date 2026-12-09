package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// listing is the library as the page sees it: every record plus its album key.
type listing struct {
	track
	AlbumKey string `json:"albumKey"`
}

// libraryJSON returns the listing, rebuilt only after a change.
// Caller holds l.mu.
func (l *library) libraryJSON() ([]byte, error) {
	if l.cache != nil {
		return l.cache, nil
	}
	out := make([]listing, 0, len(l.tracks))
	for _, t := range l.tracks {
		out = append(out, listing{track: *t, AlbumKey: albumKey(t)})
	}
	data, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	l.cache = data
	return data, nil
}

func (a *app) library(w http.ResponseWriter, _ *http.Request, l *library) {
	l.mu.Lock()
	defer l.mu.Unlock()
	data, err := l.libraryJSON()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The library could not be listed.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}

func (a *app) status(w http.ResponseWriter, _ *http.Request, l *library) {
	free, err := a.store.freeSpace()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The device could not report its free space.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	var used, trashed int64
	songs := 0
	for _, t := range l.tracks {
		used += t.Size
		if t.Deleted != "" {
			trashed += t.Size
		} else {
			songs++
		}
	}
	fits := int64(free) - reserveBytes
	if fits < 0 {
		fits = 0
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"songs": songs, "used": used, "trashed": trashed, "free": fits,
		"reserve": reserveBytes, "playlists": len(l.playlists),
	})
}

// ids reads a list of song or playlist ids and checks each one.
func ids(raw []string) ([]string, error) {
	if len(raw) > maxEntries {
		return nil, errors.New("too many items at once")
	}
	for _, id := range raw {
		if !idRE.MatchString(id) {
			return nil, errNoID
		}
	}
	return raw, nil
}

type idsReq struct {
	IDs []string `json:"ids"`
}

func readIDs(w http.ResponseWriter, r *http.Request) ([]string, bool) {
	var req idsReq
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil {
		jsonErr(w, http.StatusBadRequest, "The request was not understood.")
		return nil, false
	}
	list, err := ids(req.IDs)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, "Some items were not found.")
		return nil, false
	}
	return list, true
}

// trackEdit is the set of details the person can change. A nil field is
// left as it is.
type trackEdit struct {
	Title       *string `json:"title"`
	Artist      *string `json:"artist"`
	AlbumArtist *string `json:"albumArtist"`
	Album       *string `json:"album"`
	Track       *int    `json:"track"`
	Disc        *int    `json:"disc"`
	Year        *int    `json:"year"`
	Genre       *string `json:"genre"`
}

type editReq struct {
	IDs []string  `json:"ids"`
	Set trackEdit `json:"set"`
	Rev int       `json:"rev"` // checked only for a single song
}

// editTracks changes details in the library. The file is never touched.
func (a *app) editTracks(w http.ResponseWriter, r *http.Request, l *library) {
	var req editReq
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil {
		jsonErr(w, http.StatusBadRequest, "The changes were not understood.")
		return
	}
	list, err := ids(req.IDs)
	if err != nil || len(list) == 0 {
		jsonErr(w, http.StatusBadRequest, "No songs were chosen.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(list) == 1 && req.Rev != 0 {
		if t, ok := l.tracks[list[0]]; ok && t.Rev != req.Rev {
			jsonErr(w, http.StatusConflict, errStale.Error())
			return
		}
	}
	for _, id := range list {
		t, ok := l.tracks[id]
		if !ok {
			continue
		}
		s := req.Set
		if s.Title != nil {
			t.Title = cleanText(*s.Title, maxText)
		}
		if s.Artist != nil {
			t.Artist = cleanText(*s.Artist, maxText)
		}
		if s.AlbumArtist != nil {
			t.AlbumArtist = cleanText(*s.AlbumArtist, maxText)
		}
		if s.Album != nil {
			t.Album = cleanText(*s.Album, maxText)
		}
		if s.Track != nil {
			t.Track = clampInt(*s.Track, 0, 9999)
		}
		if s.Disc != nil {
			t.Disc = clampInt(*s.Disc, 0, 99)
		}
		if s.Year != nil {
			t.Year = clampInt(*s.Year, 0, 9999)
		}
		if s.Genre != nil {
			t.Genre = cleanText(*s.Genre, maxText)
		}
		if t.Title == "" {
			t.Title = fileTitle(t.Name)
		}
		if t.Artist == "" {
			t.Artist = "Unknown artist"
		}
		t.Rev++
		if err := l.saveTrack(t); err != nil {
			jsonErr(w, http.StatusInternalServerError, "The changes could not be saved.")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) deleteTracks(w http.ResponseWriter, r *http.Request, l *library) {
	list, ok := readIDs(w, r)
	if !ok {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.setDeleted(list, time.Now()); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The songs could not be moved to Recently deleted.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) restoreTracks(w http.ResponseWriter, r *http.Request, l *library) {
	list, ok := readIDs(w, r)
	if !ok {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.setDeleted(list, time.Time{}); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The songs could not be restored.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// setDeleted marks songs as in Recently deleted, or restores them when when
// is the zero time. Caller holds l.mu.
func (l *library) setDeleted(list []string, when time.Time) error {
	for _, id := range list {
		t, ok := l.tracks[id]
		if !ok {
			continue
		}
		if when.IsZero() {
			t.Deleted = ""
		} else {
			t.Deleted = when.UTC().Format(time.RFC3339)
		}
		t.Rev++
		if err := l.saveTrack(t); err != nil {
			return err
		}
	}
	return nil
}

// emptyTrash removes songs for good. With no ids, it empties Recently deleted.
func (a *app) emptyTrash(w http.ResponseWriter, r *http.Request, l *library) {
	var list []string
	if r.ContentLength != 0 {
		var ok bool
		if list, ok = readIDs(w, r); !ok {
			return
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	var sel []string
	for id, t := range l.tracks {
		if t.Deleted == "" {
			continue
		}
		if list == nil || contains(list, id) {
			sel = append(sel, id)
		}
	}
	if err := l.removeLocked(sel); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The songs could not be removed.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func contains(list []string, id string) bool {
	for _, x := range list {
		if x == id {
			return true
		}
	}
	return false
}

// --- playlists --------------------------------------------------------------

func (l *library) playlistList() []*playlist {
	out := make([]*playlist, 0, len(l.playlists))
	for _, p := range l.playlists {
		out = append(out, p)
	}
	return out
}

func (a *app) listPlaylists(w http.ResponseWriter, _ *http.Request, l *library) {
	l.mu.Lock()
	defer l.mu.Unlock()
	writeJSON(w, http.StatusOK, l.playlistList())
}

// cleanPlaylistName trims a name to 1 to 100 printable characters.
func cleanPlaylistName(s string) string {
	return cleanText(s, 100)
}

// nameTaken reports whether another playlist already has the name.
func (l *library) nameTaken(name, except string) bool {
	for _, p := range l.playlists {
		if p.ID != except && strings.EqualFold(p.Name, name) {
			return true
		}
	}
	return false
}

// freeName offers the next free name: "Name 2", "Name 3" and so on.
func (l *library) freeName(name string) string {
	for n := 2; ; n++ {
		cand := name + " " + strconv.Itoa(n)
		if !l.nameTaken(cand, "") {
			return cand
		}
	}
}

func (a *app) createPlaylist(w http.ResponseWriter, r *http.Request, l *library) {
	var req struct {
		Name  string   `json:"name"`
		Items []string `json:"items"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil {
		jsonErr(w, http.StatusBadRequest, "The playlist was not understood.")
		return
	}
	name := cleanPlaylistName(req.Name)
	if name == "" {
		jsonErr(w, http.StatusBadRequest, "Give the playlist a name.")
		return
	}
	list, err := ids(req.Items)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, "Some songs were not found.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.playlists) >= maxPlaylists {
		jsonErr(w, http.StatusConflict, "There are too many playlists. Delete some to add more.")
		return
	}
	if l.nameTaken(name, "") {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error":   "A playlist with this name already exists.",
			"suggest": l.freeName(name),
		})
		return
	}
	p := &playlist{ID: newID(), Name: name, Items: l.existing(list), Created: time.Now().UTC().Format(time.RFC3339), Rev: 1}
	if err := l.savePlaylist(p); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The playlist could not be saved.")
		return
	}
	l.playlists[p.ID] = p
	writeJSON(w, http.StatusCreated, p)
}

// existing keeps only songs that are in the library, up to the cap.
func (l *library) existing(list []string) []string {
	out := make([]string, 0, len(list))
	for _, id := range list {
		if _, ok := l.tracks[id]; ok && len(out) < maxEntries {
			out = append(out, id)
		}
	}
	return out
}

func (a *app) editPlaylist(w http.ResponseWriter, r *http.Request, l *library) {
	id := r.PathValue("id")
	if !idRE.MatchString(id) {
		jsonErr(w, http.StatusNotFound, "No such playlist.")
		return
	}
	var req struct {
		Name  *string   `json:"name"`
		Items *[]string `json:"items"`
		Rev   int       `json:"rev"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil {
		jsonErr(w, http.StatusBadRequest, "The change was not understood.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	p, ok := l.playlists[id]
	if !ok {
		jsonErr(w, http.StatusNotFound, "No such playlist.")
		return
	}
	if req.Rev != 0 && req.Rev != p.Rev {
		jsonErr(w, http.StatusConflict, errStale.Error())
		return
	}
	if req.Name != nil {
		name := cleanPlaylistName(*req.Name)
		if name == "" {
			jsonErr(w, http.StatusBadRequest, "Give the playlist a name.")
			return
		}
		if l.nameTaken(name, id) {
			writeJSON(w, http.StatusConflict, map[string]string{
				"error":   "A playlist with this name already exists.",
				"suggest": l.freeName(name),
			})
			return
		}
		p.Name = name
	}
	if req.Items != nil {
		list, err := ids(*req.Items)
		if err != nil {
			jsonErr(w, http.StatusBadRequest, "Some songs were not found.")
			return
		}
		p.Items = l.existing(list)
	}
	p.Rev++
	if err := l.savePlaylist(p); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The playlist could not be saved.")
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (a *app) deletePlaylist(w http.ResponseWriter, r *http.Request, l *library) {
	id := r.PathValue("id")
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, ok := l.playlists[id]; !ok || !idRE.MatchString(id) {
		jsonErr(w, http.StatusNotFound, "No such playlist.")
		return
	}
	if err := os.Remove(filepath.Join(l.dir, "playlists", id+".json")); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The playlist could not be deleted.")
		return
	}
	delete(l.playlists, id)
	w.WriteHeader(http.StatusNoContent)
}

// --- player -----------------------------------------------------------------

const maxQueue = 20000

func (a *app) getPlayer(w http.ResponseWriter, _ *http.Request, l *library) {
	l.mu.Lock()
	defer l.mu.Unlock()
	writeJSON(w, http.StatusOK, l.pl)
}

// putPlayer saves the queue and place. Unknown songs are dropped and the
// index is kept inside the queue.
func (a *app) putPlayer(w http.ResponseWriter, r *http.Request, l *library) {
	var p player
	if json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&p) != nil {
		jsonErr(w, http.StatusBadRequest, "The player state was not understood.")
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if p.Rev != 0 && p.Rev != l.pl.Rev {
		jsonErr(w, http.StatusConflict, errStale.Error())
		return
	}
	queue := l.existing(clip(p.Queue, maxQueue))
	orig := l.existing(clip(p.Original, maxQueue))
	if len(queue) == 0 {
		queue, orig = nil, nil
	}
	idx := p.Index
	if idx < 0 || idx >= len(queue) {
		idx = 0
	}
	pos := p.Position
	if pos < 0 || pos != pos || pos > 60*60*24*7 {
		pos = 0
	}
	repeat := p.Repeat
	switch repeat {
	case "all", "one":
	default:
		repeat = "off"
	}
	next := player{Queue: queue, Original: orig, Index: idx, Position: pos, Shuffle: p.Shuffle, Repeat: repeat, Rev: l.pl.Rev + 1}
	data, err := json.Marshal(next)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, "The player state could not be saved.")
		return
	}
	if err := web.AtomicWrite(filepath.Join(l.dir, "player.json"), data, 0o600); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The player state could not be saved.")
		return
	}
	l.pl = next
	writeJSON(w, http.StatusOK, next)
}

func clip(list []string, n int) []string {
	if len(list) > n {
		return list[:n]
	}
	return list
}

// --- covers -----------------------------------------------------------------

var jpegStart = []byte{0xff, 0xd8, 0xff}

// putCover stores a cover picture. The browser redraws it as a small JPEG
// first; anything else is refused, so no other format ever reaches the
// device.
func (a *app) putCover(w http.ResponseWriter, r *http.Request, l *library) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxCover+1))
	if err != nil || len(body) > maxCover || len(body) == 0 || !bytes.HasPrefix(body, jpegStart) {
		jsonErr(w, http.StatusUnsupportedMediaType, "The cover must be a small JPEG picture.")
		return
	}
	sum := sha256Hex(body)
	path := filepath.Join(l.dir, "covers", sum+".jpg")
	if _, err := os.Stat(path); err != nil {
		if err := web.AtomicWrite(path, body, 0o600); err != nil {
			jsonErr(w, http.StatusInternalServerError, "The cover could not be saved.")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"hash": sum})
}

func (a *app) cover(w http.ResponseWriter, r *http.Request, l *library) {
	hash := r.PathValue("hash")
	if !hashRE.MatchString(hash) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	http.ServeFile(w, r, filepath.Join(l.dir, "covers", hash+".jpg"))
}

