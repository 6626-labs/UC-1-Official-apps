package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	// reserveBytes is kept free on the device at all times, so a full
	// library never leaves the system unable to write its own files.
	reserveBytes = 1 << 30
	trashDays    = 30
	maxName      = 200
	maxCaption   = 500
	maxTags      = 20
	maxTag       = 32
	maxCamera    = 64
	maxSize      = 64 << 30
)

var (
	idRE    = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	takenRE = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$`)
	errNoID = errors.New("no such item")
)

// item is one photo or video. The file itself is kept byte for byte in
// media/<ID>; this record holds only what the app adds.
type item struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"` // image, video, or other (stored, not shown)
	Mime      string   `json:"mime,omitempty"`
	Size      int64    `json:"size"`
	Taken     string   `json:"taken"` // local time from the photo, or the file date
	Added     string   `json:"added"`
	SHA256    string   `json:"sha256"`
	Camera    string   `json:"camera,omitempty"`
	Caption   string   `json:"caption,omitempty"`
	Tags      []string `json:"tags,omitempty"`
	Favourite bool     `json:"favourite,omitempty"`
	Thumb     bool     `json:"thumb,omitempty"`
	Deleted   string   `json:"deleted,omitempty"`
}

type album struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Items   []string `json:"items"`
	Created string   `json:"created"`
}

// library is one person's photos. Its records are small JSON files, read
// once when the library is first opened, then kept in memory.
type library struct {
	dir    string
	mu     sync.Mutex
	items  map[string]*item
	bySHA  map[string]string
	albums map[string]*album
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
	sum := sha256.Sum256([]byte(user))
	key := hex.EncodeToString(sum[:12])
	s.mu.Lock()
	defer s.mu.Unlock()
	if l, ok := s.libs[key]; ok {
		return l, nil
	}
	l := &library{
		dir:    filepath.Join(s.root, "users", key),
		items:  map[string]*item{},
		bySHA:  map[string]string{},
		albums: map[string]*album{},
	}
	for _, d := range []string{"media", "thumbs", "items", "albums", "uploads"} {
		if err := os.MkdirAll(filepath.Join(l.dir, d), 0o700); err != nil {
			return nil, err
		}
	}
	if err := l.load(); err != nil {
		return nil, err
	}
	s.libs[key] = l
	return l, nil
}

func (l *library) load() error {
	entries, err := os.ReadDir(filepath.Join(l.dir, "items"))
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(l.dir, "items", e.Name()))
		if err != nil {
			return err
		}
		var it item
		if err := json.Unmarshal(data, &it); err != nil || !idRE.MatchString(it.ID) {
			log.Printf("skipping unreadable record %s", e.Name())
			continue
		}
		l.items[it.ID] = &it
		l.bySHA[it.SHA256] = it.ID
	}
	albums, err := os.ReadDir(filepath.Join(l.dir, "albums"))
	if err != nil {
		return err
	}
	for _, e := range albums {
		data, err := os.ReadFile(filepath.Join(l.dir, "albums", e.Name()))
		if err != nil {
			return err
		}
		var a album
		if err := json.Unmarshal(data, &a); err == nil && idRE.MatchString(a.ID) {
			l.albums[a.ID] = &a
		}
	}
	return l.purgeExpired(time.Now())
}

// purgeExpired removes items that have been in Recently deleted for longer
// than trashDays. Runs when the library opens.
func (l *library) purgeExpired(now time.Time) error {
	var expired []string
	for id, it := range l.items {
		if it.Deleted == "" {
			continue
		}
		t, err := time.Parse(time.RFC3339, it.Deleted)
		if err == nil && now.Sub(t) > trashDays*24*time.Hour {
			expired = append(expired, id)
		}
	}
	return l.removeLocked(expired)
}

func (l *library) save(it *item) error {
	data, err := json.Marshal(it)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "items", it.ID+".json"), data, 0o600)
}

func (l *library) saveAlbum(a *album) error {
	data, err := json.Marshal(a)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "albums", a.ID+".json"), data, 0o600)
}

