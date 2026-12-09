package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	// reserveBytes stays free on the device, so a full library never stops
	// the system from writing its own files.
	reserveBytes = 1 << 30
	trashDays    = 30
	maxName      = 200
	maxText      = 300
	maxSongs     = 20000
	maxPlaylists = 500
	maxEntries   = 10000
	maxSize      = 1 << 30
	maxCover     = 150 << 10
)

var (
	idRE    = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	hashRE  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	errNoID = errors.New("no such item")
)

// track is one song. The file itself is kept byte for byte in media/<ID>;
// this record holds the details the person can edit.
type track struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"` // original file name, text only
	Mime        string  `json:"mime"`
	Codec       string  `json:"codec,omitempty"`
	Size        int64   `json:"size"`
	SHA256      string  `json:"sha256"`
	Title       string  `json:"title"`
	Artist      string  `json:"artist"`
	AlbumArtist string  `json:"albumArtist"`
	Album       string  `json:"album"`
	Track       int     `json:"track"`
	Disc        int     `json:"disc"`
	Year        int     `json:"year"`
	Genre       string  `json:"genre"`
	Duration    float64 `json:"duration"`
	Cover       string  `json:"cover,omitempty"`
	Added       string  `json:"added"`
	Deleted     string  `json:"deleted,omitempty"`
	Rev         int     `json:"rev"`
}

type playlist struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Items   []string `json:"items"`
	Created string   `json:"created"`
	Rev     int      `json:"rev"`
}

// player is the queue and place, so another computer can carry on.
type player struct {
	Queue    []string `json:"queue"`
	Original []string `json:"original"`
	Index    int      `json:"index"`
	Position float64  `json:"position"`
	Shuffle  bool     `json:"shuffle"`
	Repeat   string   `json:"repeat"` // off, all or one
	Rev      int      `json:"rev"`
}

// library is one person's music. Records are small JSON files, read once
// when the library is first opened, then kept in memory.
type library struct {
	dir       string
	mu        sync.Mutex
	inUse     int       // requests holding this library (guarded by store.mu)
	lastUse   time.Time // when the last request let go (guarded by store.mu)
	tracks    map[string]*track
	playlists map[string]*playlist
	bySHA     map[string]string
	cache     []byte // the library listing as JSON; nil when stale
	pl        player
}

type store struct {
	root string
	mu   sync.Mutex
	libs map[string]*library
}

func openStore(root string) (*store, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	return &store{root: root, libs: map[string]*library{}}, nil
}

// lib returns the library of a person, keyed by their platform user id.
func (s *store) lib(user string) (*library, error) {
	return s.acquire(user, false)
}

// acquire returns the library of a person and, when hold is set, marks it in
// use so it is not released while the request runs. Pair it with release.
func (s *store) acquire(user string, hold bool) (*library, error) {
	sum := sha256.Sum256([]byte(user))
	key := hex.EncodeToString(sum[:12])
	s.mu.Lock()
	defer s.mu.Unlock()
	if l, ok := s.libs[key]; ok {
		if hold {
			l.inUse++
		}
		return l, nil
	}
	l := &library{
		dir:       filepath.Join(s.root, "users", key),
		tracks:    map[string]*track{},
		playlists: map[string]*playlist{},
		bySHA:     map[string]string{},
	}
	for _, d := range []string{"media", "covers", "tracks", "playlists", "uploads"} {
		if err := os.MkdirAll(filepath.Join(l.dir, d), 0o700); err != nil {
			return nil, err
		}
	}
	if err := l.load(); err != nil {
		return nil, err
	}
	l.lastUse = time.Now()
	if hold {
		l.inUse++
	}
	s.libs[key] = l
	return l, nil
}

// release marks a request as finished with its library.
func (s *store) release(l *library) {
	s.mu.Lock()
	defer s.mu.Unlock()
	l.inUse--
	l.lastUse = time.Now()
}

// evictIdle drops libraries nobody has used for idle, so their records stop
// taking memory on the 512 MB device. A library in use is never dropped, and
// the next request reads it back from the device.
func (s *store) evictIdle(now time.Time, idle time.Duration) int {
	s.mu.Lock()
	n := 0
	for key, l := range s.libs {
		if l.inUse == 0 && now.Sub(l.lastUse) > idle {
			delete(s.libs, key)
			n++
		}
	}
	s.mu.Unlock()
	if n > 0 {
		debug.FreeOSMemory()
	}
	return n
}

// readDir returns the JSON files of a folder, skipping anything unreadable.
func readJSONFiles(dir string, visit func(data []byte) bool) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if filepath.Ext(e.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return err
		}
		if !visit(data) {
			log.Printf("skipping unreadable record %s", e.Name())
		}
	}
	return nil
}

