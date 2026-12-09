package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// State on the volume, per person:
//
//	users/<hash of user id>/library.json
//	users/<hash>/sqlite/<id>/db.sqlite
//	uploads/<id>.part            partial imports, cleared at start
//	tmp/                         SQLite's temporary files, cleared at start
const (
	libraryFormat = 1
	maxName       = 120
	maxItems      = 2000
	maxFolders    = 200
	keepDeleted   = 30 * 24 * time.Hour
	chunkLimit    = 4 << 20 // one upload request; the platform caps bodies at 8 MB
	spare         = 64 << 20
)

var (
	errConflict = errors.New("conflict")
	errFull     = errors.New("limit reached")
	errNoSpace  = errors.New("not enough free space on this device")
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
)

type item struct {
	ID      string     `json:"id"`
	Kind    string     `json:"kind"` // sqlite
	Name    string     `json:"name"`
	Folder  string     `json:"folder,omitempty"`
	Size    int64      `json:"size"`
	Created time.Time  `json:"created"`
	Opened  time.Time  `json:"opened"`
	Deleted *time.Time `json:"deleted,omitempty"`
}

type folder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type libraryFile struct {
	Format  int      `json:"format"`
	Items   []item   `json:"items"`
	Folders []folder `json:"folders"`
}

// store holds everything on the volume. One lock guards the library files;
// database reads do not take it.
type store struct {
	root   string
	mu     sync.Mutex
	metaMu sync.Mutex
}

func openStore(root string) (*store, error) {
	s := &store{root: root}
	for _, d := range []string{"users", "uploads", "tmp"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o700); err != nil {
			return nil, err
		}
	}
	// Partial uploads and temporary files from before a restart or a power
	// cut are never worth keeping.
	for _, d := range []string{"uploads", "tmp"} {
		ents, _ := os.ReadDir(filepath.Join(root, d))
		for _, e := range ents {
			_ = os.RemoveAll(filepath.Join(root, d, e.Name()))
		}
	}
	return s, nil
}

// userDir is the person's folder. The platform user id is hashed so that
// it never becomes a path.
func (s *store) userDir(user string) string {
	sum := sha256.Sum256([]byte(user))
	return filepath.Join(s.root, "users", hex.EncodeToString(sum[:16]))
}

func (s *store) dbPath(user, id string) (string, error) {
	if !idPattern.MatchString(id) {
		return "", errNotFound
	}
	return filepath.Join(s.userDir(user), "sqlite", id, "db.sqlite"), nil
}

func (s *store) load(user string) (*libraryFile, error) {
	lf := &libraryFile{Format: libraryFormat, Items: []item{}, Folders: []folder{}}
	raw, err := os.ReadFile(filepath.Join(s.userDir(user), "library.json"))
	if errors.Is(err, os.ErrNotExist) {
		return lf, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, lf); err != nil {
		return nil, fmt.Errorf("library.json is damaged: %w", err)
	}
	if lf.Format > libraryFormat {
		return nil, errors.New("this library was written by a newer version of the app")
	}
	if lf.Items == nil {
		lf.Items = []item{}
	}
	if lf.Folders == nil {
		lf.Folders = []folder{}
	}
	return lf, nil
}

func (s *store) save(user string, lf *libraryFile) error {
	dir := s.userDir(user)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	lf.Format = libraryFormat
	raw, err := json.Marshal(lf)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(dir, "library.json"), raw, 0o600)
}

// update runs fn on the person's library under the lock and saves it.
func (s *store) update(user string, fn func(*libraryFile) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	lf, err := s.load(user)
	if err != nil {
		return err
	}
	if err := fn(lf); err != nil {
		return err
	}
	return s.save(user, lf)
}

type libraryRes struct {
	Items   []item   `json:"items"`
	Deleted []item   `json:"deleted"`
	Folders []folder `json:"folders"`
}

