package main

import (
	"archive/zip"
	"bytes"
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
	// reserveBytes is kept free on the device, so a full library never
	// leaves the system unable to write its own files.
	reserveBytes = 1 << 30
	trashDays    = 30
	maxName      = 200
	maxFolder    = 80
	// maxSize is the largest model accepted: 200 MB.
	maxSize = 200 << 20
	// maxTriangles bounds the statistics the browser may record.
	maxTriangles = 50_000_000
)

var (
	idRE    = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	errNoID = errors.New("no such model")
)

// info is what the browser measured once, when the model was imported. The
// device never parses a model; it keeps these numbers for the library.
type info struct {
	Format        string     `json:"format"`
	Triangles     int        `json:"triangles"`
	Vertices      int        `json:"vertices"`
	Size          [3]float64 `json:"size"`   // bounding box in mm
	Volume        float64    `json:"volume"` // mm³
	Area          float64    `json:"area"`   // mm²
	UnitsFromFile bool       `json:"unitsFromFile"`
}

// item is one model. The file itself is kept byte for byte in media/<ID>;
// this record holds only what the app adds.
type item struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Kind    string `json:"kind"` // stl or 3mf
	Size    int64  `json:"size"`
	Added   string `json:"added"`
	SHA256  string `json:"sha256"`
	Folder  string `json:"folder,omitempty"`
	Thumb   bool   `json:"thumb,omitempty"`
	Info    *info  `json:"info,omitempty"`
	Deleted string `json:"deleted,omitempty"`
}

type folder struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Created string `json:"created"`
}

// library is one person's models. Records are small JSON files, read once
// when the library is first opened, then kept in memory.
type library struct {
	dir     string
	mu      sync.Mutex
	items   map[string]*item
	bySHA   map[string]string
	folders map[string]*folder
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
		dir:     filepath.Join(s.root, "users", key),
		items:   map[string]*item{},
		bySHA:   map[string]string{},
		folders: map[string]*folder{},
	}
	for _, d := range []string{"media", "thumbs", "items", "folders", "uploads"} {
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
	folders, err := os.ReadDir(filepath.Join(l.dir, "folders"))
	if err != nil {
		return err
	}
	for _, e := range folders {
		data, err := os.ReadFile(filepath.Join(l.dir, "folders", e.Name()))
		if err != nil {
			return err
		}
		var f folder
		if err := json.Unmarshal(data, &f); err == nil && idRE.MatchString(f.ID) {
			l.folders[f.ID] = &f
		}
	}
	return l.purgeExpired(time.Now())
}

// purgeExpired removes models that have been in Recently deleted longer than
// trashDays. It runs when the library opens.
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

func (l *library) saveFolder(f *folder) error {
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(l.dir, "folders", f.ID+".json"), data, 0o600)
}

// removeLocked deletes models for good: record, original and preview.
// The caller holds l.mu.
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
		return "model"
	}
	return n
}

// kindOf returns "stl" or "3mf" from a file name, or "" for anything else.
// The name only chooses what to check; the bytes decide in sniffModel.
func kindOf(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".stl":
		return "stl"
	case ".3mf":
		return "3mf"
	}
	return ""
}

// sniffModel reports whether the file at path really is an STL or a 3MF file
// and which. Binary STL is checked by its exact length; ASCII STL by its
// first facet; 3MF by its model part inside the ZIP.
func sniffModel(path string, size int64) (string, bool) {
	f, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer f.Close()
	head := make([]byte, 8192)
	n, _ := io.ReadFull(f, head)
	head = head[:n]
	if len(head) >= 4 && bytes.Equal(head[:4], []byte("PK\x03\x04")) {
		zr, err := zip.OpenReader(path)
		if err != nil {
			return "", false
		}
		defer zr.Close()
		for _, e := range zr.File {
			if e.Name == "3D/3dmodel.model" {
				return "3mf", true
			}
		}
		return "", false
	}
	if len(head) >= 84 {
		count := int64(head[80]) | int64(head[81])<<8 | int64(head[82])<<16 | int64(head[83])<<24
		if count > 0 && size == 84+50*count {
			return "stl", true
		}
	}
	if bytes.HasPrefix(bytes.ToLower(bytes.TrimLeft(head, " \t\r\n")), []byte("solid")) &&
		bytes.Contains(head, []byte("facet")) {
		return "stl", true
	}
	return "", false
}

