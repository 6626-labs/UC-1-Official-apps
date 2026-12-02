package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// workspace confines every file operation to one directory through os.Root,
// which also refuses symlinks that point outside it.
type workspace struct {
	root *os.Root
}

const (
	maxEditable = 2 << 20 // larger files are offered as downloads
	maxSearch   = 500     // matches returned by one search
	maxFiles    = 20000   // paths returned for quick open
)

var errBadPath = errors.New("that path is not allowed")

// clean validates a slash path relative to the workspace. The first segment
// is the project.
func clean(p string) (string, error) {
	p = strings.Trim(p, "/")
	if p == "" || strings.ContainsAny(p, "\x00\\") {
		return "", errBadPath
	}
	for _, part := range strings.Split(p, "/") {
		if part == "" || part == "." || part == ".." || len(part) > 255 {
			return "", errBadPath
		}
	}
	return p, nil
}

func validName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\\x00") && len(name) <= 255
}

type entry struct {
	Name  string `json:"name"`
	Dir   bool   `json:"dir"`
	Size  int64  `json:"size"`
	MTime string `json:"mtime"`
}

func (w *workspace) projects() ([]string, error) {
	entries, err := fs.ReadDir(w.root.FS(), ".")
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, e := range entries {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			out = append(out, e.Name())
		}
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i]) < strings.ToLower(out[j]) })
	return out, nil
}

func (w *workspace) list(dir string) ([]entry, error) {
	entries, err := fs.ReadDir(w.root.FS(), dir)
	if err != nil {
		return nil, err
	}
	out := []entry{}
	for _, e := range entries {
		info, err := e.Info()
		if err != nil || e.Type()&fs.ModeSymlink != 0 {
			continue
		}
		out = append(out, entry{Name: e.Name(), Dir: e.IsDir(), Size: info.Size(), MTime: stamp(info.ModTime())})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Dir != out[j].Dir {
			return out[i].Dir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

func stamp(t time.Time) string { return strconv.FormatInt(t.UnixNano(), 10) }

var errNotText = errors.New("not a text file")
var errTooBig = errors.New("the file is too large to edit here; download it instead")

func (w *workspace) read(p string) (string, string, error) {
	info, err := w.root.Stat(p)
	if err != nil {
		return "", "", err
	}
	if info.IsDir() {
		return "", "", errNotText
	}
	if info.Size() > maxEditable {
		return "", "", errTooBig
	}
	data, err := w.root.ReadFile(p)
	if err != nil {
		return "", "", err
	}
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return "", "", errNotText
	}
	return string(data), version(data), nil
}

// version identifies a file's content. File timestamps are too coarse on
// Linux (a few milliseconds) to tell two quick saves apart.
func version(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:16])
}

var errConflict = errors.New("the file changed since it was opened")

// write saves content atomically. When base is set it must match the
// file's current modification stamp, so two tabs cannot silently overwrite
// each other.
func (w *workspace) write(p, content, base string) (string, error) {
	if len(content) > maxEditable {
		return "", errTooBig
	}
	if info, err := w.root.Stat(p); err == nil {
		if info.IsDir() {
			return "", errNotText
		}
		if base != "" {
			cur, err := w.root.ReadFile(p)
			if err != nil {
				return "", err
			}
			if version(cur) != base {
				return "", errConflict
			}
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	tmp := p + ".uc1-saving"
	f, err := w.root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := io.WriteString(f, content); err != nil {
		f.Close()
		w.root.Remove(tmp)
		return "", err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		w.root.Remove(tmp)
		return "", err
	}
	f.Close()
	if err := w.root.Rename(tmp, p); err != nil {
		w.root.Remove(tmp)
		return "", err
	}
	return version([]byte(content)), nil
}

func (w *workspace) create(p string) error {
	f, err := w.root.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	return f.Close()
}

func (w *workspace) exists(p string) bool {
	_, err := w.root.Lstat(p)
	return err == nil
}

// walk visits every regular file under dir, skipping .git and other
// dot-directories that are large and rarely wanted in search.
func (w *workspace) walk(dir string, fn func(p string, d fs.DirEntry) error) error {
	return fs.WalkDir(w.root.FS(), dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != dir && (strings.HasPrefix(d.Name(), ".") || d.Name() == "node_modules") {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		return fn(p, d)
	})
}

var errStop = errors.New("stop")

func (w *workspace) files(dir string) ([]string, bool) {
	var out []string
	_ = w.walk(dir, func(p string, _ fs.DirEntry) error {
		if len(out) >= maxFiles {
			return errStop
		}
		out = append(out, p)
		return nil
	})
	return out, len(out) >= maxFiles
}

type match struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

func (w *workspace) search(dir, needle string, matchCase bool) ([]match, bool) {
	if !matchCase {
		needle = strings.ToLower(needle)
	}
	out := []match{}
	truncated := false
	_ = w.walk(dir, func(p string, d fs.DirEntry) error {
		info, err := d.Info()
		if err != nil || info.Size() > maxEditable {
			return nil
		}
		f, err := w.root.Open(p)
		if err != nil {
			return nil
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		n := 0
		for sc.Scan() {
			n++
			line := sc.Bytes()
			if bytes.IndexByte(line, 0) >= 0 {
				return nil // binary
			}
			hay := string(line)
			if !matchCase {
				hay = strings.ToLower(hay)
			}
			if strings.Contains(hay, needle) {
				text := strings.TrimSpace(string(line))
				if len(text) > 200 {
					text = text[:200]
				}
				out = append(out, match{Path: p, Line: n, Text: text})
				if len(out) >= maxSearch {
					truncated = true
					return errStop
				}
			}
		}
		return nil
	})
	return out, truncated
}

// zipDir streams dir as a ZIP archive.
func (w *workspace) zipDir(dir string, out io.Writer) error {
	zw := zip.NewWriter(out)
	prefix := path.Dir(dir)
	err := fs.WalkDir(w.root.FS(), dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return nil
		}
		name := p
		if prefix != "." {
			name = strings.TrimPrefix(p, prefix+"/")
		}
		hdr.Name = name
		hdr.Method = zip.Deflate
		fw, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		f, err := w.root.Open(p)
		if err != nil {
			return nil
		}
		defer f.Close()
		_, err = io.Copy(fw, f)
		return err
	})
	if err != nil {
		return err
	}
	return zw.Close()
}
