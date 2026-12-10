package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	// reserveBytes stays free on the device so a full library never stops the
	// system from writing its own files.
	reserveBytes = 256 << 20
	trashDays    = 30
	maxBooks     = 5000
	maxBookSize  = 200 << 20
	maxFolders   = 200
	maxTags      = 20
	maxBookmarks = 1000
	maxHighlight = 5000
)

var (
	idRE    = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	errNoID = errors.New("no such book")
	errFull = errors.New("the library is full")
)

// store serialises every change to the library, so the device handles one
// change at a time. Requests are few and small; a single lock is enough.
type store struct {
	root string
	mu   sync.Mutex
}

func openStore(root string) (*store, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	return &store{root: root}, nil
}

// library is one person's shelf: a folder of their own books and records.
// Nothing is kept in memory between requests, so an idle library costs
// nothing.
type library struct {
	dir string
}

func (s *store) lib(user string) (*library, error) {
	sum := sha256.Sum256([]byte(user))
	dir := filepath.Join(s.root, "users", hex.EncodeToString(sum[:16]))
	for _, d := range []string{filepath.Join(dir, "books"), filepath.Join(dir, "uploads")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	return &library{dir: dir}, nil
}

// Position is where the reader stopped: a chapter index and how far down it.
type Position struct {
	Chapter int     `json:"chapter"`
	Ratio   float64 `json:"ratio"`
	Updated string  `json:"updated,omitempty"`
}

// Bookmark marks a place in a chapter by character offset.
type Bookmark struct {
	ID      string `json:"id"`
	Chapter int    `json:"chapter"`
	Offset  int    `json:"offset"`
	Label   string `json:"label"`
	Created string `json:"created"`
}

// Highlight is one run of selected text in a chapter. A selection that
// crosses several elements is stored as several highlights sharing a group.
type Highlight struct {
	ID      string `json:"id"`
	Group   string `json:"group"`
	Chapter int    `json:"chapter"`
	Start   int    `json:"start"`
	End     int    `json:"end"`
	Text    string `json:"text"`
	Color   string `json:"color"`
	Note    string `json:"note,omitempty"`
	Created string `json:"created"`
}

// book is one EPUB. The file is kept byte for byte in books/<ID>.epub; this
// record holds what was read from it, what the person changed and their
// place, marks and notes.
type book struct {
	ID          string      `json:"id"`
	Name        string      `json:"name"` // original file name, text only
	Title       string      `json:"title"`
	Author      string      `json:"author"`
	Language    string      `json:"language,omitempty"`
	Publisher   string      `json:"publisher,omitempty"`
	Published   string      `json:"published,omitempty"`
	Identifier  string      `json:"identifier,omitempty"`
	Description string      `json:"description,omitempty"`
	Size        int64       `json:"size"`
	SHA256      string      `json:"sha256"`
	Cover       string      `json:"cover,omitempty"` // path inside the EPUB
	Spine       []string    `json:"spine,omitempty"`
	TOC         []tocEntry  `json:"toc"`
	FolderID    string      `json:"folder,omitempty"`
	Tags        []string    `json:"tags"`
	Favorite    bool        `json:"favorite"`
	Finished    bool        `json:"finished"`
	Added       string      `json:"added"`
	Opened      string      `json:"opened,omitempty"`
	Bookmarks   []Bookmark  `json:"bookmarks"`
	Highlights  []Highlight `json:"highlights"`
	Deleted     string      `json:"deleted,omitempty"`
}

type folder struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Created string `json:"created"`
}

// prefs are the reader and shelf settings the person chose.
type prefs struct {
	FontSize int    `json:"fontSize"`
	Width    string `json:"width"` // "narrow" or "wide"
	View     string `json:"view"`  // "grid" or "list"
	Sort     string `json:"sort"`  // "title", "author", "added" or "read"
}

func defaultPrefs() prefs {
	return prefs{FontSize: 18, Width: "narrow", View: "grid", Sort: "title"}
}

func (l *library) bookPath(id string) string { return filepath.Join(l.dir, "books", id+".epub") }
func (l *library) recPath(id string) string  { return filepath.Join(l.dir, "books", id+".json") }

// load reads one record. A bad id or a missing record is errNoID.
func (l *library) load(id string) (*book, error) {
	if !idRE.MatchString(id) {
		return nil, errNoID
	}
	data, err := os.ReadFile(l.recPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, errNoID
	}
	if err != nil {
		return nil, err
	}
	var b book
	if err := json.Unmarshal(data, &b); err != nil {
		return nil, err
	}
	if b.Tags == nil {
		b.Tags = []string{}
	}
	if b.Bookmarks == nil {
		b.Bookmarks = []Bookmark{}
	}
	if b.Highlights == nil {
		b.Highlights = []Highlight{}
	}
	return &b, nil
}

