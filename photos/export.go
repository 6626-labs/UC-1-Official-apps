package main

import (
	"archive/zip"
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// attachment is a Content-Disposition for a download with a safe name.
func attachment(name string) string {
	return mime.FormatMediaType("attachment", map[string]string{"filename": name})
}

// exportPage shows the chosen photos and the copy options before a ZIP is
// made. Nothing is written; the originals are never changed.
func (a *app) exportPage(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	ids := validIDs(l, allIDs(r), false)
	if len(ids) == 0 {
		redirect(w, r, "./?m=select")
		return
	}
	v := a.base(l, "export", r)
	v.Ids = ids
	v.Count = len(ids)
	v.Back = "./"
	for _, id := range ids {
		if it := l.items[id]; it.Mime == "image/jpeg" || it.Mime == "image/png" {
			v.Strippable = true
		}
	}
	if len(ids) == 1 {
		v.Item = a.itemOf(l, l.items[ids[0]])
	}
	a.render(w, v)
}

// exportZip streams the chosen originals as a ZIP. With strip set, JPEG and
// PNG copies lose their camera, location and other embedded details. The
// stored files are not changed.
func (a *app) exportZip(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	ids := validIDs(l, allIDs(r), false)
	if len(ids) == 0 {
		redirect(w, r, "./?m=select")
		return
	}
	strip := r.FormValue("strip") == "on"
	web.Headers(w, "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", "application/zip")
	name := "photos-" + time.Now().Format("2006-01-02") + ".zip"
	w.Header().Set("Content-Disposition", attachment(name))
	zw := zip.NewWriter(w)
	defer zw.Close()
	used := map[string]bool{}
	for _, id := range ids {
		it, ok := l.cloneItem(id)
		if !ok {
			continue
		}
		p, err := l.mediaPath(id)
		if err != nil {
			continue
		}
		f, err := os.Open(p)
		if err != nil {
			log.Printf("export %s: %v", id, err)
			continue
		}
		entry := uniqueName(used, path.Base(it.Name))
		hw, err := zw.CreateHeader(&zip.FileHeader{Name: entry, Method: zip.Store, Modified: time.Now()})
		if err == nil {
			switch {
			case strip && it.Mime == "image/jpeg":
				err = stripJPEG(hw, f)
			case strip && it.Mime == "image/png":
				err = stripPNG(hw, f)
			default:
				_, err = io.Copy(hw, f)
			}
		}
		f.Close()
		if err != nil {
			// The archive stays valid; the failed entry is cut short.
			log.Printf("export %s: %v", id, err)
			return
		}
	}
}

// uniqueName gives every file in the ZIP its own name.
func uniqueName(used map[string]bool, name string) string {
	if !used[name] {
		used[name] = true
		return name
	}
	ext := path.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for n := 2; ; n++ {
		cand := fmt.Sprintf("%s (%d)%s", stem, n, ext)
		if !used[cand] {
			used[cand] = true
			return cand
		}
	}
}

// stripJPEG copies a JPEG without its APP1 (EXIF, XMP), APP13 (IPTC) and
// comment segments. It streams, so memory stays small, and it never parses
// the image data after the start-of-scan marker.
func stripJPEG(w io.Writer, r io.Reader) error {
	br := bufio.NewReader(r)
	soi := make([]byte, 2)
	if _, err := io.ReadFull(br, soi); err != nil || soi[0] != 0xff || soi[1] != 0xd8 {
		return errors.New("not a JPEG")
	}
	if _, err := w.Write(soi); err != nil {
		return err
	}
	for {
		b, err := br.ReadByte()
		if err != nil {
			return err
		}
		if b != 0xff {
			return errors.New("bad JPEG marker")
		}
		m, err := br.ReadByte()
		if err != nil {
			return err
		}
		for m == 0xff { // fill bytes
			if m, err = br.ReadByte(); err != nil {
				return err
			}
		}
		if m == 0xda || m == 0xd9 { // start of scan or end: copy the rest
			if _, err := w.Write([]byte{0xff, m}); err != nil {
				return err
			}
			_, err := io.Copy(w, br)
			return err
		}
		if m == 0x01 || (m >= 0xd0 && m <= 0xd7) { // no length
			if _, err := w.Write([]byte{0xff, m}); err != nil {
				return err
			}
			continue
		}
		var lb [2]byte
		if _, err := io.ReadFull(br, lb[:]); err != nil {
			return err
		}
		n := int(binary.BigEndian.Uint16(lb[:])) - 2
		if n < 0 {
			return errors.New("bad segment length")
		}
		if m == 0xe1 || m == 0xed || m == 0xfe { // EXIF/XMP, IPTC, comment: drop
			if _, err := io.CopyN(io.Discard, br, int64(n)); err != nil {
				return err
			}
			continue
		}
		if _, err := w.Write([]byte{0xff, m, lb[0], lb[1]}); err != nil {
			return err
		}
		if _, err := io.CopyN(w, br, int64(n)); err != nil {
			return err
		}
	}
}

// stripPNG copies a PNG without its text and EXIF chunks.
func stripPNG(w io.Writer, r io.Reader) error {
	br := bufio.NewReader(r)
	sig := make([]byte, 8)
	if _, err := io.ReadFull(br, sig); err != nil {
		return err
	}
	if _, err := w.Write(sig); err != nil {
		return err
	}
	for {
		var hdr [8]byte
		if _, err := io.ReadFull(br, hdr[:]); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		n := int64(binary.BigEndian.Uint32(hdr[:4]))
		kind := string(hdr[4:8])
		drop := kind == "eXIf" || kind == "tEXt" || kind == "zTXt" || kind == "iTXt"
		if drop {
			if _, err := io.CopyN(io.Discard, br, n+4); err != nil {
				return err
			}
			continue
		}
		if _, err := w.Write(hdr[:]); err != nil {
			return err
		}
		if _, err := io.CopyN(w, br, n+4); err != nil {
			return err
		}
		if kind == "IEND" {
			return nil
		}
	}
}
