package main

import (
	"archive/zip"
	"encoding/xml"
	"errors"
	"io"
	"net/url"
	"path"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

// Limits that keep a hostile file from using the device's memory.
const (
	maxEntry    = 8 << 20 // largest chapter or document read at once
	maxTOC      = 5000
	maxSpine    = 5000
	maxDescribe = 2000
)

var errNotEPUB = errors.New("this file is not an EPUB book")

// tocEntry is one line of the table of contents. Href is a path inside the
// EPUB, with an optional #fragment.
type tocEntry struct {
	Label string `json:"label"`
	Href  string `json:"href"`
	Depth int    `json:"depth"`
}

// epubInfo is what the import reads from the file.
type epubInfo struct {
	Title       string
	Author      string
	Language    string
	Publisher   string
	Published   string
	Identifier  string
	Description string
	Cover       string
	Spine       []string
	TOC         []tocEntry
}

// zipFile opens the EPUB and returns its reader with entries by clean path.
func zipFile(path string) (*zip.ReadCloser, map[string]*zip.File, error) {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, nil, errNotEPUB
	}
	files := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		files[cleanEntry(f.Name)] = f
	}
	return zr, files, nil
}

func cleanEntry(name string) string {
	return path.Clean(strings.ReplaceAll(name, "\\", "/"))
}

// readEntry returns the bytes of one entry, refusing anything over maxEntry.
func readEntry(files map[string]*zip.File, name string) ([]byte, error) {
	f, ok := files[name]
	if !ok {
		return nil, errNotEPUB
	}
	if f.UncompressedSize64 > maxEntry {
		return nil, errors.New("a page in this book is too large to read")
	}
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(io.LimitReader(rc, maxEntry+1))
}

// resolve turns a reference inside a document into a path inside the EPUB.
func resolve(base, ref string) (string, string) {
	p, frag, _ := strings.Cut(ref, "#")
	if unescaped, err := url.PathUnescape(p); err == nil {
		p = unescaped
	}
	if p == "" {
		return base, frag
	}
	return cleanEntry(path.Join(path.Dir(base), p)), frag
}

type opfXML struct {
	Metadata struct {
		Titles       []string `xml:"title"`
		Creators     []string `xml:"creator"`
		Languages    []string `xml:"language"`
		Publishers   []string `xml:"publisher"`
		Descriptions []string `xml:"description"`
		Dates        []string `xml:"date"`
		Identifiers  []string `xml:"identifier"`
		Metas        []struct {
			Name     string `xml:"name,attr"`
			Content  string `xml:"content,attr"`
			Property string `xml:"property,attr"`
		} `xml:"meta"`
	} `xml:"metadata"`
	Manifest struct {
		Items []struct {
			ID         string `xml:"id,attr"`
			Href       string `xml:"href,attr"`
			MediaType  string `xml:"media-type,attr"`
			Properties string `xml:"properties,attr"`
		} `xml:"item"`
	} `xml:"manifest"`
	Spine struct {
		Toc   string `xml:"toc,attr"`
		Items []struct {
			IDRef string `xml:"idref,attr"`
		} `xml:"itemref"`
	} `xml:"spine"`
}

