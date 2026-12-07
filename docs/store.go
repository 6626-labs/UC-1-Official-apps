package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Limits. A document's JSON holds text and structure only; pictures are
// separate files, so even a long report stays well under maxDoc.
const (
	maxDoc        = 6 << 20  // document.json
	maxText       = 2 << 20  // text.txt, the plain text kept for search
	maxPreview    = 4 << 10  // the card preview the editor sends
	maxImage      = 8 << 20  // one picture
	maxImages     = 400      // pictures per document
	maxTitle      = 120      // characters
	maxFolders    = 200      // folders
	maxDocs       = 5000     // documents, deleted ones included
	maxAutoVers   = 20       // automatic versions kept per document
	maxNamedVers  = 50       // named versions kept per document
	autoEvery     = 10 * time.Minute
	trashKeep     = 30 * 24 * time.Hour
	maxSearchHits = 50
)

var (
	errNotFound = errors.New("not found")
	errConflict = errors.New("changed elsewhere")
	errTooLarge = errors.New("too large")
	errBadInput = errors.New("bad input")
	errFull     = errors.New("full")
)

var (
	idRe    = regexp.MustCompile(`^[A-Za-z0-9_-]{8,40}$`)
	imageRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,40}\.(png|jpg|gif|webp|svg)$`)
)

func validID(id string) bool { return idRe.MatchString(id) }

// meta is what the library shows about a document. Each document keeps its
// own meta.json next to its content, so an autosave rewrites only its own
// small files and listing never reads document bodies.
type meta struct {
	ID       string          `json:"id"`
	Title    string          `json:"title"`
	Folder   string          `json:"folder,omitempty"`
	Created  time.Time       `json:"created"`
	Updated  time.Time       `json:"updated"`
	Deleted  *time.Time      `json:"deleted,omitempty"`
	Rev      int64           `json:"rev"`
	Size     int64           `json:"size"`
	Words    int             `json:"words"`
	Page     string          `json:"page,omitempty"`
	Preview  json.RawMessage `json:"preview,omitempty"`
	LastAuto time.Time       `json:"lastAuto,omitzero"`
}

type folder struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	Created time.Time `json:"created"`
}

type version struct {
	ID   string    `json:"id"`
	Time time.Time `json:"time"`
	Name string    `json:"name,omitempty"`
	Auto bool      `json:"auto,omitempty"`
	Size int64     `json:"size"`
}

// store keeps documents on disk:
//
//	folders.json
//	docs/<id>/meta.json        title, dates, revision, card preview
//	docs/<id>/document.json    the document (format described in README)
//	docs/<id>/text.txt         plain text, for search
//	docs/<id>/img/<name>       pictures
//	docs/<id>/versions.json    version list
//	docs/<id>/versions/<v>.json
//
// Every file is written with web.AtomicWrite. One mutex serialises writes;
// the device has one owner editing one or two documents at a time.
type store struct {
	mu      sync.Mutex
	dir     string
	docs    map[string]*meta
	folders []folder
	now     func() time.Time
}

func openStore(dir string) (*store, error) {
	s := &store{dir: dir, docs: map[string]*meta{}, now: time.Now}
	if err := os.MkdirAll(filepath.Join(dir, "docs"), 0o700); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(dir, "folders.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if len(raw) > 0 {
		var f struct {
			Folders []folder `json:"folders"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			return nil, err
		}
		for _, fo := range f.Folders {
			if validID(fo.ID) {
				s.folders = append(s.folders, fo)
			}
		}
	}
	_ = os.Remove(filepath.Join(dir, "folders.json.tmp"))
	entries, err := os.ReadDir(filepath.Join(dir, "docs"))
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if !e.IsDir() || !validID(e.Name()) {
			continue
		}
		s.load(e.Name())
	}
	s.purgeOld()
	return s, nil
}

