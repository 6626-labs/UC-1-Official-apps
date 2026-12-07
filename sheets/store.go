package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Limits. A workbook is stored as one gzipped JSON snapshot plus an
// append-only journal of small patches; the browser compacts the journal
// into a new snapshot when it grows.
const (
	maxSnapshot     = 64 << 20  // compressed snapshot
	maxPart         = 4 << 20   // one upload request (the proxy caps bodies at 8 MB)
	maxPatch        = 1 << 20   // one autosave patch
	maxJournal      = 16 << 20  // then the browser must send a snapshot
	maxThumb        = 128 << 10 // PNG preview for the library
	maxBooks        = 2000
	maxFolders      = 200
	maxName         = 120
	maxAutoVersions = 20
	maxNamedVersion = 30
	autoEvery       = 15 * time.Minute
	keepDeleted     = 30 * 24 * time.Hour
	indexFormat     = 1
)

var (
	errNotFound = errors.New("not found")
	errConflict = errors.New("changed elsewhere")
	errTooLarge = errors.New("too large")
	errBadInput = errors.New("bad input")
	errCompact  = errors.New("journal full")
	errFull     = errors.New("limit reached")
)

// Book is a workbook's entry in the index.
type Book struct {
	ID       string     `json:"id"`
	Name     string     `json:"name"`
	Folder   string     `json:"folder,omitempty"`
	Created  time.Time  `json:"created"`
	Updated  time.Time  `json:"updated"`
	Size     int64      `json:"size"`
	Rev      int64      `json:"rev"`     // last patch number
	Gen      int64      `json:"gen"`     // bumped when a version is restored
	SnapRev  int64      `json:"snapRev"` // patches up to here are in the snapshot
	Snap     string     `json:"snap,omitempty"`
	Journal  int64      `json:"journal"` // journal bytes
	Thumb    bool       `json:"thumb,omitempty"`
	Deleted  *time.Time `json:"deleted,omitempty"`
	Versions []Version  `json:"versions,omitempty"`
}

// Version is a saved copy of a workbook (snapshot plus journal).
type Version struct {
	ID      string    `json:"id"`
	Name    string    `json:"name,omitempty"` // empty for automatic versions
	Created time.Time `json:"created"`
	Size    int64     `json:"size"`
	SnapRev int64     `json:"snapRev"`
	HasSnap bool      `json:"hasSnap"`
}

// Folder groups workbooks in the library (one level).
type Folder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type index struct {
	Format  int      `json:"format"`
	Folders []Folder `json:"folders"`
	Books   []*Book  `json:"books"`
}

// lib is one person's library: books/<id>/ holds snap-<rev>.gz,
// journal.ndjson, thumb.png and versions/.
type lib struct {
	mu      sync.Mutex
	dir     string
	idx     index
	uploads map[string]*upload
	now     func() time.Time
}

type upload struct {
	book     string
	next     int
	parts    int
	size     int64
	rev, gen int64
	started  time.Time
}

// store maps people to their libraries.
type store struct {
	mu   sync.Mutex
	dir  string
	libs map[string]*lib
	now  func() time.Time
}

func openStore(dir string) (*store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "users"), 0o700); err != nil {
		return nil, err
	}
	return &store{dir: dir, libs: map[string]*lib{}, now: time.Now}, nil
}

// userKey turns the platform user id into a directory name.
func userKey(user string) string {
	if user == "" {
		user = "owner"
	}
	sum := sha256.Sum256([]byte(user))
	return hex.EncodeToString(sum[:10])
}

func (s *store) lib(user string) (*lib, error) {
	key := userKey(user)
	s.mu.Lock()
	defer s.mu.Unlock()
	if l, ok := s.libs[key]; ok {
		return l, nil
	}
	l := &lib{dir: filepath.Join(s.dir, "users", key), uploads: map[string]*upload{}, now: s.now}
	if err := l.load(); err != nil {
		return nil, err
	}
	s.libs[key] = l
	return l, nil
}

