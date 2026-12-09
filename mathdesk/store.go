// A project is a directory: current.json, saved versions (v<n>.json) and the
// data files they refer to (CSV and other imports), named by their SHA-256.
// Scripts live in the project content as text.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	maxPart      = 4 << 20 // one upload; the platform caps requests at 8 MB
	maxRequest   = 7 << 20 // under the platform's 8 MB cap
	maxContent   = 6 << 20 // edit lists, markers and the edit log
	maxSettings  = 2 << 20
	maxThumb     = 200 << 10
	keepVersions = 20
	// Parts newer than this are never collected: they may belong to a save
	// that has not arrived yet.
	grace = 10 * time.Minute
)

type project struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Revision int      `json:"revision"`
	Updated  string   `json:"updated"`
	Trashed  bool     `json:"trashed,omitempty"`
	Folder   string   `json:"folder,omitempty"`
	Content  string   `json:"content,omitempty"`
	Thumb    string   `json:"thumb,omitempty"`
	Blobs    []string `json:"blobs,omitempty"`
	Summary  string   `json:"summary,omitempty"`
}

type version struct {
	N       int    `json:"n"`
	Label   string `json:"label"`
	Updated string `json:"updated"`
}

type savedVersion struct {
	version
	Content string   `json:"content,omitempty"`
	Blobs   []string `json:"blobs,omitempty"`
}

type change struct {
	Name     *string
	Content  *string
	Thumb    *string
	Blobs    []string // every part Content refers to
	Trashed  *bool
	Folder   *string
	Revision int     // the revision the editor started from; needed to change content
	Version  *string // keep the result as a version with this label
}

type store struct {
	mu  sync.Mutex
	dir string
}

var (
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	hashPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
	errMissing  = errors.New("no such project")
	errStale    = errors.New("the project changed elsewhere; reopen it before saving")
	errBlob     = errors.New("missing part: upload it again")
)

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func (s *store) path(id string, parts ...string) string {
	return filepath.Join(append([]string{s.dir, id}, parts...)...)
}

func readJSON(path string, v any) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, v)
}

func writeJSON(path string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return web.AtomicWrite(path, raw, 0o600)
}

func (s *store) load(id string) (project, error) {
	var p project
	if !idPattern.MatchString(id) || readJSON(s.path(id, "current.json"), &p) != nil {
		return p, errMissing
	}
	return p, nil
}

func checkName(name *string) error {
	*name = strings.TrimSpace(*name)
	if *name == "" || len(*name) > 200 {
		return errors.New("give the project a name of up to 200 characters")
	}
	return nil
}

func (s *store) create(name string) (project, error) {
	p := project{ID: web.NewID()[:16], Name: name, Revision: 1, Updated: now()}
	if err := checkName(&p.Name); err != nil {
		return p, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(s.path(p.ID, "blobs"), 0o700); err != nil {
		return p, err
	}
	return p, writeJSON(s.path(p.ID, "current.json"), p)
}

func (s *store) list() ([]project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	out := []project{}
	for _, e := range entries {
		if p, err := s.load(e.Name()); err == nil {
			p.Content, p.Blobs = "", nil
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated > out[j].Updated })
	return out, nil
}

func (s *store) get(id string) (project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load(id)
}

func (s *store) update(id string, c change) (project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, err := s.load(id)
	if err != nil {
		return p, err
	}
	old := p
	if c.Name != nil {
		p.Name = *c.Name
		if err := checkName(&p.Name); err != nil {
			return old, err
		}
	}
	if c.Trashed != nil {
		p.Trashed = *c.Trashed
	}
	if c.Folder != nil {
		if p.Folder = strings.TrimSpace(*c.Folder); len(p.Folder) > 100 {
			return old, errors.New("a folder name is limited to 100 characters")
		}
	}
	if c.Thumb != nil {
		if len(*c.Thumb) > maxThumb || !strings.HasPrefix(*c.Thumb, "data:image/") {
			return old, errors.New("bad thumbnail")
		}
		p.Thumb = *c.Thumb
	}
	if c.Content != nil {
		if c.Revision != p.Revision {
			return old, errStale
		}
		if len(*c.Content) > maxContent {
			return old, errors.New("the project has too many edits")
		}
		for _, h := range c.Blobs {
			if !hashPattern.MatchString(h) {
				return old, errBlob
			}
			if _, err := os.Stat(s.path(id, "blobs", h)); err != nil {
				return old, errBlob
			}
		}
		p.Content, p.Blobs = *c.Content, c.Blobs
		p.Summary = summarize(p.Content)
		p.Revision++
	}
	p.Updated = now()
	if err := writeJSON(s.path(id, "current.json"), p); err != nil {
		return old, err
	}
	if c.Version != nil {
		if err := s.keep(p, *c.Version); err != nil {
			return p, err
		}
	}
	if c.Content != nil {
		s.collect(p)
	}
	return p, nil
}

// numbers lists the saved versions of a project, oldest first.
func (s *store) numbers(id string) []int {
	entries, _ := os.ReadDir(s.path(id))
	var out []int
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, "v") && strings.HasSuffix(name, ".json") {
			if n, err := strconv.Atoi(name[1 : len(name)-5]); err == nil {
				out = append(out, n)
			}
		}
	}
	slices.Sort(out)
	return out
}