// list returns the library, with sizes read from the files, and removes
// what has sat in Recently deleted for 30 days.
func (s *store) list(user string) (*libraryRes, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	lf, err := s.load(user)
	if err != nil {
		return nil, err
	}
	res := &libraryRes{Items: []item{}, Deleted: []item{}, Folders: lf.Folders}
	var kept []item
	changed := false
	for _, it := range lf.Items {
		if it.Deleted != nil && time.Since(*it.Deleted) > keepDeleted {
			_ = os.RemoveAll(filepath.Dir(must(s.dbPath(user, it.ID))))
			changed = true
			continue
		}
		kept = append(kept, it)
		if fi, err := os.Stat(must(s.dbPath(user, it.ID))); err == nil {
			it.Size = fi.Size()
		}
		if it.Deleted != nil {
			res.Deleted = append(res.Deleted, it)
		} else {
			res.Items = append(res.Items, it)
		}
	}
	if changed {
		lf.Items = kept
		if err := s.save(user, lf); err != nil {
			return nil, err
		}
	}
	return res, nil
}

func must(s string, err error) string {
	if err != nil {
		return "/nonexistent"
	}
	return s
}

// cleanName trims a name and refuses an empty or oversized one.
func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", fmt.Errorf("%w: give it a name", errBadInput)
	case utf8.RuneCountInString(name) > maxName:
		return "", fmt.Errorf("%w: the name is too long", errBadInput)
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return "", fmt.Errorf("%w: the name has a control character", errBadInput)
		}
	}
	return name, nil
}

// freeSpace is the room left on the volume.
func (s *store) freeSpace() int64 {
	var st syscall.Statfs_t
	if err := syscall.Statfs(s.root, &st); err != nil {
		return 1 << 62
	}
	return int64(st.Bavail) * int64(st.Bsize)
}

// add puts a database file that is already in place into the library.
func (s *store) add(user, id, name, folderID string) (item, error) {
	var it item
	err := s.update(user, func(lf *libraryFile) error {
		if len(lf.Items) >= maxItems {
			return errFull
		}
		if folderID != "" && !slices.ContainsFunc(lf.Folders, func(f folder) bool { return f.ID == folderID }) {
			folderID = ""
		}
		now := time.Now().UTC()
		it = item{ID: id, Kind: "sqlite", Name: name, Folder: folderID, Created: now, Opened: now}
		lf.Items = append(lf.Items, it)
		return nil
	})
	return it, err
}

// addServer lists a server connection in the library. Its details are in the
// vault, so the library holds only the name and the id.
func (s *store) addServer(user, id, name string) (item, error) {
	var it item
	err := s.update(user, func(lf *libraryFile) error {
		if len(lf.Items) >= maxItems {
			return errFull
		}
		now := time.Now().UTC()
		it = item{ID: id, Kind: "server", Name: name, Created: now, Opened: now}
		lf.Items = append(lf.Items, it)
		return nil
	})
	return it, err
}

// removeItem takes a server connection out of the library at once. Files
// are never removed this way: they go to Recently deleted first.
func (s *store) removeItem(user, id string) error {
	return s.update(user, func(lf *libraryFile) error {
		i := slices.IndexFunc(lf.Items, func(it item) bool { return it.ID == id && it.Kind == "server" })
		if i < 0 {
			return errNotFound
		}
		lf.Items = slices.Delete(lf.Items, i, i+1)
		return nil
	})
}

// create makes a new empty database.
func (s *store) create(user, name, folderID string) (item, error) {
	name, err := cleanName(name)
	if err != nil {
		return item{}, err
	}
	if s.freeSpace() < spare {
		return item{}, errNoSpace
	}
	id := web.NewID()
	path, _ := s.dbPath(user, id)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return item{}, err
	}
	if err := newEmptyDatabase(path); err != nil {
		_ = os.RemoveAll(filepath.Dir(path))
		return item{}, err
	}
	it, err := s.add(user, id, name, folderID)
	if err != nil {
		_ = os.RemoveAll(filepath.Dir(path))
	}
	return it, err
}