func (l *lib) load() error {
	if err := os.MkdirAll(filepath.Join(l.dir, "books"), 0o700); err != nil {
		return err
	}
	l.idx = index{Format: indexFormat}
	raw, err := os.ReadFile(filepath.Join(l.dir, "index.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &l.idx); err != nil {
			return fmt.Errorf("index: %w", err)
		}
		if l.idx.Format > indexFormat {
			return fmt.Errorf("index format %d is newer than this app", l.idx.Format)
		}
	}
	l.idx.Format = indexFormat
	l.idx.Books = slices.DeleteFunc(l.idx.Books, func(b *Book) bool { return b == nil || !validID(b.ID) })
	// Clean up what an interrupted write left behind: temporary files and
	// half-uploaded snapshot parts.
	entries, _ := os.ReadDir(filepath.Join(l.dir, "books"))
	known := map[string]*Book{}
	for _, b := range l.idx.Books {
		known[b.ID] = b
	}
	for _, e := range entries {
		dir := filepath.Join(l.dir, "books", e.Name())
		b := known[e.Name()]
		if b == nil {
			// A book whose creation never reached the index.
			_ = os.RemoveAll(dir)
			continue
		}
		files, _ := os.ReadDir(dir)
		for _, f := range files {
			n := f.Name()
			if strings.HasSuffix(n, ".tmp") || strings.HasSuffix(n, ".part") ||
				(strings.HasPrefix(n, "snap-") && n != b.Snap) {
				_ = os.Remove(filepath.Join(dir, n))
			}
		}
	}
	_ = os.Remove(filepath.Join(l.dir, "index.json.tmp"))
	return nil
}

func (l *lib) save() error {
	raw, err := json.Marshal(l.idx)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "index.json"), raw, 0o600)
}

func validID(id string) bool {
	if len(id) < 8 || len(id) > 32 {
		return false
	}
	for _, r := range id {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func cleanName(name, fallback string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		name = fallback
	}
	if !utf8.ValidString(name) || strings.ContainsAny(name, "\x00/\\") {
		return "", errBadInput
	}
	if utf8.RuneCountInString(name) > maxName {
		return "", errTooLarge
	}
	return name, nil
}

func (l *lib) bookDir(id string) string { return filepath.Join(l.dir, "books", id) }

func (l *lib) find(id string) (*Book, error) {
	if !validID(id) {
		return nil, errNotFound
	}
	for _, b := range l.idx.Books {
		if b.ID == id {
			return b, nil
		}
	}
	return nil, errNotFound
}

func (l *lib) live(id string) (*Book, error) {
	b, err := l.find(id)
	if err == nil && b.Deleted != nil {
		return nil, errNotFound
	}
	return b, err
}

func (l *lib) folderExists(id string) bool {
	for _, f := range l.idx.Folders {
		if f.ID == id {
			return true
		}
	}
	return false
}

// Library is what the library page shows.
type Library struct {
	Folders []Folder `json:"folders"`
	Books   []Book   `json:"books"`
	Deleted []Book   `json:"deleted"`
}

func (l *lib) list() Library {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.purgeOld()
	out := Library{Folders: slices.Clone(l.idx.Folders), Books: []Book{}, Deleted: []Book{}}
	for _, b := range l.idx.Books {
		c := *b
		c.Versions = nil
		if b.Deleted != nil {
			out.Deleted = append(out.Deleted, c)
		} else {
			out.Books = append(out.Books, c)
		}
	}
	byUpdated := func(a, b Book) int { return b.Updated.Compare(a.Updated) }
	slices.SortFunc(out.Books, byUpdated)
	slices.SortFunc(out.Deleted, byUpdated)
	if out.Folders == nil {
		out.Folders = []Folder{}
	}
	return out
}

// purgeOld removes books that sat in Recently deleted for 30 days.
func (l *lib) purgeOld() {
	now := l.now()
	changed := false
	l.idx.Books = slices.DeleteFunc(l.idx.Books, func(b *Book) bool {
		if b.Deleted != nil && now.Sub(*b.Deleted) > keepDeleted {
			_ = os.RemoveAll(l.bookDir(b.ID))
			changed = true
			return true
		}
		return false
	})
	if changed {
		_ = l.save()
	}
}

func (l *lib) create(name, folder string) (Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	name, err := cleanName(name, "Untitled workbook")
	if err != nil {
		return Book{}, err
	}
	if folder != "" && !l.folderExists(folder) {
		return Book{}, errNotFound
	}
	if len(l.idx.Books) >= maxBooks {
		return Book{}, errFull
	}
	now := l.now().UTC()
	b := &Book{ID: web.NewID(), Name: name, Folder: folder, Created: now, Updated: now, Gen: 1}
	if err := os.MkdirAll(filepath.Join(l.bookDir(b.ID), "versions"), 0o700); err != nil {
		return Book{}, err
	}
	l.idx.Books = append(l.idx.Books, b)
	if err := l.save(); err != nil {
		l.idx.Books = l.idx.Books[:len(l.idx.Books)-1]
		_ = os.RemoveAll(l.bookDir(b.ID))
		return Book{}, err
	}
	return *b, nil
}

func (l *lib) get(id string) (Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return Book{}, err
	}
	return *b, nil
}

