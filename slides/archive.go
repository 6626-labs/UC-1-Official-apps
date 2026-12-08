package main

import (
	"archive/zip"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// A .uc1slides file is a ZIP of the deck exactly as the device keeps it:
// deck.json, meta.json, thumb.<ext> and media/<name>. Exporting and
// importing one only moves bytes; .pptx conversion happens in the browser.

// WriteArchive streams a deck as a .uc1slides archive.
func (u *userStore) WriteArchive(id string, w io.Writer) error {
	u.s.mu.Lock()
	lib, err := u.load()
	var e Entry
	if err == nil {
		var p *Entry
		p, err = u.entry(lib, id)
		if p != nil {
			e = *p
		}
	}
	u.s.mu.Unlock()
	if err != nil {
		return err
	}
	dir := u.deckDir(id)
	zw := zip.NewWriter(w)
	meta, _ := json.Marshal(DeckMeta{Title: e.Title, Slides: e.Slides, Text: e.Text})
	if f, err := zw.Create("meta.json"); err == nil {
		_, _ = f.Write(meta)
	}
	add := func(name, path string, method uint16) error {
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		f, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: method})
		if err != nil {
			return err
		}
		_, err = io.Copy(f, in)
		return err
	}
	if err := add("deck.json", filepath.Join(dir, "deck.json"), zip.Deflate); err != nil {
		return err
	}
	if e.ThumbExt != "" {
		_ = add("thumb."+e.ThumbExt, filepath.Join(dir, "thumb."+e.ThumbExt), zip.Store)
	}
	ents, _ := os.ReadDir(filepath.Join(dir, "media"))
	for _, m := range ents {
		ext, ok := validMediaName(m.Name())
		if !ok {
			continue
		}
		method := zip.Store // pictures and videos are already compressed
		if ext == "svg" {
			method = zip.Deflate
		}
		if err := add("media/"+m.Name(), filepath.Join(dir, "media", m.Name()), method); err != nil {
			return err
		}
	}
	return zw.Close()
}

// PutUpload receives one chunk of an archive being imported. token names
// the upload; chunks arrive in order.
func (u *userStore) PutUpload(token string, offset, size int64, chunk io.Reader) (bool, error) {
	if !idRe.MatchString(token) || offset < 0 || size <= 0 {
		return false, errBadInput
	}
	if size > maxImport {
		return false, errTooBig
	}
	dir := filepath.Join(u.dir, "uploads")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return false, err
	}
	part := filepath.Join(dir, token+".part")
	if offset == 0 {
		// One import at a time per person: drop any abandoned one.
		old, _ := os.ReadDir(dir)
		for _, o := range old {
			_ = os.Remove(filepath.Join(dir, o.Name()))
		}
	}
	have := int64(0)
	if info, err := os.Stat(part); err == nil {
		have = info.Size()
	}
	if have != offset {
		return false, errConflict
	}
	f, err := os.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return false, err
	}
	n, err := io.Copy(f, io.LimitReader(chunk, size-offset+1))
	if err == nil && offset+n > size {
		err = errTooBig
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(part)
		return false, err
	}
	return offset+n == size, nil
}

// ImportUpload turns a fully received archive into a new deck.
func (u *userStore) ImportUpload(token, folder string) (*Entry, error) {
	if !idRe.MatchString(token) {
		return nil, errBadInput
	}
	part := filepath.Join(u.dir, "uploads", token+".part")
	defer os.Remove(part)
	zr, err := zip.OpenReader(part)
	if err != nil {
		return nil, errBadInput
	}
	defer zr.Close()
	var deckFile *zip.File
	var meta DeckMeta
	for _, f := range zr.File {
		switch {
		case f.Name == "deck.json":
			deckFile = f
		case f.Name == "meta.json" && f.UncompressedSize64 < 64<<10:
			if rc, err := f.Open(); err == nil {
				_ = json.NewDecoder(io.LimitReader(rc, 64<<10)).Decode(&meta)
				rc.Close()
			}
		}
	}
	if deckFile == nil {
		return nil, errBadInput
	}
	data, err := readZipFile(deckFile, maxDeck)
	if err != nil {
		return nil, err
	}
	e, err := u.Create(data, meta, folder)
	if err != nil {
		return nil, err
	}
	dir := u.deckDir(e.ID)
	fail := func(err error) (*Entry, error) {
		_, _ = u.Trash(e.ID, true)
		_, _ = u.Purge(e.ID)
		return nil, err
	}
	var total int64
	for _, f := range zr.File {
		switch {
		case strings.HasPrefix(f.Name, "media/"):
			name := strings.TrimPrefix(f.Name, "media/")
			ext, ok := validMediaName(name)
			if !ok {
				continue
			}
			limit := int64(maxImage)
			if isVideo(ext) {
				limit = maxVideo
			}
			n, err := extract(f, filepath.Join(dir, "media", name), limit)
			if err != nil {
				return fail(err)
			}
			if total += n; total > maxDeckMedia {
				return fail(errTooBig)
			}
		case strings.HasPrefix(f.Name, "thumb."):
			ext := strings.TrimPrefix(f.Name, "thumb.")
			for ctype, x := range thumbTypes {
				if x == ext {
					if data, err := readZipFile(f, maxThumb); err == nil {
						if ne, err := u.SetThumb(e.ID, ctype, data); err == nil {
							e = ne
						}
					}
				}
			}
		}
	}
	syncDir(filepath.Join(dir, "media"))
	return e, nil
}

func readZipFile(f *zip.File, limit int64) ([]byte, error) {
	if f.UncompressedSize64 > uint64(limit) {
		return nil, errTooBig
	}
	rc, err := f.Open()
	if err != nil {
		return nil, errBadInput
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, errBadInput
	}
	if int64(len(data)) > limit {
		return nil, errTooBig
	}
	return data, nil
}

func extract(f *zip.File, to string, limit int64) (int64, error) {
	if f.UncompressedSize64 > uint64(limit) {
		return 0, errTooBig
	}
	rc, err := f.Open()
	if err != nil {
		return 0, errBadInput
	}
	defer rc.Close()
	out, err := os.OpenFile(to+".tmp", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, io.LimitReader(rc, limit+1))
	if err == nil && n > limit {
		err = errTooBig
	}
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(to + ".tmp")
		return 0, err
	}
	return n, os.Rename(to+".tmp", to)
}

// newToken is the id of an archive upload.
func newToken() string { return web.NewID() }