// duplicate copies a database file as a new item.
func (s *store) duplicate(user, id string) (item, error) {
	src, err := s.dbPath(user, id)
	if err != nil {
		return item{}, err
	}
	lf, err := s.load(user)
	if err != nil {
		return item{}, err
	}
	i := slices.IndexFunc(lf.Items, func(it item) bool { return it.ID == id && it.Deleted == nil })
	if i < 0 {
		return item{}, errNotFound
	}
	orig := lf.Items[i]
	in, err := os.Open(src)
	if err != nil {
		return item{}, errNotFound
	}
	defer in.Close()
	fi, err := in.Stat()
	if err != nil {
		return item{}, err
	}
	if s.freeSpace() < fi.Size()+spare {
		return item{}, errNoSpace
	}
	nid := web.NewID()
	dst, _ := s.dbPath(user, nid)
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return item{}, err
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return item{}, err
	}
	_, err = io.Copy(out, in)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.RemoveAll(filepath.Dir(dst))
		return item{}, err
	}
	name := orig.Name
	if r := []rune(name); len(r) > maxName-7 {
		name = string(r[:maxName-7])
	}
	it, err := s.add(user, nid, name+" (copy)", orig.Folder)
	if err != nil {
		_ = os.RemoveAll(filepath.Dir(dst))
	}
	return it, err
}

type itemChange struct {
	Name    *string `json:"name"`
	Folder  *string `json:"folder"`
	Deleted *bool   `json:"deleted"`
	Opened  *bool   `json:"opened"`
}

func (s *store) change(user, id string, c itemChange) (item, error) {
	var out item
	err := s.update(user, func(lf *libraryFile) error {
		i := slices.IndexFunc(lf.Items, func(it item) bool { return it.ID == id })
		if i < 0 {
			return errNotFound
		}
		it := &lf.Items[i]
		if it.Kind == "server" && c.Deleted != nil {
			return fmt.Errorf("%w: remove the connection in its settings", errConflict)
		}
		if c.Name != nil {
			n, err := cleanName(*c.Name)
			if err != nil {
				return err
			}
			it.Name = n
		}
		if c.Folder != nil {
			if *c.Folder != "" && !slices.ContainsFunc(lf.Folders, func(f folder) bool { return f.ID == *c.Folder }) {
				return fmt.Errorf("%w: no such folder", errBadInput)
			}
			it.Folder = *c.Folder
		}
		if c.Deleted != nil {
			if *c.Deleted {
				now := time.Now().UTC()
				it.Deleted = &now
			} else {
				it.Deleted = nil
			}
		}
		if c.Opened != nil && *c.Opened {
			it.Opened = time.Now().UTC()
		}
		out = *it
		return nil
	})
	return out, err
}

// purge removes an item that is in Recently deleted for good.
func (s *store) purge(user, id string) error {
	return s.update(user, func(lf *libraryFile) error {
		i := slices.IndexFunc(lf.Items, func(it item) bool { return it.ID == id })
		if i < 0 {
			return errNotFound
		}
		if lf.Items[i].Deleted == nil {
			return fmt.Errorf("%w: move it to Recently deleted first", errConflict)
		}
		lf.Items = slices.Delete(lf.Items, i, i+1)
		if p, err := s.dbPath(user, id); err == nil {
			_ = os.RemoveAll(filepath.Dir(p))
		}
		return nil
	})
}

// owns reports whether the person has this live item.
func (s *store) owns(user, id string) (item, error) {
	lf, err := s.load(user)
	if err != nil {
		return item{}, err
	}
	i := slices.IndexFunc(lf.Items, func(it item) bool { return it.ID == id && it.Deleted == nil })
	if i < 0 {
		return item{}, errNotFound
	}
	return lf.Items[i], nil
}

// ---- folders ----------------------------------------------------------------