// freeSpace reports the bytes used and free on the data volume.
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

// usedBy sums the originals of one library.
func (l *library) usedBy() int64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	var n int64
	for _, it := range l.items {
		n += it.Size
	}
	return n
}

// sortKey orders models for the library: by name, date or size.
type sortKey struct {
	by  string
	asc bool
}

// listItems returns live models in a folder ("" for all) or trashed ones.
func (l *library) listItems(trashed bool, folderID, q string, sk sortKey) []*item {
	l.mu.Lock()
	defer l.mu.Unlock()
	needle := strings.ToLower(strings.TrimSpace(q))
	out := make([]*item, 0, len(l.items))
	for _, it := range l.items {
		if (it.Deleted != "") != trashed {
			continue
		}
		if folderID != "" && it.Folder != folderID {
			continue
		}
		if needle != "" && !strings.Contains(strings.ToLower(it.Name), needle) {
			continue
		}
		out = append(out, it)
	}
	before := func(a, b *item) bool {
		switch sk.by {
		case "date":
			if a.Added != b.Added {
				return a.Added < b.Added
			}
		case "size":
			if a.Size != b.Size {
				return a.Size < b.Size
			}
		}
		na, nb := strings.ToLower(a.Name), strings.ToLower(b.Name)
		if na != nb {
			return na < nb
		}
		return a.ID < b.ID
	}
	sort.Slice(out, func(i, j int) bool {
		if sk.asc {
			return before(out[i], out[j])
		}
		return before(out[j], out[i])
	})
	return out
}

func (l *library) cloneItem(id string) (item, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	it, ok := l.items[id]
	if !ok {
		return item{}, false
	}
	return *it, true
}

// mediaPath returns the file of a model, after checking its id.
func (l *library) mediaPath(id string) (string, error) {
	if !idRE.MatchString(id) {
		return "", errNoID
	}
	l.mu.Lock()
	_, ok := l.items[id]
	l.mu.Unlock()
	if !ok {
		return "", errNoID
	}
	return filepath.Join(l.dir, "media", id), nil
}

func (l *library) thumbPath(id string) string {
	return filepath.Join(l.dir, "thumbs", id+".jpg")
}

// setDeleted moves models to or from Recently deleted.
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

// rename changes the name shown for a model. The file is not changed.
func (l *library) rename(id, name string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	it, ok := l.items[id]
	if !ok {
		return errNoID
	}
	it.Name = name
	return l.save(it)
}

// move puts models in a folder ("" for none).
func (l *library) move(ids []string, folderID string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, id := range ids {
		it, ok := l.items[id]
		if !ok {
			continue
		}
		it.Folder = folderID
		if err := l.save(it); err != nil {
			return err
		}
	}
	return nil
}

// addFolder creates a folder. Its name is already cleaned.
func (l *library) addFolder(name string) (*folder, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	f := &folder{ID: web.NewID(), Name: name, Created: time.Now().UTC().Format(time.RFC3339)}
	if err := l.saveFolder(f); err != nil {
		return nil, err
	}
	l.folders[f.ID] = f
	return f, nil
}

// removeFolder deletes a folder. Its models stay in the library, unfiled.
func (l *library) removeFolder(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, ok := l.folders[id]; !ok {
		return errNoID
	}
	for _, it := range l.items {
		if it.Folder == id {
			it.Folder = ""
			if err := l.save(it); err != nil {
				return err
			}
		}
	}
	if err := os.Remove(filepath.Join(l.dir, "folders", id+".json")); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	delete(l.folders, id)
	return nil
}

// folderList returns the folders sorted by name.
func (l *library) folderList() []*folder {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]*folder, 0, len(l.folders))
	for _, f := range l.folders {
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

// folderCounts returns live model counts per folder, and the trash count.
func (l *library) counts() (live int, perFolder map[string]int, trash int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	perFolder = map[string]int{}
	for _, it := range l.items {
		if it.Deleted != "" {
			trash++
			continue
		}
		live++
		perFolder[it.Folder]++
	}
	return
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

// sizeText writes the bounding box of a model for pages, in mm.
func sizeText(s [3]float64) string {
	return fmt.Sprintf("%.1f × %.1f × %.1f mm", s[0], s[1], s[2])
}
