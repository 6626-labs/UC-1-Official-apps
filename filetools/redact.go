package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Redaction is done by flattening: every page is drawn to pixels on the
// UC-1, the chosen areas are painted solid black, and a new PDF is built
// from those pictures alone. No text, layer, annotation, script or earlier
// revision of the original survives, so nothing under a box can be copied
// out or uncovered.

const maxPixels = 24_000_000

const (
	previewDPI  = 72
	maxPages    = 300
	sessionLife = 30 * time.Minute
	maxSessions = 4
)

type redactSession struct {
	ID      string
	Name    string
	Kind    *kind
	Data    []byte
	Path    string // PDF on the temporary file system, for poppler
	Pages   int
	Created time.Time
	img     image.Image // pictures only: the upright image

	mu       sync.Mutex
	previews map[int][]byte
}

type redactor struct {
	dir string
	mu  sync.Mutex
	all map[string]*redactSession
}

func newRedactor(dir string) *redactor {
	_ = os.MkdirAll(dir, 0o700)
	return &redactor{dir: dir, all: map[string]*redactSession{}}
}

func (rd *redactor) sweep() {
	rd.mu.Lock()
	defer rd.mu.Unlock()
	for id, s := range rd.all {
		if time.Since(s.Created) > sessionLife {
			rd.dropLocked(id)
		}
	}
}

func (rd *redactor) dropLocked(id string) {
	if s, ok := rd.all[id]; ok {
		if s.Path != "" {
			_ = os.Remove(s.Path)
		}
		delete(rd.all, id)
	}
}

func (rd *redactor) get(id string) (*redactSession, bool) {
	rd.mu.Lock()
	defer rd.mu.Unlock()
	s, ok := rd.all[id]
	if ok && time.Since(s.Created) > sessionLife {
		rd.dropLocked(id)
		return nil, false
	}
	return s, ok
}

func (rd *redactor) start(name string, data []byte) (*redactSession, error) {
	k, err := detect(data)
	if err != nil {
		return nil, err
	}
	s := &redactSession{ID: web.NewID(), Name: name, Kind: k, Data: data, Created: time.Now(), previews: map[int][]byte{}}
	switch {
	case k == kindPDF:
		ctx, err := readPDF(data)
		if err != nil {
			return nil, err
		}
		s.Pages = ctx.PageCount
		if s.Pages == 0 || s.Pages > maxPages {
			return nil, fmt.Errorf("PDFs of up to %d pages can be redacted", maxPages)
		}
		s.Path = filepath.Join(rd.dir, s.ID+".pdf")
		if err := os.WriteFile(s.Path, data, 0o600); err != nil {
			return nil, err
		}
	case k.image:
		img, _, err := decodeOriented(data)
		if err != nil {
			return nil, err
		}
		s.img = img
		s.Pages = 1
	default:
		return nil, errors.New("only PDFs and pictures can be redacted")
	}
	rd.mu.Lock()
	defer rd.mu.Unlock()
	for len(rd.all) >= maxSessions {
		var oldest string
		for id, o := range rd.all {
			if oldest == "" || o.Created.Before(rd.all[oldest].Created) {
				oldest = id
			}
		}
		rd.dropLocked(oldest)
	}
	rd.all[s.ID] = s
	return s, nil
}

func (rd *redactor) end(id string) {
	rd.mu.Lock()
	rd.dropLocked(id)
	rd.mu.Unlock()
}