func (s *store) versionFile(id string, n int) string {
	return s.path(id, "v"+strconv.Itoa(n)+".json")
}

func (s *store) keep(p project, label string) error {
	if len(label) > 200 {
		label = label[:200]
	}
	all := s.numbers(p.ID)
	n := 1
	if len(all) > 0 {
		n = all[len(all)-1] + 1
	}
	v := savedVersion{version{n, label, now()}, p.Content, p.Blobs}
	if err := writeJSON(s.versionFile(p.ID, n), v); err != nil {
		return err
	}
	for i := 0; i <= len(all)-keepVersions; i++ {
		_ = os.Remove(s.versionFile(p.ID, all[i]))
	}
	return nil
}

// collect removes parts no longer used by the project or any saved version.
func (s *store) collect(p project) {
	used := map[string]bool{}
	for _, h := range p.Blobs {
		used[h] = true
	}
	for _, n := range s.numbers(p.ID) {
		var v savedVersion
		if readJSON(s.versionFile(p.ID, n), &v) != nil {
			return // do not delete anything we cannot account for
		}
		for _, h := range v.Blobs {
			used[h] = true
		}
	}
	entries, _ := os.ReadDir(s.path(p.ID, "blobs"))
	for _, e := range entries {
		if info, err := e.Info(); err == nil && !used[e.Name()] && time.Since(info.ModTime()) > grace {
			_ = os.Remove(s.path(p.ID, "blobs", e.Name()))
		}
	}
}

func (s *store) versions(id string) ([]version, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.load(id); err != nil {
		return nil, err
	}
	out := []version{}
	for _, n := range s.numbers(id) {
		var v savedVersion
		if readJSON(s.versionFile(id, n), &v) == nil {
			out = append(out, v.version)
		}
	}
	slices.Reverse(out)
	return out, nil
}

func (s *store) version(id, number string) (savedVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var v savedVersion
	n, err := strconv.Atoi(number)
	if _, bad := s.load(id); bad != nil || err != nil || readJSON(s.versionFile(id, n), &v) != nil {
		return v, errMissing
	}
	return v, nil
}

// putBlob streams one part to disk, so memory does not grow with its size.
func (s *store) putBlob(id string, r io.Reader) (string, error) {
	if _, err := s.get(id); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(s.path(id, "blobs"), "upload-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	sum := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmp, sum), r); err != nil {
		return "", errors.New("a part is limited to 4 MB")
	}
	if err := tmp.Sync(); err != nil {
		return "", err
	}
	hash := hex.EncodeToString(sum.Sum(nil))
	return hash, os.Rename(tmp.Name(), s.path(id, "blobs", hash))
}

func (s *store) blobPath(id, hash string) (string, error) {
	if !idPattern.MatchString(id) || !hashPattern.MatchString(hash) {
		return "", errMissing
	}
	path := s.path(id, "blobs", hash)
	if _, err := os.Stat(path); err != nil {
		return "", errMissing
	}
	return path, nil
}

func (s *store) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, err := s.load(id)
	if err != nil {
		return err
	}
	if !p.Trashed {
		return errors.New("move it to Recently deleted first")
	}
	return os.RemoveAll(s.path(id))
}

// summarize describes a project's content for the library: how many scripts
// and data files it holds.
func summarize(content string) string {
	var c struct {
		Files []json.RawMessage `json:"files"`
		Data  []json.RawMessage `json:"data"`
	}
	if json.Unmarshal([]byte(content), &c) != nil {
		return ""
	}
	plural := func(n int, word string) string {
		if n == 1 {
			return "1 " + word
		}
		return strconv.Itoa(n) + " " + word + "s"
	}
	out := plural(len(c.Files), "script")
	if len(c.Data) > 0 {
		out += ", " + plural(len(c.Data), "data file")
	}
	return out
}
