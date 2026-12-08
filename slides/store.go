package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Limits. The platform proxy refuses request bodies over 8 MB, so a deck
// (JSON without its media) must fit in one request; media and imports
// arrive in chunks.
const (
	maxDeck        = 6 << 20   // deck.json
	maxThumb       = 512 << 10 // library thumbnail
	maxChunk       = 4 << 20   // one upload chunk
	maxImage       = 16 << 20  // one picture
	maxVideo       = 64 << 20  // one video
	maxDeckMedia   = 320 << 20 // all media of one deck
	maxImport      = 400 << 20 // a .uc1slides archive
	maxDecks       = 2000      // decks per person, trash included
	maxFolders     = 200
	maxAutoVers    = 20  // automatic snapshots kept per deck
	maxNamedVers   = 30  // named snapshots kept per deck
	autoEvery      = 10 * time.Minute
	trashKeep      = 30 * 24 * time.Hour
	maxTitle       = 200
	maxSearchText  = 2000
	libraryFormat  = 1
	mediaGraceTime = time.Hour
)

var (
	errNotFound = errors.New("not found")
	errBadInput = errors.New("bad input")
	errTooBig   = errors.New("too big")
	errConflict = errors.New("conflict")
	errFull     = errors.New("full")
)

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,32}$`)

// mediaTypes are the files a deck may hold, by extension.
var mediaTypes = map[string]string{
	"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "svg": "image/svg+xml",
	"mp4": "video/mp4", "webm": "video/webm", "m4v": "video/mp4", "mov": "video/quicktime",
}

var mediaNameRe = regexp.MustCompile(`^([A-Za-z0-9_-]{8,32})\.([a-z0-9]{2,4})$`)

func validMediaName(name string) (ext string, ok bool) {
	m := mediaNameRe.FindStringSubmatch(name)
	if m == nil {
		return "", false
	}
	if _, ok := mediaTypes[m[2]]; !ok {
		return "", false
	}
	return m[2], true
}

func isVideo(ext string) bool { return strings.HasPrefix(mediaTypes[ext], "video/") }

// Entry is one deck in the library index.
type Entry struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Folder   string `json:"folder"`
	Created  int64  `json:"created"`
	Modified int64  `json:"modified"`
	Rev      int64  `json:"rev"`
	Slides   int    `json:"slides"`
	Size     int64  `json:"size"`
	Deleted  int64  `json:"deleted,omitempty"`
	Thumb    int64  `json:"thumb,omitempty"`
	ThumbExt string `json:"thumbExt,omitempty"`
	Text     string `json:"text,omitempty"`
	LastAuto int64  `json:"lastAuto,omitempty"`
}

// Folder groups decks in the library (one level, like Keynote's).
type Folder struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Created int64  `json:"created"`
}

type library struct {
	Format  int               `json:"format"`
	Folders []Folder          `json:"folders"`
	Decks   map[string]*Entry `json:"decks"`
}

// Version is a saved snapshot of a deck.
type Version struct {
	ID      string `json:"id"`
	Name    string `json:"name,omitempty"`
	Auto    bool   `json:"auto"`
	Created int64  `json:"created"`
	Size    int64  `json:"size"`
	Slides  int    `json:"slides"`
}

// DeckMeta is what the browser tells the device about a deck it saves: the
// device never parses the deck itself.
type DeckMeta struct {
	Title  string `json:"title"`
	Slides int    `json:"slides"`
	Text   string `json:"text"`
}

func (m *DeckMeta) clean() {
	m.Title = cleanTitle(m.Title)
	if m.Slides < 0 || m.Slides > 100000 {
		m.Slides = 0
	}
	m.Text = truncate(strings.ToValidUTF8(m.Text, ""), maxSearchText)
}

func cleanTitle(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(s, ""))
	s = strings.TrimSpace(s)
	if s == "" {
		s = "Untitled"
	}
	return truncate(s, maxTitle)
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

// store keeps every person's decks under <dir>/users/<key>/.
type store struct {
	dir string
	mu  sync.Mutex
	now func() time.Time
}

func openStore(dir string) (*store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "users"), 0o700); err != nil {
		return nil, err
	}
	s := &store{dir: dir, now: time.Now}
	s.cleanup()
	return s, nil
}

// cleanup removes what an interrupted write or upload left behind.
func (s *store) cleanup() {
	_ = filepath.WalkDir(filepath.Join(s.dir, "users"), func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && (strings.HasSuffix(p, ".tmp") || strings.HasSuffix(p, ".part")) {
			_ = os.Remove(p)
		}
		return nil
	})
}

// userKey turns the platform's user id into a directory name.
func userKey(user string) string {
	if user == "" {
		user = "owner"
	}
	sum := sha256.Sum256([]byte(user))
	return hex.EncodeToString(sum[:12])
}

type userStore struct {
	s   *store
	dir string
}

func (s *store) user(user string) *userStore {
	return &userStore{s: s, dir: filepath.Join(s.dir, "users", userKey(user))}
}

func (u *userStore) deckDir(id string) string { return filepath.Join(u.dir, "decks", id) }

func (u *userStore) load() (*library, error) {
	lib := &library{Format: libraryFormat, Decks: map[string]*Entry{}}
	raw, err := os.ReadFile(filepath.Join(u.dir, "library.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return lib, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, lib); err != nil {
		return nil, err
	}
	if lib.Format > libraryFormat {
		return nil, errors.New("library written by a newer version of Slides")
	}
	if lib.Decks == nil {
		lib.Decks = map[string]*Entry{}
	}
	lib.Format = libraryFormat
	return lib, nil
}

func (u *userStore) save(lib *library) error {
	if err := os.MkdirAll(u.dir, 0o700); err != nil {
		return err
	}
	raw, err := json.Marshal(lib)
	if err != nil {
		return err
	}
	return atomicWrite(filepath.Join(u.dir, "library.json"), raw)
}

// atomicWrite is web.AtomicWrite plus a sync of the folder, so the rename
// itself survives a pulled cable.
func atomicWrite(path string, data []byte) error {
	if err := web.AtomicWrite(path, data, 0o600); err != nil {
		return err
	}
	syncDir(filepath.Dir(path))
	return nil
}

func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
}

func (s *store) ms() int64 { return s.now().UnixMilli() }

// Library returns the index after dropping decks deleted more than 30 days
// ago (the app has no background jobs, so this happens when it is looked at).
func (u *userStore) Library() (*library, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	cutoff := u.s.now().Add(-trashKeep).UnixMilli()
	changed := false
	for id, e := range lib.Decks {
		if e.Deleted != 0 && e.Deleted < cutoff {
			delete(lib.Decks, id)
			_ = os.RemoveAll(u.deckDir(id))
			changed = true
		}
	}
	if changed {
		if err := u.save(lib); err != nil {
			return nil, err
		}
	}
	return lib, nil
}

func (u *userStore) entry(lib *library, id string) (*Entry, error) {
	if !idRe.MatchString(id) {
		return nil, errNotFound
	}
	e := lib.Decks[id]
	if e == nil {
		return nil, errNotFound
	}
	return e, nil
}

func validFolder(lib *library, id string) bool {
	if id == "" {
		return true
	}
	for _, f := range lib.Folders {
		if f.ID == id {
			return true
		}
	}
	return false
}

// Create stores a new deck.
func (u *userStore) Create(data []byte, meta DeckMeta, folder string) (*Entry, error) {
	if len(data) > maxDeck {
		return nil, errTooBig
	}
	if !json.Valid(data) || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		return nil, errBadInput
	}
	meta.clean()
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	if len(lib.Decks) >= maxDecks {
		return nil, errFull
	}
	if !validFolder(lib, folder) {
		return nil, errBadInput
	}
	id := web.NewID()
	dir := u.deckDir(id)
	if err := os.MkdirAll(filepath.Join(dir, "media"), 0o700); err != nil {
		return nil, err
	}
	if err := atomicWrite(filepath.Join(dir, "deck.json"), data); err != nil {
		return nil, err
	}
	now := u.s.ms()
	e := &Entry{ID: id, Title: meta.Title, Folder: folder, Created: now, Modified: now, Rev: 1, Slides: meta.Slides, Size: int64(len(data)), Text: meta.Text}
	lib.Decks[id] = e
	if err := u.save(lib); err != nil {
		return nil, err
	}
	return e, nil
}

// Open returns the deck's file and its entry.
func (u *userStore) Open(id string) (*os.File, *Entry, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, nil, err
	}
	f, err := os.Open(filepath.Join(u.deckDir(id), "deck.json"))
	if err != nil {
		return nil, nil, err
	}
	return f, e, nil
}

// Save replaces a deck. rev must be the revision the browser loaded, unless
// force is set; otherwise another window saved in between (errConflict).
func (u *userStore) Save(id string, rev int64, force bool, data []byte, meta DeckMeta) (*Entry, error) {
	if len(data) > maxDeck {
		return nil, errTooBig
	}
	if !json.Valid(data) || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		return nil, errBadInput
	}
	meta.clean()
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	if e.Deleted != 0 {
		return nil, errNotFound
	}
	if !force && rev != e.Rev {
		return nil, errConflict
	}
	dir := u.deckDir(id)
	now := u.s.now()
	// Keep an automatic snapshot of what is being replaced every 10 minutes
	// of editing, so a bad edit can be undone after the page is closed.
	if now.Sub(time.UnixMilli(e.LastAuto)) >= autoEvery {
		if err := u.snapshot(e, "", true); err != nil {
			return nil, err
		}
		e.LastAuto = now.UnixMilli()
	}
	if err := atomicWrite(filepath.Join(dir, "deck.json"), data); err != nil {
		return nil, err
	}
	e.Title, e.Slides, e.Text = meta.Title, meta.Slides, meta.Text
	e.Size = int64(len(data))
	e.Modified = now.UnixMilli()
	e.Rev++
	if err := u.save(lib); err != nil {
		return nil, err
	}
	return e, nil
}

// Update renames a deck or moves it to a folder.
func (u *userStore) Update(id string, title, folder *string) (*Entry, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	if title != nil {
		e.Title = cleanTitle(*title)
	}
	if folder != nil {
		if !validFolder(lib, *folder) {
			return nil, errBadInput
		}
		e.Folder = *folder
	}
	return e, u.save(lib)
}

// Duplicate copies a deck with its media and thumbnail (not its versions).
func (u *userStore) Duplicate(id, title string) (*Entry, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	src, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	if len(lib.Decks) >= maxDecks {
		return nil, errFull
	}
	nid := web.NewID()
	from, to := u.deckDir(id), u.deckDir(nid)
	if err := os.MkdirAll(filepath.Join(to, "media"), 0o700); err != nil {
		return nil, err
	}
	fail := func(err error) (*Entry, error) {
		_ = os.RemoveAll(to)
		return nil, err
	}
	if err := copyFile(filepath.Join(from, "deck.json"), filepath.Join(to, "deck.json")); err != nil {
		return fail(err)
	}
	if src.ThumbExt != "" {
		_ = copyFile(filepath.Join(from, "thumb."+src.ThumbExt), filepath.Join(to, "thumb."+src.ThumbExt))
	}
	ents, _ := os.ReadDir(filepath.Join(from, "media"))
	for _, m := range ents {
		if _, ok := validMediaName(m.Name()); !ok {
			continue
		}
		a, b := filepath.Join(from, "media", m.Name()), filepath.Join(to, "media", m.Name())
		// Media files never change once written, so a hard link is a safe copy.
		if os.Link(a, b) != nil {
			if err := copyFile(a, b); err != nil {
				return fail(err)
			}
		}
	}
	now := u.s.ms()
	if title == "" {
		title = src.Title + " copy"
	}
	e := &Entry{ID: nid, Title: cleanTitle(title), Folder: src.Folder, Created: now, Modified: now, Rev: 1,
		Slides: src.Slides, Size: src.Size, Thumb: src.Thumb, ThumbExt: src.ThumbExt, Text: src.Text}
	lib.Decks[nid] = e
	if err := u.save(lib); err != nil {
		return fail(err)
	}
	return e, nil
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to+".tmp", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(to+".tmp", to)
}

// Trash moves a deck to Recently deleted, or back.
func (u *userStore) Trash(id string, deleted bool) (*Entry, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	if deleted {
		e.Deleted = u.s.ms()
	} else {
		e.Deleted = 0
		if !validFolder(lib, e.Folder) {
			e.Folder = ""
		}
	}
	return e, u.save(lib)
}

// Purge deletes decks for good; only decks already in Recently deleted.
// An empty id empties Recently deleted.
func (u *userStore) Purge(id string) (int, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return 0, err
	}
	var ids []string
	if id == "" {
		for k, e := range lib.Decks {
			if e.Deleted != 0 {
				ids = append(ids, k)
			}
		}
	} else {
		e, err := u.entry(lib, id)
		if err != nil {
			return 0, err
		}
		if e.Deleted == 0 {
			return 0, errBadInput
		}
		ids = []string{id}
	}
	for _, k := range ids {
		delete(lib.Decks, k)
	}
	if err := u.save(lib); err != nil {
		return 0, err
	}
	for _, k := range ids {
		_ = os.RemoveAll(u.deckDir(k))
	}
	return len(ids), nil
}

// ---- folders ---------------------------------------------------------------

func cleanName(s string) (string, bool) {
	if strings.TrimSpace(s) == "" {
		return "", false
	}
	return truncate(cleanTitle(s), 80), true
}

func (u *userStore) NewFolder(name string) (*Folder, error) {
	n, ok := cleanName(name)
	if !ok {
		return nil, errBadInput
	}
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	if len(lib.Folders) >= maxFolders {
		return nil, errFull
	}
	f := Folder{ID: web.NewID(), Name: n, Created: u.s.ms()}
	lib.Folders = append(lib.Folders, f)
	sort.SliceStable(lib.Folders, func(i, j int) bool {
		return strings.ToLower(lib.Folders[i].Name) < strings.ToLower(lib.Folders[j].Name)
	})
	return &f, u.save(lib)
}

func (u *userStore) RenameFolder(id, name string) error {
	n, ok := cleanName(name)
	if !ok {
		return errBadInput
	}
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return err
	}
	for i := range lib.Folders {
		if lib.Folders[i].ID == id {
			lib.Folders[i].Name = n
			return u.save(lib)
		}
	}
	return errNotFound
}

// DeleteFolder removes a folder; its decks move to the top level.
func (u *userStore) DeleteFolder(id string) error {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return err
	}
	out := lib.Folders[:0]
	found := false
	for _, f := range lib.Folders {
		if f.ID == id {
			found = true
			continue
		}
		out = append(out, f)
	}
	if !found {
		return errNotFound
	}
	lib.Folders = out
	for _, e := range lib.Decks {
		if e.Folder == id {
			e.Folder = ""
		}
	}
	return u.save(lib)
}

// ---- thumbnails ------------------------------------------------------------

var thumbTypes = map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}

func (u *userStore) SetThumb(id, ctype string, data []byte) (*Entry, error) {
	ext, ok := thumbTypes[ctype]
	if !ok {
		return nil, errBadInput
	}
	if len(data) > maxThumb {
		return nil, errTooBig
	}
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	dir := u.deckDir(id)
	if err := atomicWrite(filepath.Join(dir, "thumb."+ext), data); err != nil {
		return nil, err
	}
	if e.ThumbExt != "" && e.ThumbExt != ext {
		_ = os.Remove(filepath.Join(dir, "thumb."+e.ThumbExt))
	}
	e.ThumbExt = ext
	e.Thumb = u.s.ms()
	return e, u.save(lib)
}

func (u *userStore) Thumb(id string) (string, string, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return "", "", err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return "", "", err
	}
	if e.ThumbExt == "" {
		return "", "", errNotFound
	}
	return filepath.Join(u.deckDir(id), "thumb."+e.ThumbExt), e.ThumbExt, nil
}

// ---- media -----------------------------------------------------------------

func dirSize(dir string) int64 {
	var n int64
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if info, err := e.Info(); err == nil && !e.IsDir() {
			n += info.Size()
		}
	}
	return n
}

// PutMedia receives one chunk of a media file. Chunks arrive in order;
// the file appears under its name once size bytes have arrived.
func (u *userStore) PutMedia(id, name string, offset, size int64, chunk io.Reader) (bool, error) {
	ext, ok := validMediaName(name)
	if !ok || offset < 0 || size <= 0 {
		return false, errBadInput
	}
	limit := int64(maxImage)
	if isVideo(ext) {
		limit = maxVideo
	}
	if size > limit {
		return false, errTooBig
	}
	u.s.mu.Lock()
	lib, err := u.load()
	if err == nil {
		_, err = u.entry(lib, id)
	}
	u.s.mu.Unlock()
	if err != nil {
		return false, err
	}
	mdir := filepath.Join(u.deckDir(id), "media")
	final := filepath.Join(mdir, name)
	if _, err := os.Stat(final); err == nil {
		return true, nil // already there (media are immutable)
	}
	part := final + ".part"
	if offset == 0 {
		if dirSize(mdir)+size > maxDeckMedia {
			return false, errFull
		}
		_ = os.Remove(part)
	}
	info, err := os.Stat(part)
	have := int64(0)
	if err == nil {
		have = info.Size()
	}
	if have != offset {
		return false, errConflict
	}
	f, err := os.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return false, err
	}
	n, err := io.Copy(f, io.LimitReader(chunk, size-offset+1))
	if err == nil && offset+n > size {
		err = errTooBig
	}
	if err != nil {
		f.Close()
		_ = os.Remove(part)
		return false, err
	}
	if offset+n < size {
		return false, f.Close()
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return false, err
	}
	if err := f.Close(); err != nil {
		return false, err
	}
	if err := os.Rename(part, final); err != nil {
		return false, err
	}
	syncDir(mdir)
	return true, nil
}

func (u *userStore) MediaPath(id, name string) (string, string, error) {
	ext, ok := validMediaName(name)
	if !ok || !idRe.MatchString(id) {
		return "", "", errNotFound
	}
	p := filepath.Join(u.deckDir(id), "media", name)
	if _, err := os.Stat(p); err != nil {
		return "", "", errNotFound
	}
	return p, mediaTypes[ext], nil
}

// gcMedia removes media that neither the deck nor any snapshot mentions
// any more, once they are an hour old (a fresh upload may not be saved yet).
// Called with the lock held.
func (u *userStore) gcMedia(id string) {
	dir := u.deckDir(id)
	ents, _ := os.ReadDir(filepath.Join(dir, "media"))
	var names []string
	cutoff := u.s.now().Add(-mediaGraceTime)
	for _, e := range ents {
		if _, ok := validMediaName(e.Name()); !ok {
			continue
		}
		if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return
	}
	used := map[string]bool{}
	files := []string{filepath.Join(dir, "deck.json")}
	vers, _ := os.ReadDir(filepath.Join(dir, "versions"))
	for _, v := range vers {
		if strings.HasSuffix(v.Name(), ".json") && v.Name() != "versions.json" {
			files = append(files, filepath.Join(dir, "versions", v.Name()))
		}
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			return // be safe: keep everything
		}
		for _, n := range names {
			if !used[n] && bytes.Contains(raw, []byte(n)) {
				used[n] = true
			}
		}
	}
	for _, n := range names {
		if !used[n] {
			_ = os.Remove(filepath.Join(dir, "media", n))
		}
	}
}

// ---- versions --------------------------------------------------------------

func (u *userStore) loadVersions(id string) []Version {
	var vs []Version
	raw, err := os.ReadFile(filepath.Join(u.deckDir(id), "versions", "versions.json"))
	if err == nil {
		_ = json.Unmarshal(raw, &vs)
	}
	return vs
}

func (u *userStore) saveVersions(id string, vs []Version) error {
	raw, err := json.Marshal(vs)
	if err != nil {
		return err
	}
	return atomicWrite(filepath.Join(u.deckDir(id), "versions", "versions.json"), raw)
}

// snapshot copies the current deck.json into the deck's versions and prunes
// old automatic ones. Called with the lock held.
func (u *userStore) snapshot(e *Entry, name string, auto bool) error {
	dir := u.deckDir(e.ID)
	if err := os.MkdirAll(filepath.Join(dir, "versions"), 0o700); err != nil {
		return err
	}
	v := Version{ID: web.NewID(), Name: name, Auto: auto, Created: u.s.ms(), Size: e.Size, Slides: e.Slides}
	if err := copyFile(filepath.Join(dir, "deck.json"), filepath.Join(dir, "versions", v.ID+".json")); err != nil {
		return err
	}
	vs := append(u.loadVersions(e.ID), v)
	var keep []Version
	autos, named := 0, 0
	for i := len(vs) - 1; i >= 0; i-- {
		x := vs[i]
		if (x.Auto && autos >= maxAutoVers) || (!x.Auto && named >= maxNamedVers) {
			_ = os.Remove(filepath.Join(dir, "versions", x.ID+".json"))
			continue
		}
		if x.Auto {
			autos++
		} else {
			named++
		}
		keep = append([]Version{x}, keep...)
	}
	if err := u.saveVersions(e.ID, keep); err != nil {
		return err
	}
	if auto {
		u.gcMedia(e.ID)
	}
	return nil
}

func (u *userStore) Versions(id string) ([]Version, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	if _, err := u.entry(lib, id); err != nil {
		return nil, err
	}
	vs := u.loadVersions(id)
	if vs == nil {
		vs = []Version{}
	}
	return vs, nil
}

func (u *userStore) NamedVersion(id, name string) (*Version, error) {
	n, ok := cleanName(name)
	if !ok {
		return nil, errBadInput
	}
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	if err := u.snapshot(e, n, false); err != nil {
		return nil, err
	}
	vs := u.loadVersions(id)
	return &vs[len(vs)-1], nil
}

func (u *userStore) versionPath(id, vid string) (string, error) {
	if !idRe.MatchString(vid) {
		return "", errNotFound
	}
	for _, v := range u.loadVersions(id) {
		if v.ID == vid {
			return filepath.Join(u.deckDir(id), "versions", vid+".json"), nil
		}
	}
	return "", errNotFound
}

func (u *userStore) OpenVersion(id, vid string) (*os.File, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	if _, err := u.entry(lib, id); err != nil {
		return nil, err
	}
	p, err := u.versionPath(id, vid)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

// RestoreVersion makes a snapshot the current deck, after keeping the
// current one as an automatic snapshot.
func (u *userStore) RestoreVersion(id, vid string) (*Entry, error) {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return nil, err
	}
	e, err := u.entry(lib, id)
	if err != nil {
		return nil, err
	}
	p, err := u.versionPath(id, vid)
	if err != nil {
		return nil, err
	}
	var restored Version
	for _, v := range u.loadVersions(id) {
		if v.ID == vid {
			restored = v
		}
	}
	if err := u.snapshot(e, "", true); err != nil {
		return nil, err
	}
	e.LastAuto = u.s.ms()
	if err := copyFile(p, filepath.Join(u.deckDir(id), "deck.json")); err != nil {
		return nil, err
	}
	e.Size, e.Slides = restored.Size, restored.Slides
	e.Rev++
	e.Modified = u.s.ms()
	return e, u.save(lib)
}

func (u *userStore) DeleteVersion(id, vid string) error {
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	lib, err := u.load()
	if err != nil {
		return err
	}
	if _, err := u.entry(lib, id); err != nil {
		return err
	}
	vs := u.loadVersions(id)
	out := vs[:0]
	found := false
	for _, v := range vs {
		if v.ID == vid {
			found = true
			continue
		}
		out = append(out, v)
	}
	if !found {
		return errNotFound
	}
	if err := u.saveVersions(id, out); err != nil {
		return err
	}
	return os.Remove(filepath.Join(u.deckDir(id), "versions", vid+".json"))
}