// load reads one document's meta, cleaning up what an interrupted write
// left behind. A document whose meta.json is missing (a create cut short)
// but whose content exists gets a fresh meta.
func (s *store) load(id string) {
	d := s.docDir(id)
	for _, sub := range []string{"", "img", "versions"} {
		ents, _ := os.ReadDir(filepath.Join(d, sub))
		for _, e := range ents {
			if strings.HasSuffix(e.Name(), ".tmp") {
				_ = os.Remove(filepath.Join(d, sub, e.Name()))
			}
		}
	}
	var m meta
	raw, err := os.ReadFile(filepath.Join(d, "meta.json"))
	if err == nil && json.Unmarshal(raw, &m) == nil && m.ID == id {
		s.docs[id] = &m
		return
	}
	info, err := os.Stat(filepath.Join(d, "document.json"))
	if err != nil {
		// Nothing usable: a create that never wrote its content.
		_ = os.RemoveAll(d)
		return
	}
	m = meta{ID: id, Title: "Recovered document", Created: info.ModTime(), Updated: info.ModTime(), Rev: 1, Size: info.Size()}
	s.docs[id] = &m
	_ = s.writeMeta(&m)
}

// purgeOld empties documents deleted more than 30 days ago. It runs at
// start only: the UC-1 does no background work.
func (s *store) purgeOld() {
	cut := s.now().Add(-trashKeep)
	for id, m := range s.docs {
		if m.Deleted != nil && m.Deleted.Before(cut) {
			_ = os.RemoveAll(s.docDir(id))
			delete(s.docs, id)
		}
	}
}

func (s *store) docDir(id string) string { return filepath.Join(s.dir, "docs", id) }

func (s *store) writeMeta(m *meta) error {
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(s.docDir(m.ID), "meta.json"), raw, 0o600)
}

func (s *store) writeFolders() error {
	raw, err := json.Marshal(map[string]any{"format": 1, "folders": s.folders})
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(s.dir, "folders.json"), raw, 0o600)
}

func cleanTitle(t string) string {
	t = strings.Join(strings.Fields(strings.ToValidUTF8(t, "")), " ")
	if utf8.RuneCountInString(t) > maxTitle {
		t = string([]rune(t)[:maxTitle])
	}
	if t == "" {
		t = "Untitled"
	}
	return t
}

func (s *store) folderExists(id string) bool {
	return slices.ContainsFunc(s.folders, func(f folder) bool { return f.ID == id })
}

// library returns folders, live documents and deleted ones, newest first.
func (s *store) library() (folders []folder, docs, deleted []meta) {
	s.mu.Lock()
	defer s.mu.Unlock()
	folders = slices.Clone(s.folders)
	for _, m := range s.docs {
		if m.Deleted != nil {
			deleted = append(deleted, *m)
		} else {
			docs = append(docs, *m)
		}
	}
	byUpdated := func(a, b meta) int { return b.Updated.Compare(a.Updated) }
	slices.SortFunc(docs, byUpdated)
	slices.SortFunc(deleted, byUpdated)
	return
}

func (s *store) get(id string) (meta, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.docs[id]
	if !ok {
		return meta{}, false
	}
	return *m, true
}

// validDocument checks the document envelope: a JSON object with a known
// format number. The structure inside belongs to the editor.
func validDocument(doc []byte) error {
	if len(doc) == 0 || len(doc) > maxDoc {
		return errTooLarge
	}
	var env struct {
		Format int `json:"format"`
	}
	if !json.Valid(doc) || json.Unmarshal(doc, &env) != nil || env.Format < 1 || env.Format > 1 {
		return errBadInput
	}
	return nil
}

func validPreview(p json.RawMessage) json.RawMessage {
	if len(p) == 0 || len(p) > maxPreview || !json.Valid(p) || p[0] != '[' {
		return nil
	}
	var buf bytes.Buffer
	if json.Compact(&buf, p) != nil {
		return nil
	}
	return buf.Bytes()
}

var pageRe = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)

// saveReq is what the editor sends on create and autosave.
type saveReq struct {
	Title   string          `json:"title"`
	Folder  string          `json:"folder"`
	Base    int64           `json:"base"`
	Force   bool            `json:"force"`
	Words   int             `json:"words"`
	Page    string          `json:"page"`
	Preview json.RawMessage `json:"preview"`
	Text    string          `json:"text"`
	Doc     json.RawMessage `json:"doc"`
}

func (s *store) apply(m *meta, req *saveReq) {
	m.Title = cleanTitle(req.Title)
	if req.Words >= 0 && req.Words < 1<<28 {
		m.Words = req.Words
	}
	if pageRe.MatchString(req.Page) {
		m.Page = req.Page
	}
	m.Preview = validPreview(req.Preview)
}