func (l *library) save(b *book) error {
	data, err := json.Marshal(b)
	if err != nil {
		return err
	}
	return web.AtomicWrite(l.recPath(b.ID), data, 0o600)
}

// books lists every record on the shelf, trashed ones included.
func (l *library) books() ([]*book, error) {
	ents, err := os.ReadDir(filepath.Join(l.dir, "books"))
	if err != nil {
		return nil, err
	}
	out := []*book{}
	for _, e := range ents {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !idRE.MatchString(id) {
			continue
		}
		b, err := l.load(id)
		if err != nil {
			log.Printf("books: skipping record %s: %v", id, err)
			continue
		}
		out = append(out, b)
	}
	return out, nil
}

// remove deletes a book's file and record. The record goes last, so a
// half-removed book never shows up on the shelf without its file.
func (l *library) remove(id string) error {
	if err := os.Remove(l.bookPath(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.Remove(l.recPath(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// purgeTrash removes books that have waited in Recently deleted for 30 days.
func (l *library) purgeTrash(now time.Time) {
	list, err := l.books()
	if err != nil {
		return
	}
	for _, b := range list {
		if b.Deleted == "" {
			continue
		}
		t, err := time.Parse(time.RFC3339, b.Deleted)
		if err == nil && now.Sub(t) > trashDays*24*time.Hour {
			if err := l.remove(b.ID); err != nil {
				log.Printf("books: purge %s: %v", b.ID, err)
			}
		}
	}
}

func (l *library) folders() ([]folder, error) {
	data, err := os.ReadFile(filepath.Join(l.dir, "folders.json"))
	if errors.Is(err, os.ErrNotExist) {
		return []folder{}, nil
	}
	if err != nil {
		return nil, err
	}
	var fs []folder
	if err := json.Unmarshal(data, &fs); err != nil {
		return nil, err
	}
	return fs, nil
}

func (l *library) saveFolders(fs []folder) error {
	data, err := json.Marshal(fs)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "folders.json"), data, 0o600)
}

// positions holds where the reader stopped in each book. It is a separate
// small file, so saving a place every few seconds does not rewrite records.
func (l *library) positions() (map[string]Position, error) {
	out := map[string]Position{}
	data, err := os.ReadFile(filepath.Join(l.dir, "positions.json"))
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return map[string]Position{}, nil
	}
	return out, nil
}

func (l *library) savePositions(m map[string]Position) error {
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "positions.json"), data, 0o600)
}

func (l *library) prefs() prefs {
	p := defaultPrefs()
	data, err := os.ReadFile(filepath.Join(l.dir, "prefs.json"))
	if err != nil {
		return p
	}
	if json.Unmarshal(data, &p) != nil {
		return defaultPrefs()
	}
	return clampPrefs(p)
}

func (l *library) savePrefs(p prefs) error {
	data, err := json.Marshal(clampPrefs(p))
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "prefs.json"), data, 0o600)
}

func clampPrefs(p prefs) prefs {
	d := defaultPrefs()
	if p.FontSize < 14 || p.FontSize > 26 {
		p.FontSize = d.FontSize
	}
	if p.Width != "narrow" && p.Width != "wide" {
		p.Width = d.Width
	}
	if p.View != "grid" && p.View != "list" {
		p.View = d.View
	}
	switch p.Sort {
	case "title", "author", "added", "read":
	default:
		p.Sort = d.Sort
	}
	return p
}

// freeSpace is the room left on the device's storage, in bytes.
func (s *store) freeSpace() (uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(s.root, &st); err != nil {
		return 0, err
	}
	return st.Bavail * uint64(st.Bsize), nil
}

// cleanText drops control characters, trims the text and caps its length in
// characters. Text from a file or a form is only ever shown as text.
func cleanText(s string, max int) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.IsControl(r) {
			if unicode.IsSpace(r) {
				b.WriteRune(' ')
			}
			continue
		}
		b.WriteRune(r)
	}
	out := strings.Join(strings.Fields(b.String()), " ")
	if utf8.RuneCountInString(out) > max {
		out = string([]rune(out)[:max])
	}
	return out
}

// cleanTag lower-cases a tag so "Fiction" and "fiction" are one tag.
func cleanTag(s string) string {
	return strings.ToLower(cleanText(s, 40))
}

// cleanTags turns a comma-separated list into unique tags.
func cleanTags(list []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range list {
		t := cleanTag(raw)
		if t == "" || seen[t] || len(out) >= maxTags {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}