func (l *library) load() error {
	err := readJSONFiles(filepath.Join(l.dir, "tracks"), func(data []byte) bool {
		var t track
		if json.Unmarshal(data, &t) != nil || !idRE.MatchString(t.ID) {
			return false
		}
		l.tracks[t.ID] = &t
		if t.SHA256 != "" {
			l.bySHA[t.SHA256] = t.ID
		}
		return true
	})
	if err != nil {
		return err
	}
	err = readJSONFiles(filepath.Join(l.dir, "playlists"), func(data []byte) bool {
		var p playlist
		if json.Unmarshal(data, &p) != nil || !idRE.MatchString(p.ID) {
			return false
		}
		l.playlists[p.ID] = &p
		return true
	})
	if err != nil {
		return err
	}
	if data, err := os.ReadFile(filepath.Join(l.dir, "player.json")); err == nil {
		_ = json.Unmarshal(data, &l.pl)
	}
	return l.purgeExpired(time.Now())
}

// purgeExpired removes tracks that have been in Recently deleted longer than
// trashDays. Runs when the library opens.
func (l *library) purgeExpired(now time.Time) error {
	var expired []string
	for id, t := range l.tracks {
		if t.Deleted == "" {
			continue
		}
		when, err := time.Parse(time.RFC3339, t.Deleted)
		if err == nil && now.Sub(when) > trashDays*24*time.Hour {
			expired = append(expired, id)
		}
	}
	return l.removeLocked(expired)
}

func (l *library) saveTrack(t *track) error {
	data, err := json.Marshal(t)
	if err != nil {
		return err
	}
	l.cache = nil
	return web.AtomicWrite(filepath.Join(l.dir, "tracks", t.ID+".json"), data, 0o600)
}

func (l *library) savePlaylist(p *playlist) error {
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "playlists", p.ID+".json"), data, 0o600)
}

// removeLocked deletes tracks for good: record, original and cover links.
// Caller holds l.mu.
func (l *library) removeLocked(ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	gone := map[string]bool{}
	for _, id := range ids {
		t, ok := l.tracks[id]
		if !ok {
			continue
		}
		for _, p := range []string{
			filepath.Join(l.dir, "media", id),
			filepath.Join(l.dir, "tracks", id+".json"),
		} {
			if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
		if l.bySHA[t.SHA256] == id {
			delete(l.bySHA, t.SHA256)
		}
		delete(l.tracks, id)
		gone[id] = true
	}
	for _, p := range l.playlists {
		kept := p.Items[:0]
		for _, x := range p.Items {
			if !gone[x] {
				kept = append(kept, x)
			}
		}
		if len(kept) != len(p.Items) {
			p.Items = kept
			if err := l.savePlaylist(p); err != nil {
				return err
			}
		}
	}
	l.cache = nil
	return l.removeUnusedCovers()
}

// removeUnusedCovers deletes cover pictures no track refers to.
func (l *library) removeUnusedCovers() error {
	used := map[string]bool{}
	for _, t := range l.tracks {
		if t.Cover != "" {
			used[t.Cover] = true
		}
	}
	entries, err := os.ReadDir(filepath.Join(l.dir, "covers"))
	if err != nil {
		return err
	}
	for _, e := range entries {
		hash := e.Name()[:len(e.Name())-len(filepath.Ext(e.Name()))]
		if !used[hash] {
			os.Remove(filepath.Join(l.dir, "covers", e.Name()))
		}
	}
	return nil
}

// cleanText keeps printable text only and limits its length.
func cleanText(s string, max int) string {
	var b strings.Builder
	for _, r := range strings.ToValidUTF8(s, "_") {
		if r < 0x20 || r == 0x7f || badRune(r) {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if len(out) > max {
		out = strings.ToValidUTF8(out[:max], "")
	}
	return out
}

// badRune marks bidirectional overrides and zero-width marks, which can
// disguise a name.
func badRune(r rune) bool {
	switch {
	case r >= 0x202a && r <= 0x202e, r >= 0x2066 && r <= 0x2069, r == 0xfeff:
		return true
	}
	return false
}

// cleanFileName keeps only the last path element, as text.
func cleanFileName(n string) string {
	if i := strings.LastIndexAny(n, `/\`); i >= 0 {
		n = n[i+1:]
	}
	n = cleanText(n, maxName)
	if n == "" || n == "." || n == ".." {
		return "song"
	}
	return n
}

// freeSpace reports the bytes available to the app on the data volume.
func (s *store) freeSpace() (free uint64, err error) {
	var st syscall.Statfs_t
	if err = syscall.Statfs(s.root, &st); err != nil {
		return 0, err
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}

// albumKey groups songs into albums: album artist (or artist) plus album.
// It is a short stable id, so the browser never builds keys itself.
func albumKey(t *track) string {
	artist := t.AlbumArtist
	if artist == "" {
		artist = t.Artist
	}
	if t.Album == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(strings.ToLower(artist) + "\x00" + strings.ToLower(t.Album)))
	return hex.EncodeToString(sum[:8])
}

// hashFile returns the SHA-256 of a file, streamed.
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

// newID returns a random id of 16 URL-safe characters.
func newID() string { return web.NewID() }
