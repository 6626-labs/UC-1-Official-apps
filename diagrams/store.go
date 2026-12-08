// Diagrams are small text documents (Mermaid source, or canvas JSON). Every
// save is written atomically and the previous contents kept as a version.
package main

import (
	"encoding/json"
	"errors"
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
	maxContent   = 1 << 20
	keepVersions = 20
)

type diagram struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"` // "text" or "canvas"
	Revision int    `json:"revision"`
	Updated  string `json:"updated"`
	Trashed  bool   `json:"trashed,omitempty"`
	Content  string `json:"content,omitempty"`
}

type store struct {
	mu  sync.Mutex
	dir string
}

var (
	idPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	errMissing = errors.New("no such diagram")
	errStale   = errors.New("the diagram changed elsewhere; reopen it before saving")
)

func (s *store) path(id string, parts ...string) string {
	return filepath.Join(append([]string{s.dir, id}, parts...)...)
}

func (s *store) load(id string) (diagram, error) {
	var d diagram
	if !idPattern.MatchString(id) {
		return d, errMissing
	}
	raw, err := os.ReadFile(s.path(id, "current.json"))
	if err != nil || json.Unmarshal(raw, &d) != nil {
		return d, errMissing
	}
	return d, nil
}

func (s *store) write(d diagram) error {
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return web.AtomicWrite(s.path(d.ID, "current.json"), raw, 0o600)
}

func check(d *diagram) error {
	d.Name = strings.TrimSpace(d.Name)
	if d.Name == "" || len(d.Name) > 200 {
		return errors.New("give the diagram a name of up to 200 characters")
	}
	if d.Kind != "text" && d.Kind != "canvas" {
		return errors.New("unknown kind of diagram")
	}
	if len(d.Content) > maxContent {
		return errors.New("a diagram is limited to 1 MB")
	}
	return nil
}

func (s *store) list() ([]diagram, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []diagram{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []diagram{}
	for _, e := range entries {
		if d, err := s.load(e.Name()); err == nil {
			d.Content = ""
			out = append(out, d)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated > out[j].Updated })
	return out, nil
}

func (s *store) get(id string) (diagram, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load(id)
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func (s *store) create(d diagram) (diagram, error) {
	if err := check(&d); err != nil {
		return d, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d.ID, d.Revision, d.Updated, d.Trashed = web.NewID()[:16], 1, now(), false
	if err := os.MkdirAll(s.path(d.ID), 0o700); err != nil {
		return d, err
	}
	return d, s.write(d)
}

type change struct {
	Name     *string
	Content  *string
	Trashed  *bool
	Revision int // the revision the editor started from; needed to change content
}

func (s *store) update(id string, c change) (diagram, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load(id)
	if err != nil {
		return d, err
	}
	old := d
	if c.Name != nil {
		d.Name = *c.Name
	}
	if c.Trashed != nil {
		d.Trashed = *c.Trashed
	}
	if c.Content != nil && *c.Content != d.Content {
		if c.Revision != d.Revision {
			return old, errStale
		}
		d.Content = *c.Content
		d.Revision++
	}
	if err := check(&d); err != nil {
		return old, err
	}
	d.Updated = now()
	if d.Revision != old.Revision {
		raw, err := json.Marshal(old)
		if err != nil {
			return old, err
		}
		if err := web.AtomicWrite(s.path(id, "r"+strconv.Itoa(old.Revision)+".json"), raw, 0o600); err != nil {
			return old, err
		}
		_ = os.Remove(s.path(id, "r"+strconv.Itoa(old.Revision-keepVersions)+".json"))
	}
	return d, s.write(d)
}

func (s *store) versions(id string) ([]diagram, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load(id)
	if err != nil {
		return nil, err
	}
	out := []diagram{}
	for n := d.Revision - 1; n > 0 && n >= d.Revision-keepVersions; n-- {
		var v diagram
		raw, err := os.ReadFile(s.path(id, "r"+strconv.Itoa(n)+".json"))
		if err == nil && json.Unmarshal(raw, &v) == nil {
			out = append(out, v)
		}
	}
	return out, nil
}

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