// update changes a book's name or folder.
func (l *lib) update(id string, name, folder *string) (Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return Book{}, err
	}
	oldName, oldFolder := b.Name, b.Folder
	if name != nil {
		n, err := cleanName(*name, "")
		if err != nil || n == "" {
			return Book{}, errBadInput
		}
		b.Name = n
	}
	if folder != nil {
		if *folder != "" && !l.folderExists(*folder) {
			return Book{}, errNotFound
		}
		b.Folder = *folder
	}
	if err := l.save(); err != nil {
		b.Name, b.Folder = oldName, oldFolder
		return Book{}, err
	}
	return *b, nil
}

// trash moves a book to Recently deleted; restore brings it back; purge
// removes it for good.
func (l *lib) trash(id string, deleted bool) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.find(id)
	if err != nil {
		return err
	}
	old := b.Deleted
	if deleted {
		now := l.now().UTC()
		b.Deleted = &now
	} else {
		b.Deleted = nil
		if b.Folder != "" && !l.folderExists(b.Folder) {
			b.Folder = ""
		}
	}
	if err := l.save(); err != nil {
		b.Deleted = old
		return err
	}
	return nil
}

func (l *lib) purge(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.find(id)
	if err != nil || b.Deleted == nil {
		return errNotFound
	}
	l.idx.Books = slices.DeleteFunc(l.idx.Books, func(x *Book) bool { return x == b })
	if err := l.save(); err != nil {
		return err
	}
	return os.RemoveAll(l.bookDir(id))
}

// duplicate copies a book's current state (snapshot, journal, preview).
func (l *lib) duplicate(id, name string) (Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	src, err := l.live(id)
	if err != nil {
		return Book{}, err
	}
	if len(l.idx.Books) >= maxBooks {
		return Book{}, errFull
	}
	name, err = cleanName(name, src.Name+" copy")
	if err != nil {
		return Book{}, err
	}
	now := l.now().UTC()
	b := &Book{ID: web.NewID(), Name: name, Folder: src.Folder, Created: now, Updated: now,
		Rev: src.Rev, Gen: 1, SnapRev: src.SnapRev, Snap: src.Snap, Journal: src.Journal, Thumb: src.Thumb, Size: src.Size}
	dst := l.bookDir(b.ID)
	if err := os.MkdirAll(filepath.Join(dst, "versions"), 0o700); err != nil {
		return Book{}, err
	}
	files := []string{"journal.ndjson", "thumb.png"}
	if src.Snap != "" {
		files = append(files, src.Snap)
	}
	for _, f := range files {
		if err := copyFile(filepath.Join(l.bookDir(src.ID), f), filepath.Join(dst, f)); err != nil && !errors.Is(err, os.ErrNotExist) {
			_ = os.RemoveAll(dst)
			return Book{}, err
		}
	}
	l.idx.Books = append(l.idx.Books, b)
	if err := l.save(); err != nil {
		l.idx.Books = l.idx.Books[:len(l.idx.Books)-1]
		_ = os.RemoveAll(dst)
		return Book{}, err
	}
	return *b, nil
}

// copyFile streams src to dst through a temporary file.
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// ---- folders ---------------------------------------------------------------

func (l *lib) addFolder(name string) (Folder, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	name, err := cleanName(name, "")
	if err != nil || name == "" {
		return Folder{}, errBadInput
	}
	if len(l.idx.Folders) >= maxFolders {
		return Folder{}, errFull
	}
	f := Folder{ID: web.NewID(), Name: name}
	l.idx.Folders = append(l.idx.Folders, f)
	if err := l.save(); err != nil {
		l.idx.Folders = l.idx.Folders[:len(l.idx.Folders)-1]
		return Folder{}, err
	}
	return f, nil
}

func (l *lib) renameFolder(id, name string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	name, err := cleanName(name, "")
	if err != nil || name == "" {
		return errBadInput
	}
	for i := range l.idx.Folders {
		if l.idx.Folders[i].ID == id {
			old := l.idx.Folders[i].Name
			l.idx.Folders[i].Name = name
			if err := l.save(); err != nil {
				l.idx.Folders[i].Name = old
				return err
			}
			return nil
		}
	}
	return errNotFound
}

