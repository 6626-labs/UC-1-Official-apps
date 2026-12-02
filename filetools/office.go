package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Office documents (Word, Excel, PowerPoint and OpenDocument) are ZIP
// archives of XML parts. Their author, company, edit time and history live
// in a few known parts, and reviewer names are scattered through the rest.

const maxPart = 64 << 20 // decompressed size cap per part (zip bomb guard)

func readZip(b []byte) (*zip.Reader, error) {
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return nil, errDamaged
	}
	return zr, nil
}

func readPart(f *zip.File) ([]byte, error) {
	if f.UncompressedSize64 > maxPart {
		return nil, fmt.Errorf("%s is too large", f.Name)
	}
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(io.LimitReader(rc, maxPart))
}

func isOOXML(zr *zip.Reader) bool {
	for _, f := range zr.File {
		if f.Name == "[Content_Types].xml" {
			return true
		}
	}
	return false
}

func odfType(zr *zip.Reader) string {
	for _, f := range zr.File {
		if f.Name == "mimetype" {
			b, _ := readPart(f)
			if strings.HasPrefix(string(b), "application/vnd.oasis.opendocument.") {
				return string(b)
			}
		}
	}
	return ""
}

func xmlText(doc []byte, tag string) string {
	re := regexp.MustCompile(`(?s)<` + regexp.QuoteMeta(tag) + `(?:\s[^>]*)?>(.*?)</` + regexp.QuoteMeta(tag) + `>`)
	m := re.FindSubmatch(doc)
	if m == nil {
		return ""
	}
	return strings.TrimSpace(unescapeXML(string(m[1])))
}

func unescapeXML(s string) string {
	return strings.NewReplacer("&lt;", "<", "&gt;", ">", "&quot;", `"`, "&apos;", "'", "&amp;", "&").Replace(s)
}

var (
	// Word marks reviewers with prefixed attributes only.
	wordAuthorAttr = regexp.MustCompile(`\b(w:author|w15:author|w:initials|w15:userId|w15:providerId)="[^"]*"`)
	// Excel's person list and PowerPoint's comment authors use plain names;
	// these parts hold nothing else with those attribute names.
	listAuthorAttr = regexp.MustCompile(`\s(name|initials|displayName|userId|providerId)="[^"]*"`)
	rsidAttr       = regexp.MustCompile(`\s+w:rsid[A-Za-z]*="[^"]*"`)
	rsidsBlock     = regexp.MustCompile(`(?s)<w:rsids>.*?</w:rsids>`)
	wAuthor        = regexp.MustCompile(`w:author="([^"]*)"`)
	legacyXLAut    = regexp.MustCompile(`(?s)<author>[^<]*</author>`)
	odfCreator     = regexp.MustCompile(`(?s)<dc:creator>[^<]*</dc:creator>`)
	odfDate        = regexp.MustCompile(`(?s)<dc:date>[^<]*</dc:date>`)
	odfPrinter     = regexp.MustCompile(`(?s)<config:config-item config:name="(PrinterName|PrinterSetup|PrinterPaperFromSetup)"[^>]*>.*?</config:config-item>`)
)

