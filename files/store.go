package main

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Layout of the state volume. Every file operation goes through one
// os.Root opened on the volume, so no path can leave it, and every user
// path is checked element by element first: only plain names, no symlinks.
const (
	filesDir = "files" // the user's files
	tmpDir   = "tmp"   // uploads in progress, renamed into files/ when done

	maxName    = 255  // bytes per name, the common file system limit
	maxPath    = 4096 // bytes per path
	maxDepth   = 64   // folders deep
	maxListed  = 10000
	maxWalked  = 50000
	maxResults = 200
)

var (
	errBadPath  = errors.New("bad path")
	errNotFound = errors.New("not found")
	errExists   = errors.New("exists")
	errNotDir   = errors.New("not a folder")
	errIntoSelf = errors.New("into itself")
)

type store struct {
	mu   sync.Mutex // serialises changes so "is the name free" stays true until the rename
	root *os.Root   // the state volume
	dir  string     // absolute path of files/, for Statfs
}

type entry struct {
	Name string
	Path string // relative to the top folder, slash separated
	Dir  bool
	Size int64
	Mod  time.Time
}

func openStore(state string) (*store, error) {
	for _, d := range []string{filesDir, tmpDir} {
		if err := os.MkdirAll(filepath.Join(state, d), 0o700); err != nil {
			return nil, err
		}
	}
	// Uploads cut short by a power loss or a restart.
	if old, err := os.ReadDir(filepath.Join(state, tmpDir)); err == nil {
		for _, e := range old {
			_ = os.RemoveAll(filepath.Join(state, tmpDir, e.Name()))
		}
	}
	root, err := os.OpenRoot(state)
	if err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(filepath.Join(state, filesDir))
	if err != nil {
		return nil, err
	}
	return &store{root: root, dir: abs}, nil
}

// validName reports whether n is safe as one file or folder name: not
// empty, not too long, valid UTF-8, no separators, control or bidi
// characters, no leading dot (hidden files and "." / ".."), and no leading
// or trailing spaces.
func validName(n string) bool {
	if n == "" || len(n) > maxName || !utf8.ValidString(n) || n[0] == '.' || strings.TrimSpace(n) != n {
		return false
	}
	for _, r := range n {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' || badRune(r) {
			return false
		}
	}
	return true
}

// badRune flags C1 controls and the invisible characters that can disguise
// a name (right-to-left override turning "gpj.exe" into "exe.jpg").
func badRune(r rune) bool {
	return (r >= 0x80 && r <= 0x9f) || r == 0x200e || r == 0x200f || (r >= 0x202a && r <= 0x202e) ||
		(r >= 0x2066 && r <= 0x2069) || r == 0xfeff || r == utf8.RuneError
}

