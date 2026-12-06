package main

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Limits keep the file, the page and the memory use small.
const (
	maxText  = 500  // characters in a task
	maxNote  = 2000 // characters in a note
	maxName  = 60   // characters in a list name
	maxLists = 50
	maxTasks = 2000 // tasks in one list
)

type task struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	Done bool   `json:"done,omitempty"`
	Due  string `json:"due,omitempty"` // YYYY-MM-DD
	Note string `json:"note,omitempty"`
}

type list struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Tasks []task `json:"tasks"`
}

type data struct {
	Version int     `json:"version"`
	Lists   []*list `json:"lists"`
}

// userError is a problem with what the user typed; its text is shown as is.
type userError string

func (e userError) Error() string { return string(e) }

var errNotFound = errors.New("not found")

// store keeps every list in one small JSON file. Each change rewrites the
// file atomically, so a power loss leaves the old or the new version.
type store struct {
	mu   sync.Mutex
	path string
	d    data
	raw  []byte // what is on disk, to roll back a change that could not be saved
}

func openStore(path string) (*store, error) {
	s := &store{path: path}
	raw, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		s.d = data{Version: 1}
	case err != nil:
		return nil, err
	default:
		if err := json.Unmarshal(raw, &s.d); err != nil {
			// Never overwrite a file we cannot read: it is the user's data.
			return nil, err
		}
		s.raw = raw
	}
	if len(s.d.Lists) == 0 {
		s.d.Lists = []*list{{ID: web.NewID(), Name: "Inbox"}}
		if err := s.save(); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func (s *store) save() error {
	raw, err := json.Marshal(&s.d)
	if err != nil {
		return err
	}
	if err := web.AtomicWrite(s.path, raw, 0o600); err != nil {
		return err
	}
	s.raw = raw
	return nil
}

// update runs fn on the data and saves the result. When fn fails or the
// file cannot be written, the data goes back to what is on disk.
func (s *store) update(fn func(d *data) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	err := fn(&s.d)
	if err == nil {
		err = s.save()
	}
	if err != nil {
		var old data
		if s.raw != nil && json.Unmarshal(s.raw, &old) == nil {
			s.d = old
		}
	}
	return err
}

// view runs fn with the data locked for reading.
func (s *store) view(fn func(d *data)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&s.d)
}

func (d *data) list(id string) (*list, error) {
	for _, l := range d.Lists {
		if l.ID == id {
			return l, nil
		}
	}
	return nil, errNotFound
}

func (l *list) index(id string) int {
	for i := range l.Tasks {
		if l.Tasks[i].ID == id {
			return i
		}
	}
	return -1
}

func (l *list) left() int {
	n := 0
	for _, t := range l.Tasks {
		if !t.Done {
			n++
		}
	}
	return n
}

// Operations. Each runs inside store.update.

func addList(d *data, name string) (string, error) {
	name, err := clean(name, maxName, false, "Give the list a name.", "Keep list names under 60 characters.")
	if err != nil {
		return "", err
	}
	if len(d.Lists) >= maxLists {
		return "", userError("You already have 50 lists. Delete one first.")
	}
	l := &list{ID: web.NewID(), Name: name}
	d.Lists = append(d.Lists, l)
	return l.ID, nil
}

func renameList(d *data, id, name string) error {
	l, err := d.list(id)
	if err != nil {
		return err
	}
	name, err = clean(name, maxName, false, "Give the list a name.", "Keep list names under 60 characters.")
	if err != nil {
		return err
	}
	l.Name = name
	return nil
}

func deleteList(d *data, id string) error {
	for i, l := range d.Lists {
		if l.ID == id {
			if len(d.Lists) == 1 {
				return userError("Keep at least one list. Rename this one or clear its tasks instead.")
			}
			d.Lists = append(d.Lists[:i], d.Lists[i+1:]...)
			return nil
		}
	}
	return errNotFound
}