func truncText(t string) []byte {
	if len(t) > maxText {
		t = strings.ToValidUTF8(t[:maxText], "")
	}
	return []byte(t)
}

func (s *store) create(req *saveReq) (meta, error) {
	if err := validDocument(req.Doc); err != nil {
		return meta{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.docs) >= maxDocs {
		return meta{}, errFull
	}
	if req.Folder != "" && !s.folderExists(req.Folder) {
		req.Folder = ""
	}
	now := s.now().UTC()
	m := &meta{ID: web.NewID(), Folder: req.Folder, Created: now, Updated: now, Rev: 1, Size: int64(len(req.Doc))}
	s.apply(m, req)
	d := s.docDir(m.ID)
	if err := os.MkdirAll(filepath.Join(d, "img"), 0o700); err != nil {
		return meta{}, err
	}
	// Content first, meta last: load() recovers a document without meta.
	if err := web.AtomicWrite(filepath.Join(d, "document.json"), req.Doc, 0o600); err != nil {
		_ = os.RemoveAll(d)
		return meta{}, err
	}
	_ = web.AtomicWrite(filepath.Join(d, "text.txt"), truncText(req.Text), 0o600)
	if err := s.writeMeta(m); err != nil {
		_ = os.RemoveAll(d)
		return meta{}, err
	}
	s.docs[m.ID] = m
	return *m, nil
}

// save replaces a document's content. base is the revision the editor
// started from; a different current revision means another window saved
// in between, and the save is refused unless forced.
func (s *store) save(id string, req *saveReq) (meta, error) {
	if err := validDocument(req.Doc); err != nil {
		return meta{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.docs[id]
	if !ok || m.Deleted != nil {
		return meta{}, errNotFound
	}
	if !req.Force && req.Base != m.Rev {
		return *m, errConflict
	}
	d := s.docDir(id)
	now := s.now().UTC()
	// Keep the previous content as an automatic version every ten minutes
	// of editing, so a bad edit can be undone after the editor is closed.
	if now.Sub(m.LastAuto) >= autoEvery {
		if _, err := s.snapshot(id, "", true); err == nil {
			m.LastAuto = now
		}
	}
	if err := web.AtomicWrite(filepath.Join(d, "document.json"), req.Doc, 0o600); err != nil {
		return meta{}, err
	}
	_ = web.AtomicWrite(filepath.Join(d, "text.txt"), truncText(req.Text), 0o600)
	s.apply(m, req)
	m.Rev++
	m.Updated = now
	m.Size = int64(len(req.Doc))
	if err := s.writeMeta(m); err != nil {
		return meta{}, err
	}
	return *m, nil
}

// open returns the document's file for streaming, with its meta.
func (s *store) open(id string) (meta, *os.File, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.docs[id]
	if !ok {
		return meta{}, nil, errNotFound
	}
	f, err := os.Open(filepath.Join(s.docDir(id), "document.json"))
	if err != nil {
		return meta{}, nil, err
	}
	return *m, f, nil
}

func (s *store) update(id string, fn func(m *meta) error) (meta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.docs[id]
	if !ok {
		return meta{}, errNotFound
	}
	old := *m
	if err := fn(m); err != nil {
		*m = old
		return meta{}, err
	}
	if err := s.writeMeta(m); err != nil {
		*m = old
		return meta{}, err
	}
	return *m, nil
}

func (s *store) rename(id, title string) (meta, error) {
	return s.update(id, func(m *meta) error {
		m.Title = cleanTitle(title)
		return nil
	})
}

func (s *store) move(id, folderID string) (meta, error) {
	return s.update(id, func(m *meta) error {
		if folderID != "" && !s.folderExists(folderID) {
			return errNotFound
		}
		m.Folder = folderID
		return nil
	})
}

// trash moves a document to Recently deleted; restore brings it back.
func (s *store) trash(id string) (meta, error) {
	return s.update(id, func(m *meta) error {
		if m.Deleted == nil {
			t := s.now().UTC()
			m.Deleted = &t
		}
		return nil
	})
}

func (s *store) restore(id string) (meta, error) {
	return s.update(id, func(m *meta) error {
		m.Deleted = nil
		if m.Folder != "" && !s.folderExists(m.Folder) {
			m.Folder = ""
		}
		return nil
	})
}

// purge removes a document from Recently deleted for good.
func (s *store) purge(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.docs[id]
	if !ok || m.Deleted == nil {
		return errNotFound
	}
	if err := os.RemoveAll(s.docDir(id)); err != nil {
		return err
	}
	delete(s.docs, id)
	return nil
}

func (s *store) emptyTrash() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for id, m := range s.docs {
		if m.Deleted == nil {
			continue
		}
		if err := os.RemoveAll(s.docDir(id)); err != nil {
			return n, err
		}
		delete(s.docs, id)
		n++
	}
	return n, nil
}

// duplicate copies a document with its pictures (not its versions).
func (s *store) duplicate(id string) (meta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	src, ok := s.docs[id]
	if !ok || src.Deleted != nil {
		return meta{}, errNotFound
	}
	if len(s.docs) >= maxDocs {
		return meta{}, errFull
	}
	now := s.now().UTC()
	m := *src
	m.ID, m.Created, m.Updated, m.Rev, m.LastAuto = web.NewID(), now, now, 1, time.Time{}
	m.Title = cleanTitle(src.Title + " copy")
	from, to := s.docDir(id), s.docDir(m.ID)
	if err := os.MkdirAll(filepath.Join(to, "img"), 0o700); err != nil {
		return meta{}, err
	}
	fail := func(err error) (meta, error) { _ = os.RemoveAll(to); return meta{}, err }
	for _, name := range []string{"document.json", "text.txt"} {
		if err := copyFile(filepath.Join(from, name), filepath.Join(to, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fail(err)
		}
	}
	imgs, _ := os.ReadDir(filepath.Join(from, "img"))
	for _, e := range imgs {
		if imageRe.MatchString(e.Name()) {
			if err := copyFile(filepath.Join(from, "img", e.Name()), filepath.Join(to, "img", e.Name())); err != nil {
				return fail(err)
			}
		}
	}
	if err := s.writeMeta(&m); err != nil {
		return fail(err)
	}
	s.docs[m.ID] = &m
	return m, nil
}

// copyFile streams src into a temporary file next to dst, syncs it and
// renames it into place.
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	return writeStream(dst, in, -1)
}

// writeStream copies r into path atomically, refusing more than limit
// bytes (limit < 0: no limit).
func writeStream(path string, r io.Reader, limit int64) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if limit >= 0 {
		r = io.LimitReader(r, limit+1)
	}
	n, err := io.Copy(f, r)
	if err == nil && limit >= 0 && n > limit {
		err = errTooLarge
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

// ---- folders ---------------------------------------------------------------

func (s *store) addFolder(name string) (folder, error) {
	name = cleanTitle(name)
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.folders) >= maxFolders {
		return folder{}, errFull
	}
	f := folder{ID: web.NewID(), Name: name, Created: s.now().UTC()}
	s.folders = append(s.folders, f)
	if err := s.writeFolders(); err != nil {
		s.folders = s.folders[:len(s.folders)-1]
		return folder{}, err
	}
	return f, nil
}

func (s *store) renameFolder(id, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.IndexFunc(s.folders, func(f folder) bool { return f.ID == id })
	if i < 0 {
		return errNotFound
	}
	old := s.folders[i].Name
	s.folders[i].Name = cleanTitle(name)
	if err := s.writeFolders(); err != nil {
		s.folders[i].Name = old
		return err
	}
	return nil
}

// deleteFolder removes a folder; its documents move to the top level.
func (s *store) deleteFolder(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.IndexFunc(s.folders, func(f folder) bool { return f.ID == id })
	if i < 0 {
		return errNotFound
	}
	for _, m := range s.docs {
		if m.Folder == id {
			m.Folder = ""
			if err := s.writeMeta(m); err != nil {
				return err
			}
		}
	}
	s.folders = slices.Delete(s.folders, i, i+1)
	return s.writeFolders()
}

// ---- search ----------------------------------------------------------------

type hit struct {
	meta
	Snippet string `json:"snippet,omitempty"`
}

// search finds documents whose title or text contains q (case-insensitive).
// Texts are read one at a time, so memory stays at one text.txt.
func (s *store) search(q string) []hit {
	q = strings.ToLower(strings.TrimSpace(q))
	if q == "" {
		return nil
	}
	_, docs, _ := s.library()
	var hits []hit
	for _, m := range docs {
		if len(hits) >= maxSearchHits {
			break
		}
		if strings.Contains(strings.ToLower(m.Title), q) {
			hits = append(hits, hit{meta: m})
			continue
		}
		if snip, ok := s.findInText(m.ID, q); ok {
			hits = append(hits, hit{meta: m, Snippet: snip})
		}
	}
	return hits
}

func (s *store) findInText(id, q string) (string, bool) {
	f, err := os.Open(filepath.Join(s.docDir(id), "text.txt"))
	if err != nil {
		return "", false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), maxText+1)
	for sc.Scan() {
		line := sc.Text()
		low := strings.ToLower(line)
		i := strings.Index(low, q)
		if i < 0 || len(low) != len(line) {
			if i < 0 {
				continue
			}
			// Lower-casing changed byte lengths: show the line start.
			i = 0
		}
		return snippet(line, i, len(q)), true
	}
	return "", false
}

// snippet cuts about 120 characters of line around byte offset i.
func snippet(line string, i, n int) string {
	start, end := max(0, i-50), min(len(line), i+n+70)
	for start > 0 && !utf8.RuneStart(line[start]) {
		start--
	}
	for end < len(line) && !utf8.RuneStart(line[end]) {
		end++
	}
	out := strings.TrimSpace(line[start:end])
	if start > 0 {
		out = "…" + out
	}
	if end < len(line) {
		out += "…"
	}
	return out
}

// ---- pictures --------------------------------------------------------------

var imageTypes = map[string]string{
	"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "svg": "image/svg+xml",
}

// sniffImage recognises the picture formats the editor accepts by their
// first bytes, never trusting the name or the declared type.
func sniffImage(head []byte) string {
	switch {
	case bytes.HasPrefix(head, []byte("\x89PNG\r\n\x1a\n")):
		return "png"
	case bytes.HasPrefix(head, []byte("\xff\xd8\xff")):
		return "jpg"
	case bytes.HasPrefix(head, []byte("GIF87a")), bytes.HasPrefix(head, []byte("GIF89a")):
		return "gif"
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP":
		return "webp"
	}
	t := bytes.TrimLeft(head, " \t\r\n\xef\xbb\xbf")
	if bytes.HasPrefix(t, []byte("<svg")) || (bytes.HasPrefix(t, []byte("<?xml")) && bytes.Contains(head, []byte("<svg"))) {
		return "svg"
	}
	return ""
}

func (s *store) addImage(id string, r io.Reader) (string, error) {
	s.mu.Lock()
	m, ok := s.docs[id]
	deleted := ok && m.Deleted != nil
	s.mu.Unlock()
	if !ok || deleted {
		return "", errNotFound
	}
	dir := filepath.Join(s.docDir(id), "img")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if ents, _ := os.ReadDir(dir); len(ents) >= maxImages {
		return "", errFull
	}
	br := bufio.NewReaderSize(r, 4096)
	head, _ := br.Peek(512)
	ext := sniffImage(head)
	if ext == "" {
		return "", errBadInput
	}
	name := web.NewID() + "." + ext
	if err := writeStream(filepath.Join(dir, name), br, maxImage); err != nil {
		return "", err
	}
	return name, nil
}

func (s *store) openImage(id, name string) (*os.File, string, error) {
	if !validID(id) || !imageRe.MatchString(name) {
		return nil, "", errNotFound
	}
	if _, ok := s.get(id); !ok {
		return nil, "", errNotFound
	}
	f, err := os.Open(filepath.Join(s.docDir(id), "img", name))
	if err != nil {
		return nil, "", errNotFound
	}
	return f, imageTypes[name[strings.LastIndexByte(name, '.')+1:]], nil
}

// ---- versions --------------------------------------------------------------

func (s *store) readVersions(id string) []version {
	raw, err := os.ReadFile(filepath.Join(s.docDir(id), "versions.json"))
	if err != nil {
		return nil
	}
	var list []version
	_ = json.Unmarshal(raw, &list)
	return list
}

func (s *store) writeVersions(id string, list []version) error {
	raw, err := json.Marshal(list)
	if err != nil {
		return err
	}
	return web.AtomicWrite(filepath.Join(s.docDir(id), "versions.json"), raw, 0o600)
}

// snapshot copies the current content into a new version. Callers hold mu.
// Old automatic versions beyond the last 20 are dropped; named versions
// stay until 50 of them exist.
func (s *store) snapshot(id, name string, auto bool) (version, error) {
	d := s.docDir(id)
	if err := os.MkdirAll(filepath.Join(d, "versions"), 0o700); err != nil {
		return version{}, err
	}
	list := s.readVersions(id)
	if !auto {
		named := 0
		for _, v := range list {
			if !v.Auto {
				named++
			}
		}
		if named >= maxNamedVers {
			return version{}, errFull
		}
	}
	v := version{ID: web.NewID(), Time: s.now().UTC(), Name: name, Auto: auto}
	dst := filepath.Join(d, "versions", v.ID+".json")
	if err := copyFile(filepath.Join(d, "document.json"), dst); err != nil {
		return version{}, err
	}
	if info, err := os.Stat(dst); err == nil {
		v.Size = info.Size()
	}
	list = append([]version{v}, list...)
	autos := 0
	kept := list[:0]
	for _, x := range list {
		if x.Auto {
			autos++
			if autos > maxAutoVers {
				_ = os.Remove(filepath.Join(d, "versions", x.ID+".json"))
				continue
			}
		}
		kept = append(kept, x)
	}
	if err := s.writeVersions(id, kept); err != nil {
		return version{}, err
	}
	return v, nil
}

func (s *store) versions(id string) ([]version, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.docs[id]; !ok {
		return nil, errNotFound
	}
	list := s.readVersions(id)
	if list == nil {
		list = []version{}
	}
	return list, nil
}

func (s *store) saveVersion(id, name string) (version, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m, ok := s.docs[id]; !ok || m.Deleted != nil {
		return version{}, errNotFound
	}
	name = cleanTitle(name)
	return s.snapshot(id, name, false)
}

func (s *store) openVersion(id, vid string) (*os.File, error) {
	if !validID(id) || !validID(vid) {
		return nil, errNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.docs[id]; !ok {
		return nil, errNotFound
	}
	if !slices.ContainsFunc(s.readVersions(id), func(v version) bool { return v.ID == vid }) {
		return nil, errNotFound
	}
	return os.Open(filepath.Join(s.docDir(id), "versions", vid+".json"))
}

// restoreVersion keeps the current content as a version named "Before
// restoring", then makes the chosen version current.
func (s *store) restoreVersion(id, vid string) (meta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.docs[id]
	if !ok || m.Deleted != nil || !validID(vid) {
		return meta{}, errNotFound
	}
	list := s.readVersions(id)
	i := slices.IndexFunc(list, func(v version) bool { return v.ID == vid })
	if i < 0 {
		return meta{}, errNotFound
	}
	if _, err := s.snapshot(id, "Before restoring "+list[i].Time.Format("Jan 2 15:04"), true); err != nil {
		return meta{}, err
	}
	d := s.docDir(id)
	if err := copyFile(filepath.Join(d, "versions", vid+".json"), filepath.Join(d, "document.json")); err != nil {
		return meta{}, err
	}
	if info, err := os.Stat(filepath.Join(d, "document.json")); err == nil {
		m.Size = info.Size()
	}
	m.Rev++
	m.Updated = s.now().UTC()
	if err := s.writeMeta(m); err != nil {
		return meta{}, err
	}
	return *m, nil
}

func (s *store) deleteVersion(id, vid string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.docs[id]; !ok {
		return errNotFound
	}
	list := s.readVersions(id)
	i := slices.IndexFunc(list, func(v version) bool { return v.ID == vid })
	if i < 0 {
		return errNotFound
	}
	_ = os.Remove(filepath.Join(s.docDir(id), "versions", vid+".json"))
	return s.writeVersions(id, slices.Delete(list, i, i+1))
}