// deleteFolder removes a folder; its workbooks move to the top level.
func (l *lib) deleteFolder(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.folderExists(id) {
		return errNotFound
	}
	l.idx.Folders = slices.DeleteFunc(l.idx.Folders, func(f Folder) bool { return f.ID == id })
	for _, b := range l.idx.Books {
		if b.Folder == id {
			b.Folder = ""
		}
	}
	return l.save()
}

// ---- content ---------------------------------------------------------------

func (l *lib) check(b *Book, gen, rev int64) error {
	if gen != b.Gen || rev != b.Rev {
		return errConflict
	}
	return nil
}

// appendPatch adds one autosave patch to the journal and returns the new
// revision. The browser sends the revision it is based on; anything else
// means another window changed the workbook.
func (l *lib) appendPatch(id string, gen, rev int64, patch []byte) (Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return Book{}, err
	}
	if err := l.check(b, gen, rev); err != nil {
		return *b, err
	}
	if len(patch) > maxPatch || !json.Valid(patch) {
		return Book{}, errBadInput
	}
	line := fmt.Appendf(nil, `{"rev":%d,"p":`, rev+1)
	line = append(line, bytes.TrimSpace(patch)...)
	line = append(line, "}\n"...)
	if b.Journal+int64(len(line)) > maxJournal {
		return *b, errCompact
	}
	f, err := os.OpenFile(filepath.Join(l.bookDir(id), "journal.ndjson"), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return Book{}, err
	}
	if _, err := f.Write(line); err != nil {
		f.Close()
		return Book{}, err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return Book{}, err
	}
	if err := f.Close(); err != nil {
		return Book{}, err
	}
	b.Rev++
	b.Journal += int64(len(line))
	b.Size += int64(len(line))
	b.Updated = l.now().UTC()
	if err := l.save(); err != nil {
		return Book{}, err
	}
	return *b, nil
}

// putPart receives one piece of a new snapshot. Pieces arrive in order;
// the last one replaces the snapshot and drops the journal lines it covers.
func (l *lib) putPart(id, uploadID string, gen, rev int64, part, parts int, body io.Reader) (Book, bool, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return Book{}, false, err
	}
	if err := l.check(b, gen, rev); err != nil {
		return *b, false, err
	}
	if !validID(uploadID) || parts < 1 || parts > maxSnapshot/maxPart+1 || part < 0 || part >= parts {
		return Book{}, false, errBadInput
	}
	// Forget stale uploads.
	for k, u := range l.uploads {
		if l.now().Sub(u.started) > 10*time.Minute {
			_ = os.Remove(filepath.Join(l.bookDir(u.book), k+".part"))
			delete(l.uploads, k)
		}
	}
	u := l.uploads[uploadID]
	if part == 0 {
		if u != nil {
			return Book{}, false, errBadInput
		}
		if len(l.uploads) >= 8 {
			return Book{}, false, errFull
		}
		u = &upload{book: id, parts: parts, rev: rev, gen: gen, started: l.now()}
		l.uploads[uploadID] = u
	}
	if u == nil || u.book != id || u.next != part || u.parts != parts || u.rev != rev || u.gen != gen {
		return Book{}, false, errBadInput
	}
	partPath := filepath.Join(l.bookDir(id), uploadID+".part")
	fail := func(err error) (Book, bool, error) {
		delete(l.uploads, uploadID)
		_ = os.Remove(partPath)
		return Book{}, false, err
	}
	f, err := os.OpenFile(partPath, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return fail(err)
	}
	n, err := io.Copy(f, io.LimitReader(body, maxPart+1))
	if err != nil {
		f.Close()
		return fail(err)
	}
	if n > maxPart || u.size+n > maxSnapshot {
		f.Close()
		return fail(errTooLarge)
	}
	u.size += n
	u.next++
	if u.next < u.parts {
		if err := f.Close(); err != nil {
			return fail(err)
		}
		return *b, false, nil
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return fail(err)
	}
	f.Close()
	delete(l.uploads, uploadID)
	if err := checkGzip(partPath); err != nil {
		_ = os.Remove(partPath)
		return Book{}, false, err
	}
	name := fmt.Sprintf("snap-%d.gz", rev)
	if name == b.Snap {
		// Same revision snapshotted twice: keep the name unique.
		name = fmt.Sprintf("snap-%d-%s.gz", rev, uploadID[:6])
	}
	dir := l.bookDir(id)
	if err := os.Rename(partPath, filepath.Join(dir, name)); err != nil {
		_ = os.Remove(partPath)
		return Book{}, false, err
	}
	syncDir(dir)
	// Keep only journal lines newer than the snapshot. The index still
	// points at the old snapshot until it is saved below, and both states
	// are consistent: patches carry their revision and the browser skips
	// those already in the snapshot.
	journal, err := l.trimJournal(id, rev)
	if err != nil {
		_ = os.Remove(filepath.Join(dir, name))
		return Book{}, false, err
	}
	old := b.Snap
	b.Snap, b.SnapRev, b.Journal = name, rev, journal
	b.Size = u.size + journal
	b.Updated = l.now().UTC()
	if err := l.save(); err != nil {
		return Book{}, false, err
	}
	if old != "" && old != name {
		_ = os.Remove(filepath.Join(dir, old))
	}
	return *b, true, nil
}