func officeInspect(b []byte, r *report) error {
	zr, err := readZip(b)
	if err != nil {
		return err
	}
	var oldest, newest time.Time
	for _, f := range zr.File {
		t := f.Modified
		if t.Year() > 1980 {
			if oldest.IsZero() || t.Before(oldest) {
				oldest = t
			}
			if t.After(newest) {
				newest = t
			}
		}
	}
	if !oldest.IsZero() {
		r.add("Time", "Archive timestamps", oldest.Format("2006-01-02 15:04")+" to "+newest.Format("2006-01-02 15:04"), true)
	}
	if t := odfType(zr); t != "" {
		return odfInspect(zr, r)
	}
	if !isOOXML(zr) {
		return errDamaged
	}
	authors := map[string]int{}
	comments, changes := 0, 0
	for _, f := range zr.File {
		name := f.Name
		if !strings.HasSuffix(name, ".xml") && !strings.HasSuffix(name, ".rels") {
			if strings.HasPrefix(name, "docProps/thumbnail") {
				r.add("Content", "Thumbnail", "a preview image of the first page, which may be out of date", true)
			}
			continue
		}
		data, err := readPart(f)
		if err != nil {
			return err
		}
		switch name {
		case "docProps/core.xml":
			for _, f := range []struct{ tag, label, group string }{
				{"dc:creator", "Author", "Person"}, {"cp:lastModifiedBy", "Last saved by", "Person"},
				{"dcterms:created", "Created", "Time"}, {"dcterms:modified", "Modified", "Time"},
				{"cp:lastPrinted", "Last printed", "Time"}, {"dc:title", "Title", "Content"},
				{"dc:subject", "Subject", "Content"}, {"cp:keywords", "Keywords", "Content"},
				{"dc:description", "Comments", "Content"}, {"cp:category", "Category", "Content"},
				{"cp:revision", "Revision", "Software"}, {"cp:contentStatus", "Status", "Content"},
			} {
				r.add(f.group, f.label, xmlText(data, f.tag), true)
			}
		case "docProps/app.xml":
			for _, f := range []struct{ tag, label, group string }{
				{"Company", "Company", "Person"}, {"Manager", "Manager", "Person"},
				{"Template", "Template", "Software"}, {"Application", "Application", "Software"},
				{"AppVersion", "Application version", "Software"}, {"TotalTime", "Editing time (minutes)", "Time"},
				{"HyperlinkBase", "Link base", "Content"},
			} {
				r.add(f.group, f.label, xmlText(data, f.tag), true)
			}
		case "docProps/custom.xml":
			for _, m := range regexp.MustCompile(`name="([^"]+)"`).FindAllSubmatch(data, 50) {
				r.add("Metadata", "Custom property", unescapeXML(string(m[1])), true)
			}
		case "word/settings.xml":
			if rsidsBlock.Match(data) {
				r.add("Software", "Editing session IDs", "numbers that can link this file to other versions edited on the same computer", true)
			}
		}
		for _, m := range wAuthor.FindAllSubmatch(data, -1) {
			authors[unescapeXML(string(m[1]))]++
		}
		if strings.HasPrefix(name, "word/comments") || strings.HasPrefix(name, "xl/comments") || strings.HasPrefix(name, "xl/threadedComments") || strings.HasPrefix(name, "ppt/comments") {
			comments += bytes.Count(data, []byte("<w:comment ")) + bytes.Count(data, []byte("<comment ")) + bytes.Count(data, []byte("<threadedComment ")) + bytes.Count(data, []byte("<p:cm "))
		}
		if strings.HasPrefix(name, "word/") {
			changes += bytes.Count(data, []byte("<w:ins ")) + bytes.Count(data, []byte("<w:del "))
		}
		if name == "xl/persons/person.xml" || name == "ppt/commentAuthors.xml" || name == "word/people.xml" {
			for _, m := range regexp.MustCompile(`(?:displayName|name|w15:author)="([^"]*)"`).FindAllSubmatch(data, -1) {
				authors[unescapeXML(string(m[1]))]++
			}
		}
		if strings.HasPrefix(name, "ppt/notesSlides/") {
			r.add("Content", "Speaker notes", name, true)
		}
	}
	names := make([]string, 0, len(authors))
	for a := range authors {
		names = append(names, a)
	}
	sort.Strings(names)
	if len(names) > 0 {
		r.add("Person", "Reviewers and commenters", strings.Join(names, ", "), true)
	}
	if comments > 0 {
		r.add("Content", "Comments", fmt.Sprint(comments), true)
	}
	if changes > 0 {
		r.add("Content", "Tracked changes", fmt.Sprintf("%d insertions and deletions, including deleted text", changes), true)
	}
	return nil
}