// removeLocked deletes items for good: records, original and preview.
func (l *library) removeLocked(ids []string) error {
	for _, id := range ids {
		it, ok := l.items[id]
		if !ok {
			continue
		}
		for _, p := range []string{
			filepath.Join(l.dir, "media", id),
			filepath.Join(l.dir, "thumbs", id+".jpg"),
			filepath.Join(l.dir, "items", id+".json"),
		} {
			if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
		if l.bySHA[it.SHA256] == id {
			delete(l.bySHA, it.SHA256)
		}
		delete(l.items, id)
		for _, a := range l.albums {
			a.Items = without(a.Items, id)
			if err := l.saveAlbum(a); err != nil {
				return err
			}
		}
	}
	return nil
}

func without(list []string, id string) []string {
	out := list[:0]
	for _, x := range list {
		if x != id {
			out = append(out, x)
		}
	}
	return out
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

func badRune(r rune) bool {
	switch {
	case r >= 0x202a && r <= 0x202e, r >= 0x2066 && r <= 0x2069, r == 0xfeff:
		return true
	}
	return false
}

func cleanFileName(n string) string {
	if i := strings.LastIndexAny(n, `/\`); i >= 0 {
		n = n[i+1:]
	}
	n = cleanText(n, maxName)
	if n == "" || n == "." || n == ".." {
		return "photo"
	}
	return n
}

func cleanTags(s string) []string {
	var out []string
	seen := map[string]bool{}
	for _, t := range strings.Split(s, ",") {
		t = cleanText(t, maxTag)
		if t == "" || seen[strings.ToLower(t)] {
			continue
		}
		seen[strings.ToLower(t)] = true
		out = append(out, t)
		if len(out) == maxTags {
			break
		}
	}
	return out
}

// freeSpace reports the bytes available to the app on the data volume.
func (s *store) freeSpace() (used, free uint64, err error) {
	var st syscall.Statfs_t
	if err = syscall.Statfs(s.root, &st); err != nil {
		return
	}
	bs := uint64(st.Bsize)
	total := uint64(st.Blocks) * bs
	free = uint64(st.Bavail) * bs
	used = total - uint64(st.Bfree)*bs
	return
}

// usedBy sums the originals and previews of one library.
func (l *library) usedBy() int64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	var n int64
	for _, it := range l.items {
		n += it.Size
	}
	return n
}

// sortedItems returns live items (or trashed ones) newest taken first.
func (l *library) sortedItems(trashed bool) []*item {
	out := make([]*item, 0, len(l.items))
	for _, it := range l.items {
		if (it.Deleted != "") == trashed {
			out = append(out, it)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Taken != out[j].Taken {
			return out[i].Taken > out[j].Taken
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (l *library) cloneItem(id string) (item, bool) {
	it, ok := l.items[id]
	if !ok {
		return item{}, false
	}
	return *it, true
}

// mediaPath returns the file of an item, after checking its id.
func (l *library) mediaPath(id string) (string, error) {
	if !idRE.MatchString(id) {
		return "", errNoID
	}
	if _, ok := l.items[id]; !ok {
		return "", errNoID
	}
	return filepath.Join(l.dir, "media", id), nil
}

func (l *library) thumbPath(id string) string {
	return filepath.Join(l.dir, "thumbs", id+".jpg")
}

// setDeleted moves items to or from Recently deleted.
func (l *library) setDeleted(ids []string, now time.Time) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, id := range ids {
		it, ok := l.items[id]
		if !ok {
			continue
		}
		if now.IsZero() {
			it.Deleted = ""
		} else {
			it.Deleted = now.UTC().Format(time.RFC3339)
		}
		if err := l.save(it); err != nil {
			return err
		}
	}
	return nil
}

func (l *library) purge(ids []string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	var sel []string
	for _, id := range ids {
		if it, ok := l.items[id]; ok && it.Deleted != "" {
			sel = append(sel, id)
		}
	}
	return l.removeLocked(sel)
}

// hashFile returns the SHA-256 of a file, read in full.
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

// fmtSize is a short, plain size for pages.
func fmtSize(n int64) string {
	switch {
	case n < 1000:
		return fmt.Sprintf("%d bytes", n)
	case n < 1000*1000:
		return fmt.Sprintf("%.1f kB", float64(n)/1000)
	case n < 1000*1000*1000:
		return fmt.Sprintf("%.1f MB", float64(n)/1000/1000)
	}
	return fmt.Sprintf("%.1f GB", float64(n)/1000/1000/1000)
}

// newID returns a random id of 16 URL-safe characters.
func newID() string { return web.NewID() }