func checkGzip(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	head := make([]byte, 2)
	if _, err := io.ReadFull(f, head); err != nil || head[0] != 0x1f || head[1] != 0x8b {
		return errBadInput
	}
	return nil
}

func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
}

// trimJournal rewrites the journal without the lines up to rev.
func (l *lib) trimJournal(id string, rev int64) (int64, error) {
	path := filepath.Join(l.bookDir(id), "journal.ndjson")
	in, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	defer in.Close()
	var keep bytes.Buffer
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 64<<10), maxPatch+256)
	for sc.Scan() {
		var head struct {
			Rev int64 `json:"rev"`
		}
		line := sc.Bytes()
		if json.Unmarshal(line, &head) != nil || head.Rev <= rev {
			continue
		}
		keep.Write(line)
		keep.WriteByte('\n')
	}
	if err := web.AtomicWrite(path, keep.Bytes(), 0o600); err != nil {
		return 0, err
	}
	return int64(keep.Len()), nil
}

func (l *lib) setThumb(id string, png []byte) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return err
	}
	if len(png) > maxThumb || !bytes.HasPrefix(png, []byte("\x89PNG\r\n\x1a\n")) {
		return errBadInput
	}
	if err := web.AtomicWrite(filepath.Join(l.bookDir(id), "thumb.png"), png, 0o600); err != nil {
		return err
	}
	if !b.Thumb {
		b.Thumb = true
		return l.save()
	}
	return nil
}

// open returns a file of a book (snapshot, journal, thumbnail) for
// streaming. The caller closes it.
func (l *lib) open(id, which string) (*os.File, Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return nil, Book{}, err
	}
	var name string
	switch which {
	case "snapshot":
		name = b.Snap
	case "journal":
		name = "journal.ndjson"
	case "thumb":
		name = "thumb.png"
	}
	if name == "" {
		return nil, *b, errNotFound
	}
	f, err := os.Open(filepath.Join(l.bookDir(id), name))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, *b, errNotFound
		}
		return nil, *b, err
	}
	return f, *b, nil
}

// ---- versions --------------------------------------------------------------

// addVersion copies the current snapshot and journal. Automatic versions
// are taken at most every 15 minutes and only the last 20 are kept.
func (l *lib) addVersion(id, name string, auto bool) (*Version, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return nil, err
	}
	return l.addVersionLocked(b, name, auto)
}

func (l *lib) addVersionLocked(b *Book, name string, auto bool) (*Version, error) {
	now := l.now().UTC()
	if auto {
		name = ""
		for _, v := range b.Versions {
			if v.Name == "" && now.Sub(v.Created) < autoEvery {
				return nil, nil
			}
		}
		if b.Rev == 0 {
			return nil, nil
		}
	} else {
		n, err := cleanName(name, "")
		if err != nil || n == "" {
			return nil, errBadInput
		}
		name = n
		named := 0
		for _, v := range b.Versions {
			if v.Name != "" {
				named++
			}
		}
		if named >= maxNamedVersion {
			return nil, errFull
		}
	}
	v := Version{ID: web.NewID(), Name: name, Created: now, SnapRev: b.SnapRev, HasSnap: b.Snap != ""}
	dir := l.bookDir(b.ID)
	vdir := filepath.Join(dir, "versions")
	if err := os.MkdirAll(vdir, 0o700); err != nil {
		return nil, err
	}
	if b.Snap != "" {
		if err := copyFile(filepath.Join(dir, b.Snap), filepath.Join(vdir, v.ID+".gz")); err != nil {
			return nil, err
		}
	}
	if err := copyFile(filepath.Join(dir, "journal.ndjson"), filepath.Join(vdir, v.ID+".ndjson")); err != nil && !errors.Is(err, os.ErrNotExist) {
		_ = os.Remove(filepath.Join(vdir, v.ID+".gz"))
		return nil, err
	}
	v.Size = b.Size
	b.Versions = append(b.Versions, v)
	// Drop the oldest automatic versions beyond the limit.
	autos := 0
	for i := len(b.Versions) - 1; i >= 0; i-- {
		if b.Versions[i].Name != "" {
			continue
		}
		autos++
		if autos > maxAutoVersions {
			l.removeVersionFiles(b.ID, b.Versions[i].ID)
			b.Versions = slices.Delete(b.Versions, i, i+1)
		}
	}
	if err := l.save(); err != nil {
		return nil, err
	}
	return &v, nil
}