// readEPUB checks that the file is a real EPUB and reads its details.
func readEPUB(file string) (*epubInfo, error) {
	zr, files, err := zipFile(file)
	if err != nil {
		return nil, err
	}
	defer zr.Close()

	cont, err := readEntry(files, "META-INF/container.xml")
	if err != nil {
		return nil, errNotEPUB
	}
	var c struct {
		Rootfiles []struct {
			FullPath string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	if err := xml.Unmarshal(cont, &c); err != nil || len(c.Rootfiles) == 0 {
		return nil, errNotEPUB
	}
	opfPath := cleanEntry(c.Rootfiles[0].FullPath)
	raw, err := readEntry(files, opfPath)
	if err != nil {
		return nil, errNotEPUB
	}
	var opf opfXML
	if err := xml.Unmarshal(raw, &opf); err != nil {
		return nil, errNotEPUB
	}
	if len(opf.Spine.Items) == 0 {
		return nil, errNotEPUB
	}

	info := &epubInfo{
		Title:      first(opf.Metadata.Titles),
		Author:     strings.Join(nonEmpty(opf.Metadata.Creators), ", "),
		Language:   first(opf.Metadata.Languages),
		Publisher:  first(opf.Metadata.Publishers),
		Published:  first(opf.Metadata.Dates),
		Identifier: first(opf.Metadata.Identifiers),
	}
	if info.Title == "" {
		info.Title = "Untitled book"
	}
	if d := first(opf.Metadata.Descriptions); d != "" {
		info.Description = plainText(d, maxDescribe)
	}
	info.Title = cleanText(info.Title, 300)
	info.Author = cleanText(info.Author, 300)
	info.Language = cleanText(info.Language, 40)
	info.Publisher = cleanText(info.Publisher, 200)
	info.Published = cleanText(info.Published, 40)
	info.Identifier = cleanText(info.Identifier, 200)

	manifest := map[string]int{}
	for i, it := range opf.Manifest.Items {
		manifest[it.ID] = i
	}
	base := func(i int) string {
		return cleanEntry(path.Join(path.Dir(opfPath), mustUnescape(opf.Manifest.Items[i].Href)))
	}

	// Cover: the EPUB 3 property, else the EPUB 2 meta element.
	coverID := ""
	for _, m := range opf.Metadata.Metas {
		if m.Name == "cover" {
			coverID = m.Content
		}
	}
	for i, it := range opf.Manifest.Items {
		if strings.Contains(it.Properties, "cover-image") || (coverID != "" && it.ID == coverID) {
			if strings.HasPrefix(it.MediaType, "image/") {
				info.Cover = base(i)
				break
			}
		}
	}

	spineIdx := []int{}
	for _, it := range opf.Spine.Items {
		i, ok := manifest[it.IDRef]
		if !ok || !readableMedia(opf.Manifest.Items[i].MediaType) {
			continue
		}
		spineIdx = append(spineIdx, i)
		if len(spineIdx) >= maxSpine {
			break
		}
	}
	if len(spineIdx) == 0 {
		return nil, errNotEPUB
	}
	for _, i := range spineIdx {
		info.Spine = append(info.Spine, base(i))
	}

	// Table of contents: the EPUB 3 nav document, else the EPUB 2 NCX.
	for i, it := range opf.Manifest.Items {
		if strings.Contains(it.Properties, "nav") {
			info.TOC = readNav(files, base(i))
			break
		}
	}
	if len(info.TOC) == 0 && opf.Spine.Toc != "" {
		if i, ok := manifest[opf.Spine.Toc]; ok {
			info.TOC = readNCX(files, base(i))
		}
	}
	return info, nil
}

func readableMedia(m string) bool {
	return strings.Contains(m, "html") || strings.Contains(m, "xml") || m == "application/xhtml+xml"
}

func mustUnescape(s string) string {
	if u, err := url.PathUnescape(s); err == nil {
		return u
	}
	return s
}

func first(list []string) string {
	for _, s := range list {
		if t := strings.TrimSpace(s); t != "" {
			return t
		}
	}
	return ""
}

func nonEmpty(list []string) []string {
	out := []string{}
	for _, s := range list {
		if t := cleanText(s, 300); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// plainText returns the text of a string that may contain markup, capped at
// max characters.
func plainText(s string, max int) string {
	z := html.NewTokenizer(strings.NewReader(s))
	var b strings.Builder
	for {
		tt := z.Next()
		if tt == html.ErrorToken {
			break
		}
		if tt == html.TextToken {
			b.Write(z.Text())
			b.WriteByte(' ')
		}
	}
	out := cleanText(b.String(), max)
	if utf8.RuneCountInString(out) > max {
		out = string([]rune(out)[:max])
	}
	return out
}

func readNav(files map[string]*zip.File, navPath string) []tocEntry {
	data, err := readEntry(files, navPath)
	if err != nil {
		return nil
	}
	doc, err := html.Parse(strings.NewReader(string(data)))
	if err != nil {
		return nil
	}
	nav := findNav(doc)
	if nav == nil {
		return nil
	}
	var out []tocEntry
	navList(nav, 0, navPath, &out)
	return out
}

// findNav returns the table-of-contents nav element (epub:type "toc"), or
// the first nav element when none says so.
func findNav(n *html.Node) *html.Node {
	var first, toc *html.Node
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if toc != nil {
			return
		}
		if n.Type == html.ElementNode && n.Data == "nav" {
			if first == nil {
				first = n
			}
			for _, a := range n.Attr {
				if a.Key == "epub:type" && strings.Contains(a.Val, "toc") {
					toc = n
					return
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	if toc != nil {
		return toc
	}
	return first
}

func navList(n *html.Node, depth int, docPath string, out *[]tocEntry) {
	for c := n.FirstChild; c != nil && len(*out) < maxTOC; c = c.NextSibling {
		if c.Type != html.ElementNode {
			continue
		}
		switch c.Data {
		case "ol", "ul":
			navList(c, depth, docPath, out)
		case "li":
			for d := c.FirstChild; d != nil; d = d.NextSibling {
				if d.Type != html.ElementNode {
					continue
				}
				switch d.Data {
				case "a", "span":
					label := cleanText(textOf(d), 300)
					href := ""
					if d.Data == "a" {
						ref := attrOf(d, "href")
						if ref != "" {
							p, frag := resolve(docPath, ref)
							href = p
							if frag != "" {
								href += "#" + frag
							}
						}
					}
					if label != "" && href != "" {
						*out = append(*out, tocEntry{Label: label, Href: href, Depth: depth})
					}
				case "ol", "ul":
					navList(d, depth+1, docPath, out)
				}
			}
		}
	}
}

func readNCX(files map[string]*zip.File, ncxPath string) []tocEntry {
	data, err := readEntry(files, ncxPath)
	if err != nil {
		return nil
	}
	var ncx struct {
		Points []ncxPoint `xml:"navMap>navPoint"`
	}
	if xml.Unmarshal(data, &ncx) != nil {
		return nil
	}
	var out []tocEntry
	var walk func(pts []ncxPoint, depth int)
	walk = func(pts []ncxPoint, depth int) {
		for _, p := range pts {
			if len(out) >= maxTOC {
				return
			}
			label := cleanText(p.Label, 300)
			if p.Content.Src != "" && label != "" {
				href, frag := resolve(ncxPath, p.Content.Src)
				if frag != "" {
					href += "#" + frag
				}
				out = append(out, tocEntry{Label: label, Href: href, Depth: depth})
			}
			walk(p.Children, depth+1)
		}
	}
	walk(ncx.Points, 0)
	return out
}

type ncxPoint struct {
	Label   string `xml:"navLabel>text"`
	Content struct {
		Src string `xml:"src,attr"`
	} `xml:"content"`
	Children []ncxPoint `xml:"navPoint"`
}

func textOf(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.TextNode {
			b.WriteString(n.Data)
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return b.String()
}

func attrOf(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}