// preview returns a PNG of page n for the browser.
func (s *redactSession) preview(n int) ([]byte, error) {
	if n < 1 || n > s.Pages {
		return nil, errors.New("no such page")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if p, ok := s.previews[n]; ok {
		return p, nil
	}
	var out []byte
	if s.img != nil {
		img := s.img
		// Keep previews light: the browser only needs to show the picture.
		var buf bytes.Buffer
		if err := png.Encode(&buf, shrink(img, 1600)); err != nil {
			return nil, err
		}
		out = buf.Bytes()
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		p, err := renderPage(ctx, s.Path, n, previewDPI*2)
		if err != nil {
			return nil, err
		}
		out = p
	}
	s.previews[n] = out
	return out, nil
}

// shrink scales img down so its longer side is at most max pixels.
func shrink(img image.Image, max int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= max && h <= max {
		return img
	}
	scale := float64(max) / float64(w)
	if h > w {
		scale = float64(max) / float64(h)
	}
	nw, nh := int(float64(w)*scale), int(float64(h)*scale)
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		for x := 0; x < nw; x++ {
			dst.Set(x, y, img.At(b.Min.X+int(float64(x)/scale), b.Min.Y+int(float64(y)/scale)))
		}
	}
	return dst
}

// rectJSON is a redaction area as fractions (0..1) of the page width and
// height, measured from the top-left corner.
type rectJSON struct {
	Page int     `json:"p"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
}

// find locates every occurrence of a word or phrase in the PDF text.
func (s *redactSession) find(query string) ([]rectJSON, error) {
	if s.Path == "" {
		return nil, errors.New("text search works on PDFs; draw boxes on pictures by hand")
	}
	terms := strings.FieldsFunc(strings.ToLower(query), func(r rune) bool { return unicode.IsSpace(r) })
	if len(terms) == 0 {
		return nil, errors.New("type a word or phrase")
	}
	norm := func(s string) string {
		return strings.TrimFunc(strings.ToLower(s), func(r rune) bool { return unicode.IsPunct(r) && r != '@' })
	}
	out := []rectJSON{}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for p := 1; p <= s.Pages; p++ {
		words, pw, ph, err := pageWords(ctx, s.Path, p)
		if err != nil || pw == 0 || ph == 0 {
			continue
		}
		for i := 0; i+len(terms) <= len(words); i++ {
			match := true
			for j, t := range terms {
				w := norm(words[i+j].Text)
				if j == 0 && len(terms) == 1 {
					match = strings.Contains(w, norm(t))
				} else if w != norm(t) {
					match = false
				}
				if !match {
					break
				}
			}
			if !match {
				continue
			}
			// One box per line for phrases that wrap.
			cur := words[i]
			flush := func(wd word) {
				const pad = 1.5
				out = append(out, rectJSON{Page: p, X: (wd.X0 - pad) / pw, Y: (wd.Y0 - pad) / ph, W: (wd.X1 - wd.X0 + 2*pad) / pw, H: (wd.Y1 - wd.Y0 + 2*pad) / ph})
			}
			for j := 1; j < len(terms); j++ {
				nw := words[i+j]
				if nw.Y0 > cur.Y1-1 { // next line
					flush(cur)
					cur = nw
					continue
				}
				cur.X1 = max(cur.X1, nw.X1)
				cur.Y0 = min(cur.Y0, nw.Y0)
				cur.Y1 = max(cur.Y1, nw.Y1)
			}
			flush(cur)
		}
	}
	return out, nil
}

func paint(img *image.RGBA, boxes []rectJSON) {
	b := img.Bounds()
	w, h := float64(b.Dx()), float64(b.Dy())
	for _, r := range boxes {
		x0, y0 := int(r.X*w), int(r.Y*h)
		x1, y1 := int((r.X+r.W)*w+0.999), int((r.Y+r.H)*h+0.999)
		draw.Draw(img, image.Rect(x0, y0, x1, y1).Intersect(b), &image.Uniform{color.Black}, image.Point{}, draw.Src)
	}
}

func validBoxes(boxes []rectJSON, pages int) error {
	if len(boxes) > 5000 {
		return errors.New("too many boxes")
	}
	for _, r := range boxes {
		if r.Page < 1 || r.Page > pages || r.W <= 0 || r.H <= 0 || r.W > 1.1 || r.H > 1.1 || r.X < -0.1 || r.Y < -0.1 || r.X > 1 || r.Y > 1 {
			return errors.New("a box is outside the page")
		}
	}
	return nil
}

// apply produces the redacted file and its name.
func (s *redactSession) apply(boxes []rectJSON, dpi int) ([]byte, string, error) {
	if err := validBoxes(boxes, s.Pages); err != nil {
		return nil, "", err
	}
	base := strings.TrimSuffix(s.Name, filepath.Ext(s.Name))
	if base == "" {
		base = "document"
	}
	if s.img != nil {
		img := toRGBA(s.img)
		paint(img, boxes)
		var out bytes.Buffer
		var err error
		ext := ".png"
		if s.Kind == kindJPEG {
			ext = ".jpg"
			err = jpeg.Encode(&out, img, &jpeg.Options{Quality: 92})
		} else {
			err = png.Encode(&out, img)
		}
		return out.Bytes(), base + "-redacted" + ext, err
	}
	if dpi != 200 {
		dpi = 150
	}
	byPage := map[int][]rectJSON{}
	for _, r := range boxes {
		byPage[r.Page] = append(byPage[r.Page], r)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	var pages []pdfImagePage
	for p := 1; p <= s.Pages; p++ {
		raw, err := renderPage(ctx, s.Path, p, dpi)
		if err != nil {
			return nil, "", err
		}
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, "", err
		}
		rgba := toRGBA(img)
		paint(rgba, byPage[p])
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, rgba, &jpeg.Options{Quality: 85}); err != nil {
			return nil, "", err
		}
		b := rgba.Bounds()
		pages = append(pages, pdfImagePage{JPEG: buf.Bytes(), W: b.Dx(), H: b.Dy(), PtW: float64(b.Dx()) * 72 / float64(dpi), PtH: float64(b.Dy()) * 72 / float64(dpi)})
	}
	return writeImagePDF(pages), base + "-redacted.pdf", nil
}

type pdfImagePage struct {
	JPEG     []byte
	W, H     int
	PtW, PtH float64
}

// writeImagePDF builds a PDF whose pages are only the given JPEG pictures.
// It has no information dictionary and no document ID.
func writeImagePDF(pages []pdfImagePage) []byte {
	var b bytes.Buffer
	var offsets []int
	obj := func(body func()) {
		offsets = append(offsets, b.Len())
		fmt.Fprintf(&b, "%d 0 obj\n", len(offsets))
		body()
		b.WriteString("\nendobj\n")
	}
	b.WriteString("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
	n := len(pages)
	// 1 catalog, 2 pages, then three objects per page: page, content, image.
	obj(func() { b.WriteString("<< /Type /Catalog /Pages 2 0 R >>") })
	obj(func() {
		b.WriteString("<< /Type /Pages /Kids [")
		for i := 0; i < n; i++ {
			fmt.Fprintf(&b, " %d 0 R", 3+i*3)
		}
		fmt.Fprintf(&b, " ] /Count %d >>", n)
	})
	for i, p := range pages {
		page, content, img := 3+i*3, 4+i*3, 5+i*3
		_ = page
		obj(func() {
			fmt.Fprintf(&b, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.2f %.2f] /Resources << /XObject << /Im0 %d 0 R >> >> /Contents %d 0 R >>", p.PtW, p.PtH, img, content)
		})
		stream := fmt.Sprintf("q %.2f 0 0 %.2f 0 0 cm /Im0 Do Q", p.PtW, p.PtH)
		obj(func() {
			fmt.Fprintf(&b, "<< /Length %d >>\nstream\n%s\nendstream", len(stream), stream)
		})
		obj(func() {
			fmt.Fprintf(&b, "<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n", p.W, p.H, len(p.JPEG))
			b.Write(p.JPEG)
			b.WriteString("\nendstream")
		})
	}
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(offsets)+1)
	for _, o := range offsets {
		fmt.Fprintf(&b, "%010d 00000 n \n", o)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets)+1, xref)
	return b.Bytes()
}