func (l *lib) removeVersionFiles(book, vid string) {
	vdir := filepath.Join(l.bookDir(book), "versions")
	_ = os.Remove(filepath.Join(vdir, vid+".gz"))
	_ = os.Remove(filepath.Join(vdir, vid+".ndjson"))
}

func (l *lib) versions(id string) ([]Version, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return nil, err
	}
	out := slices.Clone(b.Versions)
	slices.Reverse(out)
	if out == nil {
		out = []Version{}
	}
	return out, nil
}

func (l *lib) findVersion(b *Book, vid string) (int, error) {
	for i, v := range b.Versions {
		if v.ID == vid {
			return i, nil
		}
	}
	return -1, errNotFound
}

func (l *lib) deleteVersion(id, vid string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return err
	}
	i, err := l.findVersion(b, vid)
	if err != nil {
		return err
	}
	l.removeVersionFiles(id, vid)
	b.Versions = slices.Delete(b.Versions, i, i+1)
	return l.save()
}

func (l *lib) renameVersion(id, vid, name string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return err
	}
	i, err := l.findVersion(b, vid)
	if err != nil {
		return err
	}
	n, err := cleanName(name, "")
	if err != nil || n == "" {
		return errBadInput
	}
	b.Versions[i].Name = n
	return l.save()
}

// restoreVersion makes a version the current state. The current state is
// kept as a version first, so a restore can itself be undone. Open
// windows notice the new generation and reload.
func (l *lib) restoreVersion(id, vid string) (Book, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, err := l.live(id)
	if err != nil {
		return Book{}, err
	}
	i, err := l.findVersion(b, vid)
	if err != nil {
		return Book{}, err
	}
	v := b.Versions[i]
	if _, err := l.addVersionLocked(b, "Before restoring "+v.Created.Format("Jan 2 15:04"), false); err != nil && !errors.Is(err, errFull) {
		return Book{}, err
	}
	dir := l.bookDir(id)
	vdir := filepath.Join(dir, "versions")
	snap := ""
	if v.HasSnap {
		snap = fmt.Sprintf("snap-%d-%s.gz", v.SnapRev, web.NewID()[:6])
		if err := copyFile(filepath.Join(vdir, v.ID+".gz"), filepath.Join(dir, snap)); err != nil {
			return Book{}, err
		}
	}
	if err := copyFile(filepath.Join(vdir, v.ID+".ndjson"), filepath.Join(dir, "journal.ndjson.next")); err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return Book{}, err
		}
		_ = web.AtomicWrite(filepath.Join(dir, "journal.ndjson.next"), nil, 0o600)
	}
	if err := os.Rename(filepath.Join(dir, "journal.ndjson.next"), filepath.Join(dir, "journal.ndjson")); err != nil {
		return Book{}, err
	}
	syncDir(dir)
	// The journal's last revision is the version's revision.
	rev, size := lastRev(filepath.Join(dir, "journal.ndjson"))
	if rev < v.SnapRev {
		rev = v.SnapRev
	}
	old := b.Snap
	b.Snap, b.SnapRev, b.Rev, b.Journal = snap, v.SnapRev, rev, size
	b.Gen++
	b.Size = v.Size
	b.Updated = l.now().UTC()
	if err := l.save(); err != nil {
		return Book{}, err
	}
	if old != "" && old != snap {
		_ = os.Remove(filepath.Join(dir, old))
	}
	return *b, nil
}

func lastRev(path string) (int64, int64) {
	f, err := os.Open(path)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	var rev, size int64
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), maxPatch+256)
	for sc.Scan() {
		size += int64(len(sc.Bytes())) + 1
		var head struct {
			Rev int64 `json:"rev"`
		}
		if json.Unmarshal(sc.Bytes(), &head) == nil && head.Rev > rev {
			rev = head.Rev
		}
	}
	return rev, size
}