func (s *store) addFolder(user, name string) (f folder, err error) {
	name, err = cleanName(name)
	if err != nil {
		return f, err
	}
	err = s.update(user, func(lf *libraryFile) error {
		if len(lf.Folders) >= maxFolders {
			return errFull
		}
		f = folder{ID: web.NewID(), Name: name}
		lf.Folders = append(lf.Folders, f)
		return nil
	})
	return f, err
}

func (s *store) renameFolder(user, id, name string) (f folder, err error) {
	name, err = cleanName(name)
	if err != nil {
		return f, err
	}
	err = s.update(user, func(lf *libraryFile) error {
		i := slices.IndexFunc(lf.Folders, func(f folder) bool { return f.ID == id })
		if i < 0 {
			return errNotFound
		}
		lf.Folders[i].Name = name
		f = lf.Folders[i]
		return nil
	})
	return f, err
}

// removeFolder deletes a folder; what it held goes back to the top level.
func (s *store) removeFolder(user, id string) error {
	return s.update(user, func(lf *libraryFile) error {
		i := slices.IndexFunc(lf.Folders, func(f folder) bool { return f.ID == id })
		if i < 0 {
			return errNotFound
		}
		lf.Folders = slices.Delete(lf.Folders, i, i+1)
		for j := range lf.Items {
			if lf.Items[j].Folder == id {
				lf.Items[j].Folder = ""
			}
		}
		return nil
	})
}

// ---- chunked import ---------------------------------------------------------

type upload struct {
	id       string
	user     string
	name     string
	folder   string
	size     int64
	received int64
	state    string // receiving, checking, done, failed
	err      string
	item     *item
	path     string
	mu       sync.Mutex
	cancel   context.CancelFunc
}

// uploadView is what the page sees of an upload.
type uploadView struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Received int64  `json:"received"`
	State    string `json:"state"`
	Error    string `json:"error,omitempty"`
	Item     *item  `json:"item,omitempty"`
}

type uploads struct {
	s     *store
	mu    sync.Mutex
	m     map[string]*upload
	check chan struct{} // one check at a time keeps the peak memory low
}

func newUploads(s *store) *uploads {
	return &uploads{s: s, m: map[string]*upload{}, check: make(chan struct{}, 1)}
}

const maxUploads = 4

func (u *uploads) start(user, name, folderID string, size int64) (*upload, error) {
	name, err := cleanName(name)
	if err != nil {
		return nil, err
	}
	if size < 100 {
		return nil, fmt.Errorf("%w: this file is too small to be a database", errBadInput)
	}
	if size+spare > u.s.freeSpace() {
		return nil, errNoSpace
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	live := 0
	for _, x := range u.m {
		if x.state == "receiving" || x.state == "checking" {
			live++
		}
	}
	if live >= maxUploads {
		return nil, fmt.Errorf("%w: finish the imports that are running first", errFull)
	}
	id := web.NewID()
	path := filepath.Join(u.s.root, "uploads", id+".part")
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, err
	}
	f.Close()
	up := &upload{id: id, user: user, name: name, folder: folderID, size: size, state: "receiving", path: path}
	u.m[id] = up
	return up, nil
}

func (u *uploads) get(user, id string) (*upload, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	up := u.m[id]
	if up == nil || up.user != user {
		return nil, errNotFound
	}
	return up, nil
}

// chunk appends data at offset, which must be where the last chunk ended.
func (up *upload) chunk(offset int64, r io.Reader) error {
	up.mu.Lock()
	defer up.mu.Unlock()
	if up.state != "receiving" {
		return fmt.Errorf("%w: this import is not receiving", errConflict)
	}
	if offset != up.received {
		return fmt.Errorf("%w: the import expected byte %d", errConflict, up.received)
	}
	f, err := os.OpenFile(up.path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return err
	}
	n, err := io.Copy(f, io.LimitReader(r, up.size-up.received+1))
	if err == nil && up.received+n > up.size {
		err = fmt.Errorf("%w: more data than the file size", errBadInput)
	}
	if err != nil {
		_ = f.Truncate(up.received)
		return err
	}
	up.received += n
	return nil
}

