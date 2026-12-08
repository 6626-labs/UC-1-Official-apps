// The document library. The device only stores bytes: PDFs are never parsed
// here, so a large or hostile file costs it no memory. Every save is a new
// version written to a temporary file and renamed into place.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	maxFile      = 200 << 20
	maxChunk     = 4 << 20
	keepVersions = 10
)

type version struct {
	N     int    `json:"n"`
	Size  int64  `json:"size"`
	Saved string `json:"saved"`
	Note  string `json:"note,omitempty"`
}

type document struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Updated  string    `json:"updated"`
	Trashed  bool      `json:"trashed,omitempty"`
	Versions []version `json:"versions"`
}

type store struct {
	mu  sync.Mutex
	dir string
}

var (
	idPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	errMissing = errors.New("no such document")
)

func (s *store) path(id string, parts ...string) string {
	return filepath.Join(append([]string{s.dir, "docs", id}, parts...)...)
}

func cleanName(name string) (string, error) {
	name = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 32 || r == '/' || r == '\\' || r == 0x202e {
			return -1
		}
		return r
	}, name))
	if name == "" || len(name) > 200 {
		return "", errors.New("give the document a name of up to 200 characters")
	}
	return name, nil
}

func (s *store) load(id string) (document, error) {
	var d document
	if !idPattern.MatchString(id) {
		return d, errMissing
	}
	raw, err := os.ReadFile(s.path(id, "meta.json"))
	if err != nil || json.Unmarshal(raw, &d) != nil {
		return d, errMissing
	}
	return d, nil
}

func (s *store) save(d document) error {
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return web.AtomicWrite(s.path(d.ID, "meta.json"), raw, 0o600)
}

// list returns every document that has at least one committed version.
func (s *store) list() ([]document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(filepath.Join(s.dir, "docs"))
	if errors.Is(err, fs.ErrNotExist) {
		return []document{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []document{}
	for _, e := range entries {
		if d, err := s.load(e.Name()); err == nil && len(d.Versions) > 0 {
			out = append(out, d)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated > out[j].Updated })
	return out, nil
}

func (s *store) create(name string) (document, error) {
	name, err := cleanName(name)
	if err != nil {
		return document{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d := document{ID: web.NewID()[:16], Name: name, Updated: now(), Versions: []version{}}
	if err := os.MkdirAll(s.path(d.ID), 0o700); err != nil {
		return d, err
	}
	return d, s.save(d)
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// chunk appends to the pending upload. Offset zero starts it again.
func (s *store) chunk(id string, offset int64, body io.Reader) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.load(id); err != nil {
		return 0, err
	}
	flags := os.O_CREATE | os.O_WRONLY
	if offset == 0 {
		flags |= os.O_TRUNC
	}
	f, err := os.OpenFile(s.path(id, "upload.tmp"), flags, 0o600)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return 0, err
	}
	if info.Size() != offset {
		return info.Size(), errors.New("the upload is out of order; start again")
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	n, err := io.Copy(f, io.LimitReader(body, maxChunk+1))
	if err != nil {
		return 0, err
	}
	if n > maxChunk || offset+n > maxFile {
		_ = f.Truncate(offset)
		return offset, errors.New("files are limited to 200 MB, sent in pieces of up to 4 MB")
	}
	return offset + n, nil
}

// commit turns a complete upload into the next version. The base version
// must still be the latest, so two open tabs cannot overwrite each other.
func (s *store) commit(id string, size int64, base int, note string) (document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load(id)
	if err != nil {
		return d, err
	}
	latest := 0
	if len(d.Versions) > 0 {
		latest = d.Versions[len(d.Versions)-1].N
	}
	if base != latest {
		return d, errors.New("the document changed elsewhere; reopen it before saving")
	}
	tmp := s.path(id, "upload.tmp")
	f, err := os.Open(tmp)
	if err != nil {
		return d, errors.New("nothing was uploaded")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return d, err
	}
	head := make([]byte, 1024)
	n, _ := f.Read(head)
	if info.Size() != size || !bytes.Contains(head[:n], []byte("%PDF-")) {
		return d, errors.New("that is not a complete PDF")
	}
	if err := f.Sync(); err != nil {
		return d, err
	}
	next := version{N: latest + 1, Size: size, Saved: now(), Note: note}
	if len(note) > 200 {
		next.Note = note[:200]
	}
	if err := os.Rename(tmp, s.path(id, versionFile(next.N))); err != nil {
		return d, err
	}
	d.Versions = append(d.Versions, next)
	d.Updated = next.Saved
	// The first version (the original) is always kept.
	var drop []int
	for len(d.Versions) > keepVersions+1 {
		drop = append(drop, d.Versions[1].N)
		d.Versions = append(d.Versions[:1], d.Versions[2:]...)
	}
	if err := s.save(d); err != nil {
		return d, err
	}
	for _, n := range drop {
		_ = os.Remove(s.path(id, versionFile(n)))
	}
	return d, nil
}

func versionFile(n int) string { return "v" + strconv.Itoa(n) + ".pdf" }

// file opens a version; zero means the latest.
func (s *store) file(id string, n int) (*os.File, document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load(id)
	if err != nil || len(d.Versions) == 0 {
		return nil, d, errMissing
	}
	if n == 0 {
		n = d.Versions[len(d.Versions)-1].N
	}
	for _, v := range d.Versions {
		if v.N == n {
			f, err := os.Open(s.path(id, versionFile(n)))
			return f, d, err
		}
	}
	return nil, d, errMissing
}

func (s *store) update(id string, change func(*document) error) (document, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load(id)
	if err != nil {
		return d, err
	}
	if err := change(&d); err != nil {
		return d, err
	}
	return d, s.save(d)
}

// remove deletes for good; only a trashed document can be removed.
func (s *store) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load(id)
	if err != nil {
		return err
	}
	if !d.Trashed {
		return errors.New("move it to Recently deleted first")
	}
	return os.RemoveAll(s.path(id))
}
