package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/types"
)

func init() {
	// The container's file system is read-only: pdfcpu must not try to
	// create its configuration directory.
	api.DisableConfigDir()
}

var errEncrypted = errors.New("the PDF is password-protected; remove the password first")

func pdfConf() *model.Configuration {
	conf := model.NewDefaultConfiguration()
	conf.ValidationMode = model.ValidationRelaxed
	conf.Offline = true
	return conf
}

func isPDF(b []byte) bool {
	head := b[:min(len(b), 1024)]
	return bytes.Contains(head, []byte("%PDF-"))
}

func readPDF(b []byte) (*model.Context, error) {
	ctx, err := api.ReadValidateAndOptimize(context.Background(), bytes.NewReader(b), pdfConf(), nil)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "password") || strings.Contains(strings.ToLower(err.Error()), "encrypt") {
			return nil, errEncrypted
		}
		return nil, errDamaged
	}
	if ctx.Encrypt != nil {
		return nil, errEncrypted
	}
	return ctx, nil
}

func pdfInspect(b []byte, r *report) error {
	ctx, err := readPDF(b)
	if err != nil {
		return err
	}
	x := ctx.XRefTable
	r.add("Content", "Pages", strconv.Itoa(x.PageCount), false)
	r.add("Content", "Title", x.Title, true)
	r.add("Person", "Author", x.Author, true)
	r.add("Content", "Subject", x.Subject, true)
	r.add("Content", "Keywords", x.Keywords, true)
	r.add("Software", "Created with", x.Creator, true)
	r.add("Software", "Produced by", x.Producer, true)
	r.add("Time", "Created", pdfDate(x.CreationDate), true)
	r.add("Time", "Modified", pdfDate(x.ModDate), true)
	for k, v := range x.Properties {
		r.add("Metadata", "Property "+k, v, true)
	}
	if cat, err := x.Catalog(); err == nil {
		if _, ok := cat.Find("Metadata"); ok {
			r.add("Metadata", "XMP", "an embedded block of author, software and editing data", true)
		}
		if _, ok := cat.Find("PieceInfo"); ok {
			r.add("Software", "Application data", "private data left by the editing program", true)
		}
		if _, ok := cat.Find("OpenAction"); ok {
			r.add("Content", "Open action", "something runs or opens when the file is opened", true)
		}
		if _, ok := cat.Find("AcroForm"); ok {
			r.add("Content", "Form fields", "fillable fields, possibly with saved answers", true)
		}
		if names, err := x.DereferenceDictEntry(cat, "Names"); err == nil && names != nil {
			if d, ok := names.(types.Dict); ok {
				if _, ok := d.Find("JavaScript"); ok {
					r.add("Content", "JavaScript", "scripts can report when and where the file is opened", true)
				}
				if _, ok := d.Find("EmbeddedFiles"); ok {
					r.add("Content", "Attachments", "other files are embedded in this PDF", true)
				}
			}
		}
	}
	if len(x.ID) > 0 {
		r.add("Metadata", "Document ID", "a unique number that links copies and versions of this file", true)
	}
	if n := bytes.Count(b, []byte("%%EOF")); n > 1 {
		r.add("Content", "Earlier versions inside", fmt.Sprintf("%d saved revisions; earlier text and images may be recoverable", n-1), true)
	}
	return nil
}

// pdfDate turns D:YYYYMMDDHHmmSS into something readable.
func pdfDate(s string) string {
	s = strings.TrimPrefix(s, "D:")
	if len(s) >= 14 {
		if t, err := time.Parse("20060102150405", s[:14]); err == nil {
			return t.Format("2006-01-02 15:04:05") + " " + strings.ReplaceAll(s[14:], "'", "")
		}
	}
	return s
}

// pdfScrub rewrites the PDF without its document information, XMP, editing
// application data, scripts and earlier revisions.
func pdfScrub(b []byte) ([]byte, error) {
	ctx, err := readPDF(b)
	if err != nil {
		return nil, err
	}
	free := func(o types.Object) {
		if ir, ok := o.(types.IndirectRef); ok {
			_ = ctx.FreeObject(ir.ObjectNumber.Value())
		}
	}
	if ctx.Info != nil {
		_ = ctx.FreeObject(ctx.Info.ObjectNumber.Value())
	}
	// An empty information dictionary, written as is: pdfcpu would
	// otherwise stamp its name and the current time into it.
	info, err := ctx.IndRefForNewObject(types.NewDict())
	if err != nil {
		return nil, err
	}
	ctx.Info = info
	ctx.PreserveInfoDict = true
	x := ctx.XRefTable
	x.Title, x.Author, x.Subject, x.Keywords, x.Creator, x.Producer = "", "", "", "", "", ""
	x.CreationDate, x.ModDate = "", ""
	x.Properties = map[string]string{}
	x.ID = nil

	cat, err := ctx.Catalog()
	if err != nil {
		return nil, errDamaged
	}
	for _, key := range []string{"Metadata", "PieceInfo", "OpenAction", "AA"} {
		if o := cat.Delete(key); o != nil {
			free(o)
		}
	}
	if names, err := ctx.DereferenceDictEntry(cat, "Names"); err == nil && names != nil {
		if d, ok := names.(types.Dict); ok {
			if o := d.Delete("JavaScript"); o != nil {
				free(o)
			}
		}
	}
	for i := 1; i <= ctx.PageCount; i++ {
		d, _, _, err := ctx.PageDict(context.Background(), i, false)
		if err != nil || d == nil {
			continue
		}
		for _, key := range []string{"Metadata", "PieceInfo", "AA"} {
			if o := d.Delete(key); o != nil {
				free(o)
			}
		}
	}
	var out bytes.Buffer
	if err := api.WriteContext(context.Background(), ctx, &out); err != nil {
		return nil, err
	}
	// pdfcpu always writes a document ID. An unencrypted PDF does not need
	// one, and it would let copies of the cleaned file be linked, so it is
	// blanked with spaces of the same length: no offset moves.
	return idEntry.ReplaceAllFunc(out.Bytes(), func(m []byte) []byte { return bytes.Repeat([]byte(" "), len(m)) }), nil
}