func addTask(d *data, listID, text string) (string, error) {
	l, err := d.list(listID)
	if err != nil {
		return "", err
	}
	text, err = clean(text, maxText, false, "Type a task first.", "Keep tasks under 500 characters. Put details in the note.")
	if err != nil {
		return "", err
	}
	if len(l.Tasks) >= maxTasks {
		return "", userError("This list is full (2000 tasks). Clear done tasks or start another list.")
	}
	t := task{ID: web.NewID(), Text: text}
	l.Tasks = append(l.Tasks, t)
	return t.ID, nil
}

func editTask(d *data, listID, id, text, due, note string) error {
	l, err := d.list(listID)
	if err != nil {
		return err
	}
	i := l.index(id)
	if i < 0 {
		return errNotFound
	}
	text, err = clean(text, maxText, false, "A task needs some text.", "Keep tasks under 500 characters. Put details in the note.")
	if err != nil {
		return err
	}
	note, err = clean(note, maxNote, true, "", "Keep the note under 2000 characters.")
	if err != nil {
		return err
	}
	due = strings.TrimSpace(due)
	if due != "" {
		if _, err := time.Parse(time.DateOnly, due); err != nil {
			return userError("Enter the due date as YYYY-MM-DD, or leave it empty.")
		}
	}
	t := &l.Tasks[i]
	t.Text, t.Due, t.Note = text, due, note
	return nil
}

func toggleTask(d *data, listID, id string) (bool, error) {
	l, err := d.list(listID)
	if err != nil {
		return false, err
	}
	i := l.index(id)
	if i < 0 {
		return false, errNotFound
	}
	l.Tasks[i].Done = !l.Tasks[i].Done
	return l.Tasks[i].Done, nil
}

func deleteTask(d *data, listID, id string) error {
	l, err := d.list(listID)
	if err != nil {
		return err
	}
	i := l.index(id)
	if i < 0 {
		return errNotFound
	}
	l.Tasks = append(l.Tasks[:i], l.Tasks[i+1:]...)
	return nil
}

// moveTask moves a task one place up (dir -1) or down (dir 1) among the
// tasks the current filter shows, so the move is always visible.
func moveTask(d *data, listID, id string, dir int, f string) error {
	l, err := d.list(listID)
	if err != nil {
		return err
	}
	i := l.index(id)
	if i < 0 {
		return errNotFound
	}
	j := i + dir
	for j >= 0 && j < len(l.Tasks) && !shows(f, l.Tasks[j]) {
		j += dir
	}
	if j < 0 || j >= len(l.Tasks) {
		return nil // already first or last
	}
	t := l.Tasks[i]
	if dir < 0 {
		copy(l.Tasks[j+1:i+1], l.Tasks[j:i])
	} else {
		copy(l.Tasks[i:j], l.Tasks[i+1:j+1])
	}
	l.Tasks[j] = t
	return nil
}

func clearDone(d *data, listID string) (int, error) {
	l, err := d.list(listID)
	if err != nil {
		return 0, err
	}
	kept := l.Tasks[:0]
	for _, t := range l.Tasks {
		if !t.Done {
			kept = append(kept, t)
		}
	}
	n := len(l.Tasks) - len(kept)
	clear(l.Tasks[len(kept):])
	l.Tasks = kept
	return n, nil
}

// shows reports whether filter f (all, active, done) shows t.
func shows(f string, t task) bool {
	switch f {
	case "active":
		return !t.Done
	case "done":
		return t.Done
	}
	return true
}

// clean trims s, drops control characters (keeping line breaks when
// multiline) and checks its length in characters. An empty result is an
// error only when empty is set.
func clean(s string, max int, multiline bool, empty, long string) (string, error) {
	s = strings.ToValidUTF8(s, "")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' && multiline:
			return r
		case r == '\n' || r == '\t' || r == '\r':
			return ' '
		case unicode.IsControl(r):
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if s == "" && empty != "" {
		return "", userError(empty)
	}
	if utf8.RuneCountInString(s) > max {
		return "", userError(long)
	}
	return s, nil
}
