package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	maxDoc   = 1 << 20 // bytes of source per document
	maxDocs  = 2000
	maxTitle = 120
)

var (
	errNotFound = errors.New("document not found")
	errTooBig   = errors.New("documents are limited to 1 MiB")
	errNotText  = errors.New("the document is not UTF-8 text")
	errTooMany  = errors.New("there are too many documents; delete some first")
)

// doc is a document's metadata. The source lives next to it in
// <id>.md or <id>.tex; the metadata in <id>.json.
type doc struct {
	ID      string    `json:"id"`
	Title   string    `json:"title"`
	Kind    string    `json:"kind"` // "md" or "tex"
	Created time.Time `json:"created"`
	Updated time.Time `json:"updated"`
	Size    int       `json:"size"`
}

func (d doc) KindName() string {
	if d.Kind == "tex" {
		return "LaTeX"
	}
	return "Markdown"
}

type store struct {
	dir string
	mu  sync.Mutex
	now func() time.Time
}

func openStore(state string) (*store, error) {
	dir := filepath.Join(state, "docs")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &store{dir: dir, now: time.Now}, nil
}

func validID(id string) bool {
	if len(id) != 16 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if !(isASCIILetter(c) || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func validKind(k string) bool { return k == "md" || k == "tex" }

func cleanTitle(t string) string {
	t = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(t, ""))
	t = strings.Join(strings.Fields(t), " ")
	if utf8.RuneCountInString(t) > maxTitle {
		t = string([]rune(t)[:maxTitle])
	}
	if t == "" {
		t = "Untitled"
	}
	return t
}

func checkSource(src string) error {
	if len(src) > maxDoc {
		return errTooBig
	}
	if !utf8.ValidString(src) {
		return errNotText
	}
	return nil
}

func (s *store) metaPath(id string) string { return filepath.Join(s.dir, id+".json") }

func (s *store) srcPath(d doc) string { return filepath.Join(s.dir, d.ID+"."+d.Kind) }

func (s *store) meta(id string) (doc, error) {
	if !validID(id) {
		return doc{}, errNotFound
	}
	raw, err := os.ReadFile(s.metaPath(id))
	if err != nil {
		return doc{}, errNotFound
	}
	var d doc
	if err := json.Unmarshal(raw, &d); err != nil || d.ID != id || !validKind(d.Kind) {
		return doc{}, errNotFound
	}
	return d, nil
}

// get returns a document and its source.
func (s *store) get(id string) (doc, string, error) {
	d, err := s.meta(id)
	if err != nil {
		return d, "", err
	}
	raw, err := os.ReadFile(s.srcPath(d))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return d, "", err
	}
	return d, string(raw), nil
}

// list returns every document, most recently changed first.
func (s *store) list() ([]doc, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var out []doc
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok {
			continue
		}
		if d, err := s.meta(id); err == nil {
			out = append(out, d)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Updated.Equal(out[j].Updated) {
			return out[i].Updated.After(out[j].Updated)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

func (s *store) writeMeta(d doc) error {
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return web.AtomicWrite(s.metaPath(d.ID), raw, 0o600)
}

func (s *store) create(title, kind, src string) (doc, error) {
	if !validKind(kind) {
		return doc{}, errors.New("choose Markdown or LaTeX")
	}
	if err := checkSource(src); err != nil {
		return doc{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if n, _ := s.count(); n >= maxDocs {
		return doc{}, errTooMany
	}
	now := s.now().UTC()
	d := doc{ID: web.NewID(), Title: cleanTitle(title), Kind: kind, Created: now, Updated: now, Size: len(src)}
	if err := web.AtomicWrite(s.srcPath(d), []byte(src), 0o600); err != nil {
		return doc{}, err
	}
	if err := s.writeMeta(d); err != nil {
		os.Remove(s.srcPath(d))
		return doc{}, err
	}
	return d, nil
}

func (s *store) count() (int, error) {
	entries, err := os.ReadDir(s.dir)
	n := 0
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			n++
		}
	}
	return n, err
}

// save replaces a document's source. The source is written before the
// metadata, so a power loss in between leaves a readable document.
func (s *store) save(id, src string) (doc, error) {
	if err := checkSource(src); err != nil {
		return doc{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.meta(id)
	if err != nil {
		return d, err
	}
	if err := web.AtomicWrite(s.srcPath(d), []byte(src), 0o600); err != nil {
		return d, err
	}
	d.Size = len(src)
	d.Updated = s.now().UTC()
	return d, s.writeMeta(d)
}

func (s *store) rename(id, title string) (doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.meta(id)
	if err != nil {
		return d, err
	}
	d.Title = cleanTitle(title)
	d.Updated = s.now().UTC()
	return d, s.writeMeta(d)
}

// remove deletes the metadata first: a document without it is invisible.
func (s *store) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.meta(id)
	if err != nil {
		return err
	}
	if err := os.Remove(s.metaPath(id)); err != nil {
		return err
	}
	if err := os.Remove(s.srcPath(d)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}