var idEntry = regexp.MustCompile(`/ID\s*\[\s*<[0-9A-Fa-f]*>\s*<[0-9A-Fa-f]*>\s*\]`)

// ---- PDF tools ------------------------------------------------------------

func pdfMerge(files [][]byte) ([]byte, error) {
	if len(files) < 2 {
		return nil, errors.New("choose at least two PDF files")
	}
	var rs []io.ReadSeeker
	for _, f := range files {
		if !isPDF(f) {
			return nil, errors.New("every file must be a PDF")
		}
		rs = append(rs, bytes.NewReader(f))
	}
	var out bytes.Buffer
	if err := api.MergeRaw(context.Background(), rs, &out, false, pdfConf()); err != nil {
		return nil, errors.New("the PDFs could not be combined: " + err.Error())
	}
	return out.Bytes(), nil
}

func pdfPages(b []byte, selection string) ([]byte, error) {
	sel := strings.TrimSpace(selection)
	if sel == "" {
		return nil, errors.New("give the pages to keep, for example 1-3,7")
	}
	pages, err := api.ParsePageSelection(sel)
	if err != nil {
		return nil, errors.New("the page list could not be read; use numbers and ranges like 1-3,7")
	}
	var out bytes.Buffer
	if err := api.Trim(context.Background(), bytes.NewReader(b), &out, pages, pdfConf()); err != nil {
		return nil, errors.New("those pages could not be taken out: " + err.Error())
	}
	return out.Bytes(), nil
}

func imagesToPDF(images [][]byte) ([]byte, error) {
	if len(images) == 0 {
		return nil, errors.New("choose at least one image")
	}
	var rs []io.Reader
	for _, img := range images {
		// Import from scrubbed copies so camera metadata does not ride along.
		clean, err := scrubImageForPDF(img)
		if err != nil {
			return nil, err
		}
		rs = append(rs, bytes.NewReader(clean))
	}
	imp := pdfcpu.DefaultImportConfig()
	var out bytes.Buffer
	if err := api.ImportImages(context.Background(), nil, &out, rs, imp, pdfConf()); err != nil {
		return nil, errors.New("the images could not be turned into a PDF: " + err.Error())
	}
	return pdfScrub(out.Bytes())
}

// ---- rendering with poppler -------------------------------------------------

// renderPage rasterizes one page (1-based) to PNG at dpi.
func renderPage(ctx context.Context, pdfPath string, page, dpi int) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "pdftoppm", "-png", "-r", strconv.Itoa(dpi), "-f", strconv.Itoa(page), "-l", strconv.Itoa(page), "-singlefile", "--", pdfPath)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("render page %d: %v %s", page, err, strings.TrimSpace(errb.String()))
	}
	return out.Bytes(), nil
}

// pageWords returns each word on a page with its box in PDF points,
// measured from the top-left corner, plus the page size.
type word struct {
	Text           string
	X0, Y0, X1, Y1 float64
}

func pageWords(ctx context.Context, pdfPath string, page int) ([]word, float64, float64, error) {
	cmd := exec.CommandContext(ctx, "pdftotext", "-bbox", "-f", strconv.Itoa(page), "-l", strconv.Itoa(page), "--", pdfPath, "-")
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return nil, 0, 0, err
	}
	return parseBBox(out.String())
}

func attr(tag, name string) float64 {
	i := strings.Index(tag, name+`="`)
	if i < 0 {
		return 0
	}
	rest := tag[i+len(name)+2:]
	j := strings.IndexByte(rest, '"')
	if j < 0 {
		return 0
	}
	v, _ := strconv.ParseFloat(rest[:j], 64)
	return v
}

func parseBBox(doc string) ([]word, float64, float64, error) {
	var w, h float64
	if i := strings.Index(doc, "<page "); i >= 0 {
		end := strings.IndexByte(doc[i:], '>')
		if end > 0 {
			tag := doc[i : i+end]
			w, h = attr(tag, "width"), attr(tag, "height")
		}
	}
	var words []word
	for {
		i := strings.Index(doc, "<word ")
		if i < 0 {
			break
		}
		doc = doc[i:]
		end := strings.Index(doc, "</word>")
		if end < 0 {
			break
		}
		gt := strings.IndexByte(doc, '>')
		tag, text := doc[:gt], doc[gt+1:end]
		words = append(words, word{Text: unescapeXML(text), X0: attr(tag, "xMin"), Y0: attr(tag, "yMin"), X1: attr(tag, "xMax"), Y1: attr(tag, "yMax")})
		doc = doc[end:]
	}
	return words, w, h, nil
}