func odfInspect(zr *zip.Reader, r *report) error {
	for _, f := range zr.File {
		data, err := readPart(f)
		if err != nil {
			return err
		}
		switch f.Name {
		case "meta.xml":
			for _, f := range []struct{ tag, label, group string }{
				{"meta:initial-creator", "Author", "Person"}, {"dc:creator", "Last saved by", "Person"},
				{"meta:creation-date", "Created", "Time"}, {"dc:date", "Modified", "Time"},
				{"meta:print-date", "Last printed", "Time"}, {"meta:printed-by", "Printed by", "Person"},
				{"meta:editing-duration", "Editing time", "Time"}, {"meta:editing-cycles", "Revision", "Software"},
				{"meta:generator", "Application", "Software"}, {"dc:title", "Title", "Content"},
				{"dc:subject", "Subject", "Content"}, {"dc:description", "Comments", "Content"},
			} {
				r.add(f.group, f.label, xmlText(data, f.tag), true)
			}
			for _, m := range regexp.MustCompile(`meta:name="([^"]+)"`).FindAllSubmatch(data, 50) {
				r.add("Metadata", "Custom property", unescapeXML(string(m[1])), true)
			}
		case "settings.xml":
			if odfPrinter.Match(data) {
				r.add("Device", "Printer", "the name and settings of the printer last used", true)
			}
		case "content.xml", "styles.xml":
			if n := bytes.Count(data, []byte("<office:annotation")); n > 0 {
				r.add("Content", "Comments", fmt.Sprint(n), true)
			}
			if n := bytes.Count(data, []byte("<text:changed-region")); n > 0 {
				r.add("Content", "Tracked changes", fmt.Sprintf("%d, including deleted text", n), true)
			}
			for _, m := range regexp.MustCompile(`<dc:creator>([^<]*)</dc:creator>`).FindAllSubmatch(data, 20) {
				r.add("Person", "Reviewer", unescapeXML(string(m[1])), true)
			}
		}
		if strings.HasPrefix(f.Name, "Thumbnails/") {
			r.add("Content", "Thumbnail", "a preview image of the first page, which may be out of date", true)
		}
	}
	return nil
}

const (
	emptyCore    = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n" + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>`
	emptyApp     = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n" + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>`
	emptyCustom  = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n" + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>`
	emptyODFMeta = `<?xml version="1.0" encoding="UTF-8"?>` + "\n" + `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3"><office:meta/></office:document-meta>`
)

// fixedTime replaces every timestamp inside the archive.
var fixedTime = time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)

func anonymizeAttrs(re *regexp.Regexp, data []byte) []byte {
	return re.ReplaceAllFunc(data, func(m []byte) []byte {
		name, _, _ := bytes.Cut(m, []byte("="))
		lead := ""
		if len(name) > 0 && (name[0] == ' ' || name[0] == '\t' || name[0] == '\n' || name[0] == '\r') {
			lead, name = string(name[:1]), name[1:]
		}
		return []byte(lead + replacement(string(name)))
	})
}

func replacement(name string) string {
	switch name {
	case "w:initials", "initials":
		return name + `="A"`
	case "w15:userId", "userId", "w15:providerId", "providerId":
		return name + `="None"`
	}
	return name + `="Author"`
}

func officeScrub(b []byte) ([]byte, error) {
	zr, err := readZip(b)
	if err != nil {
		return nil, err
	}
	odf := odfType(zr) != ""
	if !odf && !isOOXML(zr) {
		return nil, errDamaged
	}
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	files := zr.File
	if odf {
		// The mimetype entry must come first, uncompressed.
		sort.SliceStable(files, func(i, j int) bool { return files[i].Name == "mimetype" && files[j].Name != "mimetype" })
	}
	for _, f := range files {
		if f.FileInfo().IsDir() {
			continue
		}
		data, err := readPart(f)
		if err != nil {
			return nil, err
		}
		name := f.Name
		isXML := strings.HasSuffix(name, ".xml")
		switch {
		case !odf && name == "docProps/core.xml":
			data = []byte(emptyCore)
		case !odf && name == "docProps/app.xml":
			data = []byte(emptyApp)
		case !odf && name == "docProps/custom.xml":
			data = []byte(emptyCustom)
		case odf && name == "meta.xml":
			data = []byte(emptyODFMeta)
		case odf && name == "settings.xml":
			data = odfPrinter.ReplaceAll(data, nil)
		case odf && isXML:
			data = odfCreator.ReplaceAll(data, []byte("<dc:creator>Author</dc:creator>"))
			data = odfDate.ReplaceAll(data, []byte("<dc:date>1980-01-01T00:00:00</dc:date>"))
		case !odf && isXML:
			if strings.HasPrefix(name, "word/") {
				data = rsidsBlock.ReplaceAll(data, nil)
				data = rsidAttr.ReplaceAll(data, nil)
			}
			if strings.HasPrefix(name, "word/") {
				data = anonymizeAttrs(wordAuthorAttr, data)
			}
			if name == "xl/persons/person.xml" || name == "ppt/commentAuthors.xml" {
				data = anonymizeAttrs(listAuthorAttr, data)
			}
			if strings.HasPrefix(name, "xl/comments") {
				data = legacyXLAut.ReplaceAll(data, []byte("<author>Author</author>"))
			}
		}
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: fixedTime}
		if odf && name == "mimetype" {
			hdr.Method = zip.Store
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return nil, err
		}
		if _, err := w.Write(data); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