// finish checks the file in the background and, when it is sound, adds it
// to the library. The page polls status.
func (u *uploads) finish(up *upload) error {
	up.mu.Lock()
	defer up.mu.Unlock()
	if up.state != "receiving" || up.received != up.size {
		return fmt.Errorf("%w: the file is not complete", errConflict)
	}
	f, err := os.OpenFile(up.path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	err = f.Sync()
	f.Close()
	if err != nil {
		return err
	}
	up.state = "checking"
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	up.cancel = cancel
	go func() {
		defer cancel()
		u.check <- struct{}{}
		defer func() { <-u.check }()
		cerr := checkImported(ctx, up.path)
		var it item
		if cerr == nil {
			id := web.NewID()
			dst, _ := u.s.dbPath(up.user, id)
			cerr = os.MkdirAll(filepath.Dir(dst), 0o700)
			if cerr == nil {
				cerr = os.Rename(up.path, dst)
			}
			if cerr == nil {
				it, cerr = u.s.add(up.user, id, up.name, up.folder)
				if cerr != nil {
					_ = os.RemoveAll(filepath.Dir(dst))
				}
			}
		}
		up.mu.Lock()
		defer up.mu.Unlock()
		if cerr != nil {
			_ = os.Remove(up.path)
			up.state, up.err = "failed", cerr.Error()
			return
		}
		up.state, up.item = "done", &it
	}()
	return nil
}

// drop forgets an upload and removes its partial file.
func (u *uploads) drop(user, id string) error {
	up, err := u.get(user, id)
	if err != nil {
		return err
	}
	up.mu.Lock()
	if up.cancel != nil {
		up.cancel()
	}
	state := up.state
	up.mu.Unlock()
	if state == "checking" {
		return nil // the check cleans up after itself
	}
	_ = os.Remove(up.path)
	u.mu.Lock()
	delete(u.m, id)
	u.mu.Unlock()
	return nil
}

// status is what the page is told about the upload.
func (up *upload) status() uploadView {
	up.mu.Lock()
	defer up.mu.Unlock()
	return uploadView{ID: up.id, Name: up.name, Size: up.size, Received: up.received, State: up.state, Error: up.err, Item: up.item}
}

// ---- per-database notes: saved queries and history ---------------------------

type savedQuery struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	SQL  string `json:"sql"`
}

type historyEntry struct {
	SQL   string    `json:"sql"`
	At    time.Time `json:"at"`
	Rows  int       `json:"rows"`
	Ms    int64     `json:"ms"`
	Error string    `json:"error,omitempty"`
}

// dbMeta is kept beside the database file, on the device only.
type dbMeta struct {
	Saved   []savedQuery   `json:"saved"`
	History []historyEntry `json:"history"`
}

func (s *store) loadMeta(user, id string) (*dbMeta, error) {
	p, err := s.dbPath(user, id)
	if err != nil {
		return nil, err
	}
	m := &dbMeta{Saved: []savedQuery{}, History: []historyEntry{}}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(p), "meta.json"))
	if errors.Is(err, os.ErrNotExist) {
		return m, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, m); err != nil {
		return nil, fmt.Errorf("the notes for this database are damaged: %w", err)
	}
	if m.Saved == nil {
		m.Saved = []savedQuery{}
	}
	if m.History == nil {
		m.History = []historyEntry{}
	}
	return m, nil
}

// updateMeta runs fn on the notes and saves them atomically.
func (s *store) updateMeta(user, id string, fn func(*dbMeta) error) (*dbMeta, error) {
	s.metaMu.Lock()
	defer s.metaMu.Unlock()
	m, err := s.loadMeta(user, id)
	if err != nil {
		return nil, err
	}
	if err := fn(m); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	p, _ := s.dbPath(user, id)
	if err := web.AtomicWrite(filepath.Join(filepath.Dir(p), "meta.json"), raw, 0o600); err != nil {
		return nil, err
	}
	return m, nil
}
