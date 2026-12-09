package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// mediaHeaders is the policy for song bytes. A file that is really HTML or
// SVG is served as the type it was sniffed as, with nothing it could run.
func mediaHeaders(w http.ResponseWriter) {
	web.Headers(w, "default-src 'none'; sandbox")
	// Stream, do not spool: nginx would otherwise keep a copy on disk.
	w.Header().Set("X-Accel-Buffering", "no")
}

// media plays one song. Range requests let the browser seek without the
// whole file being read.
func (a *app) media(w http.ResponseWriter, r *http.Request, l *library) {
	t, path, ok := l.playable(r.PathValue("id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	mediaHeaders(w)
	w.Header().Set("Content-Type", t.Mime)
	http.ServeContent(w, r, t.Name, st.ModTime(), f)
}

// playable returns a live song and its file.
func (l *library) playable(id string) (*track, string, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !idRE.MatchString(id) {
		return nil, "", false
	}
	t, ok := l.tracks[id]
	if !ok || t.Deleted != "" {
		return nil, "", false
	}
	return t, filepath.Join(l.dir, "media", id), true
}

// attachment names a download in a way every browser understands.
func attachment(name string) string {
	return mime.FormatMediaType("attachment", map[string]string{"filename": name})
}

func (a *app) download(w http.ResponseWriter, r *http.Request, l *library) {
	t, path, ok := l.playable(r.PathValue("id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, _ := f.Stat()
	mediaHeaders(w)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", attachment(t.Name))
	http.ServeContent(w, r, t.Name, st.ModTime(), f)
}

// zipAlbum streams one album as a ZIP. Songs are stored, not recompressed,
// and nothing is written to a temporary file.
func (a *app) zipAlbum(w http.ResponseWriter, r *http.Request, l *library) {
	key := r.URL.Query().Get("album")
	pl := r.URL.Query().Get("playlist")
	l.mu.Lock()
	var list []*track
	var title string
	switch {
	case pl != "":
		p, ok := l.playlists[pl]
		if !idRE.MatchString(pl) || !ok {
			l.mu.Unlock()
			http.NotFound(w, r)
			return
		}
		title = p.Name
		for _, id := range p.Items {
			if t, ok := l.tracks[id]; ok && t.Deleted == "" {
				list = append(list, t)
			}
		}
	case key != "":
		for _, t := range l.tracks {
			if t.Deleted == "" && albumKey(t) == key {
				list = append(list, t)
				if title == "" {
					title = t.Album
				}
			}
		}
		sort.Slice(list, func(i, j int) bool {
			if list[i].Disc != list[j].Disc {
				return list[i].Disc < list[j].Disc
			}
			if list[i].Track != list[j].Track {
				return list[i].Track < list[j].Track
			}
			return list[i].Title < list[j].Title
		})
	}
	dir := l.dir
	l.mu.Unlock()
	if len(list) == 0 {
		http.NotFound(w, r)
		return
	}
	if title == "" {
		title = "Music"
	}
	mediaHeaders(w)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", attachment(cleanText(title, 80)+".zip"))
	zw := zip.NewWriter(w)
	used := map[string]bool{}
	for i, t := range list {
		f, err := os.Open(filepath.Join(dir, "media", t.ID))
		if err != nil {
			continue // a song removed meanwhile is skipped
		}
		name := zipName(t, i+1, used)
		hdr := &zip.FileHeader{Name: name, Method: zip.Store, Modified: time.Now()}
		dst, err := zw.CreateHeader(hdr)
		if err == nil {
			_, _ = io.Copy(dst, f)
		}
		f.Close()
		if err != nil {
			return
		}
	}
	_ = zw.Close()
}

// zipName is a clean, unique file name: "01 Title.mp3".
func zipName(t *track, n int, used map[string]bool) string {
	ext := strings.ToLower(filepath.Ext(t.Name))
	if len(ext) > 8 || strings.ContainsAny(ext, `/\`) {
		ext = ""
	}
	base := cleanText(t.Title, 120)
	if base == "" {
		base = fmt.Sprintf("Song %d", n)
	}
	base = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`/\:*?"<>|`, r) {
			return '_'
		}
		return r
	}, base)
	prefix := fmt.Sprintf("%02d ", n)
	if t.Track > 0 {
		prefix = fmt.Sprintf("%02d ", t.Track)
	}
	name := prefix + base + ext
	for k := 2; used[name]; k++ {
		name = fmt.Sprintf("%s%s (%d)%s", prefix, base, k, ext)
	}
	used[name] = true
	return name
}

// exportM3U writes a playlist as M3U8, naming each song by its file name
// only: no folders, no addresses.
func (a *app) exportM3U(w http.ResponseWriter, r *http.Request, l *library) {
	id := r.PathValue("id")
	l.mu.Lock()
	p, ok := l.playlists[id]
	if !idRE.MatchString(id) || !ok {
		l.mu.Unlock()
		jsonErr(w, http.StatusNotFound, "No such playlist.")
		return
	}
	var b strings.Builder
	b.WriteString("#EXTM3U\n")
	for _, sid := range p.Items {
		t, ok := l.tracks[sid]
		if !ok || t.Deleted != "" {
			continue
		}
		fmt.Fprintf(&b, "#EXTINF:%d,%s\n", int(t.Duration), strings.ReplaceAll(t.Artist+" - "+t.Title, "\n", " "))
		b.WriteString(cleanFileName(t.Name) + "\n")
	}
	name := cleanText(p.Name, 80) + ".m3u8"
	l.mu.Unlock()
	mediaHeaders(w)
	w.Header().Set("Content-Type", "audio/x-mpegurl; charset=utf-8")
	w.Header().Set("Content-Disposition", attachment(name))
	_, _ = io.WriteString(w, b.String())
}

const (
	maxM3ULines = 5000
	maxM3UBytes = 256 << 10
)

// parseM3U returns the file names a playlist lists. Addresses, folder paths
// and comments are ignored; only the last name of each line is kept.
func parseM3U(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if len(out) >= maxM3ULines {
			break
		}
		line = strings.TrimSpace(strings.TrimPrefix(line, "\ufeff"))
		if line == "" || strings.HasPrefix(line, "#") || strings.Contains(line, "://") {
			continue
		}
		if name := cleanFileName(line); name != "" {
			out = append(out, name)
		}
	}
	return out
}

// importPlaylist makes a playlist from a pasted or chosen M3U8. Songs are
// matched by file name against the library; unknown names are counted, not
// added.
func (a *app) importPlaylist(w http.ResponseWriter, r *http.Request, l *library) {
	text, err := io.ReadAll(io.LimitReader(r.Body, maxM3UBytes+1))
	if err != nil || len(text) > maxM3UBytes {
		jsonErr(w, http.StatusRequestEntityTooLarge, "This playlist file is too large.")
		return
	}
	name := cleanPlaylistName(r.URL.Query().Get("name"))
	if name == "" {
		name = "Imported playlist"
	}
	wanted := parseM3U(string(text))
	l.mu.Lock()
	defer l.mu.Unlock()
	byName := map[string][]string{}
	for _, t := range l.tracks {
		if t.Deleted == "" {
			key := strings.ToLower(t.Name)
			byName[key] = append(byName[key], t.ID)
		}
	}
	var items []string
	missing := 0
	for _, n := range wanted {
		ids := byName[strings.ToLower(n)]
		if len(ids) == 0 {
			missing++
			continue
		}
		items = append(items, ids[0])
	}
	if len(l.playlists) >= maxPlaylists {
		jsonErr(w, http.StatusConflict, "There are too many playlists. Delete some to add more.")
		return
	}
	if l.nameTaken(name, "") {
		name = l.freeName(name)
	}
	p := &playlist{ID: newID(), Name: name, Items: l.existing(items), Created: time.Now().UTC().Format(time.RFC3339), Rev: 1}
	if err := l.savePlaylist(p); err != nil {
		jsonErr(w, http.StatusInternalServerError, "The playlist could not be saved.")
		return
	}
	l.playlists[p.ID] = p
	writeJSON(w, http.StatusCreated, map[string]any{"playlist": p, "matched": len(p.Items), "missing": missing})
}
