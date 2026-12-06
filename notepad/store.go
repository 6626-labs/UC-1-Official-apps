package main

import (
	"bufio"
	"encoding/json"
	"errors"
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

// maxPad caps one pad's text. A textarea much larger than this is slow in
// any browser, and the cap keeps a save's memory use small.
const maxPad = 1 << 20

const maxTitle = 80

var (
	errNotFound = errors.New("no such pad")
	errTooLarge = errors.New("too large")
	errNotText  = errors.New("not plain text")
)

// meta is what the index keeps about a pad. The text lives in its own file,
// pads/<id>.txt, so listing pads never reads their text.
type meta struct {
	ID      string    `json:"id"`
	Title   string    `json:"title"`
	Mono    bool      `json:"mono,omitempty"`
	Created time.Time `json:"created"`
	Updated time.Time `json:"updated"`
	Size    int       `json:"size"`
}

// store keeps pads as one file each plus a small index (index.json). Both
// are written with web.AtomicWrite, the pad first: a power loss between the
// two leaves a pad the index does not know yet, which open() recovers.
type store struct {
	mu    sync.Mutex
	dir   string // pads/
	index string // index.json
	pads  map[string]meta
	now   func() time.Time
}

func openStore(state string) (*store, error) {
	s := &store{
		dir:   filepath.Join(state, "pads"),
		index: filepath.Join(state, "index.json"),
		pads:  map[string]meta{},
		now:   time.Now,
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(s.index)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if len(raw) > 0 {
		var list []meta
		if err := json.Unmarshal(raw, &list); err != nil {
			return nil, err
		}
		for _, m := range list {
			if validID(m.ID) {
				s.pads[m.ID] = m
			}
		}
	}
	if err := s.reconcile(); err != nil {
		return nil, err
	}
	return s, nil
}

// reconcile drops index entries whose file is gone and adds pads whose
// file exists without an entry (a save cut short by power loss).
func (s *store) reconcile() error {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	changed := false
	for _, e := range entries {
		name := e.Name()
		if strings.HasSuffix(name, ".tmp") {
			_ = os.Remove(filepath.Join(s.dir, name))
			continue
		}
		id, ok := strings.CutSuffix(name, ".txt")
		if !ok || !validID(id) || !e.Type().IsRegular() {
			continue
		}
		seen[id] = true
		info, err := e.Info()
		if err != nil {
			continue
		}
		m, known := s.pads[id]
		if !known {
			m = meta{ID: id, Title: s.firstLine(id), Created: info.ModTime()}
			changed = true
		}
		if m.Size != int(info.Size()) || !known {
			m.Size = int(info.Size())
			m.Updated = info.ModTime()
			changed = true
		}
		s.pads[id] = m
	}
	for id := range s.pads {
		if !seen[id] {
			delete(s.pads, id)
			changed = true
		}
	}
	if changed {
		return s.saveIndex()
	}
	return nil
}

func (s *store) firstLine(id string) string {
	f, err := os.Open(s.path(id))
	if err != nil {
		return "Untitled"
	}
	defer f.Close()
	buf := make([]byte, 512)
	n, _ := io.ReadFull(f, buf)
	return titleFrom("", strings.ToValidUTF8(string(buf[:n]), ""))
}

// validID accepts only what web.NewID makes: 16 URL-safe base64
// characters. Anything else never reaches the file system.
func validID(id string) bool {
	if len(id) != 16 {
		return false
	}
	for _, c := range id {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_':
		default:
			return false
		}
	}
	return true
}

func (s *store) path(id string) string { return filepath.Join(s.dir, id+".txt") }

// saveIndex writes the index. The caller holds mu (or owns s).
func (s *store) saveIndex() error {
	list := make([]meta, 0, len(s.pads))
	for _, m := range s.pads {
		list = append(list, m)
	}
	slices.SortFunc(list, func(a, b meta) int { return strings.Compare(a.ID, b.ID) })
	raw, err := json.Marshal(list)
	if err != nil {
		return err
	}
	return web.AtomicWrite(s.index, raw, 0o600)
}

// list returns every pad, most recently changed first.
func (s *store) list() []meta {
	s.mu.Lock()
	out := make([]meta, 0, len(s.pads))
	for _, m := range s.pads {
		out = append(out, m)
	}
	s.mu.Unlock()
	slices.SortFunc(out, func(a, b meta) int {
		if c := b.Updated.Compare(a.Updated); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

func (s *store) get(id string) (meta, bool) {
	if !validID(id) {
		return meta{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.pads[id]
	return m, ok
}

// read returns a pad's text.
func (s *store) read(id string) (meta, string, error) {
	m, ok := s.get(id)
	if !ok {
		return meta{}, "", errNotFound
	}
	raw, err := os.ReadFile(s.path(id))
	if err != nil {
		return meta{}, "", err
	}
	return m, string(raw), nil
}

// open returns the pad's file for streaming.
func (s *store) open(id string) (meta, *os.File, error) {
	m, ok := s.get(id)
	if !ok {
		return meta{}, nil, errNotFound
	}
	f, err := os.Open(s.path(id))
	return m, f, err
}

// checkText makes sure text is plain text the editor can show.
func checkText(text string) error {
	if len(text) > maxPad {
		return errTooLarge
	}
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return errNotText
	}
	return nil
}

// save creates a pad (id "") or replaces one, and returns its id.
func (s *store) save(id, title, text string, mono bool) (string, error) {
	if err := checkText(text); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now().UTC()
	m := meta{ID: id, Created: now}
	if id == "" {
		m.ID = web.NewID()
	} else {
		old, ok := s.pads[id]
		if !ok || !validID(id) {
			return "", errNotFound
		}
		m.Created = old.Created
	}
	m.Title = titleFrom(title, text)
	m.Mono = mono
	m.Updated = now
	m.Size = len(text)
	if err := web.AtomicWrite(s.path(m.ID), []byte(text), 0o600); err != nil {
		return "", err
	}
	prev, had := s.pads[m.ID]
	s.pads[m.ID] = m
	if err := s.saveIndex(); err != nil {
		if had {
			s.pads[m.ID] = prev
		} else {
			delete(s.pads, m.ID)
		}
		return "", err
	}
	return m.ID, nil
}

func (s *store) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.pads[id]; !ok || !validID(id) {
		return errNotFound
	}
	if err := os.Remove(s.path(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	delete(s.pads, id)
	return s.saveIndex()
}

// hit is a search result: the pad and the first line that matched, if the
// match was in the text.
type hit struct {
	meta
	Line string
}

// search finds pads whose title or text contains q, ignoring case. Pads
// are read one line at a time, so memory stays small however many there are.
func (s *store) search(q string) []hit {
	q = strings.ToLower(strings.TrimSpace(q))
	var out []hit
	if q == "" {
		return out
	}
	buf := make([]byte, 64<<10)
	for _, m := range s.list() {
		if strings.Contains(strings.ToLower(m.Title), q) {
			out = append(out, hit{meta: m})
			continue
		}
		if line, ok := s.grep(m.ID, q, buf); ok {
			out = append(out, hit{meta: m, Line: line})
		}
	}
	return out
}

func (s *store) grep(id, q string, buf []byte) (string, bool) {
	f, err := os.Open(s.path(id))
	if err != nil {
		return "", false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(buf, maxPad+1)
	for sc.Scan() {
		line := sc.Text()
		if i := strings.Index(strings.ToLower(line), q); i >= 0 {
			return snippet(line, i), true
		}
	}
	return "", false
}

// snippet cuts a long line down to the part around the match.
func snippet(line string, at int) string {
	const width = 120
	line = strings.TrimSpace(strings.ReplaceAll(line, "\t", " "))
	if len(line) <= width {
		return line
	}
	start := max(0, at-40)
	for start > 0 && !utf8.RuneStart(line[start]) {
		start--
	}
	end := min(len(line), start+width)
	for end < len(line) && !utf8.RuneStart(line[end]) {
		end++
	}
	out := line[start:end]
	if start > 0 {
		out = "…" + out
	}
	if end < len(line) {
		out += "…"
	}
	return out
}

// titleFrom tidies a title, or makes one from the first non-empty line of
// the text when none was given.
func titleFrom(title, text string) string {
	title = strings.Join(strings.Fields(title), " ")
	if title == "" {
		for line := range strings.Lines(text) {
			if t := strings.Join(strings.Fields(line), " "); t != "" {
				title = t
				break
			}
		}
	}
	if title == "" {
		return "Untitled"
	}
	if utf8.RuneCountInString(title) > maxTitle {
		r := []rune(title)
		title = strings.TrimSpace(string(r[:maxTitle-1])) + "…"
	}
	return title
}

// counts is the word, character and line count shown under the editor.
type counts struct{ Words, Chars, Lines int }

func count(text string) counts {
	c := counts{Words: len(strings.Fields(text)), Chars: utf8.RuneCountInString(text)}
	if text != "" {
		c.Lines = strings.Count(text, "\n") + 1
		if strings.HasSuffix(text, "\n") {
			c.Lines--
		}
	}
	return c
}