// cleanName turns an uploaded file's name into a valid one instead of
// refusing it: browsers send whatever the host's file system allows.
func cleanName(n string) string {
	if i := strings.LastIndexAny(n, `/\`); i >= 0 {
		n = n[i+1:]
	}
	var b strings.Builder
	for _, r := range strings.ToValidUTF8(n, "_") {
		if r < 0x20 || r == 0x7f || badRune(r) {
			r = '_'
		}
		b.WriteRune(r)
	}
	n = strings.TrimSpace(b.String())
	for strings.HasPrefix(n, ".") {
		n = "_" + n[1:]
	}
	n = truncName(n, maxName)
	if !validName(n) {
		return "upload"
	}
	return n
}

// truncName shortens n to at most max bytes, keeping the extension and
// whole UTF-8 characters.
func truncName(n string, max int) string {
	if len(n) <= max {
		return n
	}
	ext := path.Ext(n)
	if len(ext) > 16 || ext == n {
		ext = ""
	}
	base := n[:len(n)-len(ext)]
	cut := max - len(ext)
	for cut > 0 && !utf8.RuneStart(base[cut]) {
		cut--
	}
	return strings.TrimSpace(base[:cut]) + ext
}

// parseRel splits a user path ("Photos/2026") into checked names. The empty
// path is the top folder.
func parseRel(p string) ([]string, error) {
	if p == "" {
		return nil, nil
	}
	if len(p) > maxPath {
		return nil, errBadPath
	}
	segs := strings.Split(p, "/")
	if len(segs) > maxDepth {
		return nil, errBadPath
	}
	for _, s := range segs {
		if !validName(s) {
			return nil, errBadPath
		}
	}
	return segs, nil
}

func inner(segs []string) string {
	return path.Join(append([]string{filesDir}, segs...)...)
}

// lstat returns the item at segs. It refuses symlinks and anything that is
// not a plain file or folder anywhere along the way.
func (s *store) lstat(segs []string) (fs.FileInfo, error) {
	cur := filesDir
	fi, err := s.root.Lstat(cur)
	if err != nil {
		return nil, err
	}
	for i, seg := range segs {
		cur += "/" + seg
		fi, err = s.root.Lstat(cur)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		m := fi.Mode()
		if m&fs.ModeSymlink != 0 || !(m.IsDir() || m.IsRegular()) {
			return nil, errBadPath
		}
		if i < len(segs)-1 && !m.IsDir() {
			return nil, errNotFound
		}
	}
	return fi, nil
}

func (s *store) dirOK(segs []string) error {
	fi, err := s.lstat(segs)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		return errNotDir
	}
	return nil
}

func (s *store) exists(rel string) bool {
	_, err := s.root.Lstat(rel)
	return !errors.Is(err, fs.ErrNotExist)
}

// list returns a folder's files and folders, folders first, sorted. It
// stops at maxListed entries and says so.
func (s *store) list(segs []string, by string, desc bool) ([]entry, bool, error) {
	if err := s.dirOK(segs); err != nil {
		return nil, false, err
	}
	f, err := s.root.Open(inner(segs))
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	prefix := strings.Join(segs, "/")
	var out []entry
	truncated := false
	for {
		batch, err := f.ReadDir(256)
		for _, d := range batch {
			if e, ok := toEntry(prefix, d); ok {
				if len(out) >= maxListed {
					truncated = true
					break
				}
				out = append(out, e)
			}
		}
		if err != nil || len(batch) == 0 || truncated {
			break
		}
	}
	sortEntries(out, by, desc)
	return out, truncated, nil
}

func toEntry(prefix string, d fs.DirEntry) (entry, bool) {
	t := d.Type()
	if !validName(d.Name()) || !(t.IsDir() || t.IsRegular()) {
		return entry{}, false
	}
	fi, err := d.Info()
	if err != nil {
		return entry{}, false
	}
	p := d.Name()
	if prefix != "" {
		p = prefix + "/" + p
	}
	e := entry{Name: d.Name(), Path: p, Dir: d.IsDir(), Mod: fi.ModTime()}
	if !e.Dir {
		e.Size = fi.Size()
	}
	return e, true
}

func sortEntries(es []entry, by string, desc bool) {
	sort.SliceStable(es, func(i, j int) bool {
		a, b := es[i], es[j]
		if a.Dir != b.Dir {
			return a.Dir
		}
		var less, eq bool
		switch by {
		case "size":
			less, eq = a.Size < b.Size, a.Size == b.Size
		case "date":
			less, eq = a.Mod.Before(b.Mod), a.Mod.Equal(b.Mod)
		}
		if by == "name" || by == "" || eq {
			la, lb := strings.ToLower(a.Name), strings.ToLower(b.Name)
			less, eq = la < lb, la == lb
			if eq {
				less = a.Name < b.Name
			}
		}
		return less
	})
	if desc {
		// Folders stay first; each group is reversed on its own.
		n := 0
		for n < len(es) && es[n].Dir {
			n++
		}
		reverse(es[:n])
		reverse(es[n:])
	}
}

func reverse(es []entry) {
	for i, j := 0, len(es)-1; i < j; i, j = i+1, j-1 {
		es[i], es[j] = es[j], es[i]
	}
}

// walk calls fn for every file and folder under segs, depth first, skipping
// hidden names and symlinks. fn returns false to stop.
func (s *store) walk(segs []string, fn func(e entry) bool) error {
	if err := s.dirOK(segs); err != nil {
		return err
	}
	start := inner(segs)
	seen := 0
	return fs.WalkDir(s.root.FS(), start, func(p string, d fs.DirEntry, err error) error {
		if err != nil || p == start {
			return nil
		}
		if seen++; seen > maxWalked {
			return fs.SkipAll
		}
		dir := path.Dir(strings.TrimPrefix(p, filesDir+"/"))
		if dir == "." || dir == filesDir {
			dir = ""
		}
		e, ok := toEntry(dir, d)
		if !ok {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !fn(e) {
			return fs.SkipAll
		}
		return nil
	})
}

// search finds names containing q (any case) under segs.
func (s *store) search(segs []string, q string) ([]entry, bool, error) {
	q = strings.ToLower(q)
	var out []entry
	more := false
	err := s.walk(segs, func(e entry) bool {
		if strings.Contains(strings.ToLower(e.Name), q) {
			if len(out) >= maxResults {
				more = true
				return false
			}
			out = append(out, e)
		}
		return true
	})
	return out, more, err
}

// uniqueName returns name, or "name (2).ext", "name (3).ext"… when the
// name is taken in dir. Call with s.mu held.
func (s *store) uniqueName(dir, name string) (string, error) {
	if !s.exists(dir + "/" + name) {
		return name, nil
	}
	ext := path.Ext(name)
	if ext == name || len(ext) > 16 {
		ext = ""
	}
	base := strings.TrimSuffix(name, ext)
	for i := 2; i < 10000; i++ {
		suffix := " (" + strconv.Itoa(i) + ")" + ext
		n := truncName(base, maxName-len(suffix)) + suffix
		if !s.exists(dir + "/" + n) {
			return n, nil
		}
	}
	return "", errExists
}

// save streams r into a new file in folder segs. The data goes to a
// temporary file on the same volume first, is flushed to disk, and only
// then renamed into place under a free name, so a power loss leaves either
// nothing or the whole file, and nothing is ever overwritten.
func (s *store) save(segs []string, name string, r io.Reader) (string, error) {
	if err := s.dirOK(segs); err != nil {
		return "", err
	}
	tmp := tmpDir + "/" + web.NewID()
	f, err := s.root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	_, err = io.Copy(f, r)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = s.root.Remove(tmp)
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := inner(segs)
	final, err := s.uniqueName(dir, name)
	if err == nil {
		err = s.dirOK(segs)
	}
	if err == nil {
		err = s.root.Rename(tmp, dir+"/"+final)
	}
	if err != nil {
		_ = s.root.Remove(tmp)
		return "", err
	}
	s.syncDir(dir)
	return final, nil
}

func (s *store) syncDir(dir string) {
	if d, err := s.root.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
}

func (s *store) mkdir(segs []string, name string) error {
	if !validName(name) {
		return errBadPath
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.dirOK(segs); err != nil {
		return err
	}
	p := inner(segs) + "/" + name
	if s.exists(p) {
		return errExists
	}
	if err := s.root.Mkdir(p, 0o700); err != nil {
		return err
	}
	s.syncDir(inner(segs))
	return nil
}

// rename gives the item at segs a new name in the same folder.
func (s *store) rename(segs []string, name string) error {
	if len(segs) == 0 || !validName(name) {
		return errBadPath
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.lstat(segs); err != nil {
		return err
	}
	if name == segs[len(segs)-1] {
		return nil
	}
	parent := inner(segs[:len(segs)-1])
	// A change of case only is the same name on case-insensitive volumes.
	if s.exists(parent+"/"+name) && !strings.EqualFold(name, segs[len(segs)-1]) {
		return errExists
	}
	if err := s.root.Rename(inner(segs), parent+"/"+name); err != nil {
		return err
	}
	s.syncDir(parent)
	return nil
}

// move puts the item at segs into the folder to, keeping its name.
func (s *store) move(segs, to []string) error {
	if len(segs) == 0 {
		return errBadPath
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	fi, err := s.lstat(segs)
	if err != nil {
		return err
	}
	if err := s.dirOK(to); err != nil {
		return err
	}
	if fi.IsDir() && len(to) >= len(segs) && strings.Join(to[:len(segs)], "/") == strings.Join(segs, "/") {
		return errIntoSelf
	}
	name := segs[len(segs)-1]
	from := inner(segs[:len(segs)-1])
	if inner(to) == from {
		return nil
	}
	if s.exists(inner(to) + "/" + name) {
		return errExists
	}
	if err := s.root.Rename(inner(segs), inner(to)+"/"+name); err != nil {
		return err
	}
	s.syncDir(inner(to))
	s.syncDir(from)
	return nil
}

func (s *store) remove(segs []string) error {
	if len(segs) == 0 {
		return errBadPath
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	fi, err := s.lstat(segs)
	if err != nil {
		return err
	}
	if fi.IsDir() {
		err = s.root.RemoveAll(inner(segs))
	} else {
		err = s.root.Remove(inner(segs))
	}
	if err != nil {
		return err
	}
	s.syncDir(inner(segs[:len(segs)-1]))
	return nil
}

// open opens a plain file for reading.
func (s *store) open(segs []string) (*os.File, fs.FileInfo, error) {
	fi, err := s.lstat(segs)
	if err != nil {
		return nil, nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, nil, errNotFound
	}
	f, err := s.root.Open(inner(segs))
	if err != nil {
		return nil, nil, err
	}
	got, err := f.Stat()
	if err != nil || !os.SameFile(fi, got) {
		f.Close()
		return nil, nil, errNotFound
	}
	return f, got, nil
}

// usage reports the volume's size, the space in use and the space free for
// this app.
func (s *store) usage() (total, used, free uint64, err error) {
	var st syscall.Statfs_t
	if err = syscall.Statfs(s.dir, &st); err != nil {
		return
	}
	bs := uint64(st.Bsize)
	return st.Blocks * bs, (st.Blocks - st.Bfree) * bs, st.Bavail * bs, nil
}
