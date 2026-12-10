package main

import (
	"bytes"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	htmlx "golang.org/x/net/html"
)

// chapterLinks says how references inside one chapter are rewritten. Links
// between chapters become chapter numbers the reader understands; images
// become requests for the book's own files. Nothing leaves the device.
type chapterLinks struct {
	bookID   string
	chapter  string         // path of this chapter inside the EPUB
	index    map[string]int // spine path -> chapter number
	current  int
	hasEntry func(string) bool
}

// skipTags are dropped together with everything inside them.
var skipTags = map[string]bool{
	"script": true, "style": true, "head": true, "title": true, "iframe": true,
	"object": true, "video": true, "audio": true, "canvas": true, "noscript": true,
	"template": true, "select": true, "textarea": true, "button": true, "form": true,
	"map": true, "applet": true, "frameset": true,
}

// allowed lists the elements a chapter may keep, with the attributes each
// may keep (id is kept everywhere). Anything else is dropped, its text kept.
var allowed = map[string][]string{
	"p": nil, "div": nil, "span": nil, "section": nil, "article": nil, "aside": nil,
	"header": nil, "footer": nil, "address": nil, "hgroup": nil,
	"h1": nil, "h2": nil, "h3": nil, "h4": nil, "h5": nil, "h6": nil,
	"blockquote": nil, "pre": nil, "code": nil, "em": nil, "i": nil, "b": nil,
	"strong": nil, "u": nil, "s": nil, "del": nil, "ins": nil, "small": nil,
	"big": nil, "sub": nil, "sup": nil, "mark": nil, "tt": nil, "cite": nil,
	"q": nil, "dfn": nil, "kbd": nil, "samp": nil, "var": nil, "abbr": {"title"},
	"time": {"datetime"}, "ruby": nil, "rt": nil, "rp": nil, "bdi": nil,
	"br": nil, "hr": nil, "wbr": nil,
	"ul": nil, "ol": {"start"}, "li": {"value"}, "dl": nil, "dt": nil, "dd": nil,
	"table": nil, "caption": nil, "thead": nil, "tbody": nil, "tfoot": nil,
	"tr": nil, "td": {"colspan", "rowspan"}, "th": {"colspan", "rowspan"},
	"col": nil, "colgroup": nil,
	"figure": nil, "figcaption": nil,
	"img": {"src", "alt"}, "a": {"href"},
}

var voidTags = map[string]bool{"br": true, "hr": true, "wbr": true, "img": true, "col": true}

var anchorRE = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,120}$`)

type renderer struct {
	out   bytes.Buffer
	stack []string
	skip  string
	lk    chapterLinks
}

// renderChapter returns the chapter's markup with only the allowed elements,
// attributes and references. The output is HTML the reader inserts as is.
func renderChapter(src []byte, lk chapterLinks) []byte {
	r := &renderer{lk: lk}
	z := htmlx.NewTokenizer(bytes.NewReader(src))
	for {
		tt := z.Next()
		switch tt {
		case htmlx.ErrorToken:
			r.closeTo(0)
			return r.out.Bytes()
		case htmlx.TextToken:
			if r.skip == "" {
				r.out.WriteString(html.EscapeString(string(z.Text())))
			}
		case htmlx.StartTagToken, htmlx.SelfClosingTagToken:
			name, hasAttr := z.TagName()
			tag := string(name)
			attrs := readAttrs(z, hasAttr)
			if r.skip != "" {
				continue
			}
			if skipTags[tag] {
				if tt == htmlx.StartTagToken {
					r.skip = tag
				}
				continue
			}
			r.start(tag, attrs, tt == htmlx.SelfClosingTagToken)
		case htmlx.EndTagToken:
			name, _ := z.TagName()
			tag := string(name)
			if r.skip != "" {
				if tag == r.skip {
					r.skip = ""
				}
				continue
			}
			r.end(tag)
		}
	}
}

type pair struct{ key, val string }

func readAttrs(z *htmlx.Tokenizer, hasAttr bool) []pair {
	var out []pair
	for hasAttr {
		k, v, more := z.TagAttr()
		out = append(out, pair{string(k), string(v)})
		hasAttr = more
	}
	return out
}

func attr(attrs []pair, key string) (string, bool) {
	for _, p := range attrs {
		if p.key == key {
			return p.val, true
		}
	}
	return "", false
}

func (r *renderer) start(tag string, attrs []pair, selfClosing bool) {
	// SVG cover pages wrap the picture in <image>; show it as an image.
	if tag == "image" {
		ref, ok := attr(attrs, "xlink:href")
		if !ok {
			ref, ok = attr(attrs, "href")
		}
		if ok {
			r.image(ref, "")
		}
		return
	}
	switch tag {
	case "a":
		ref, _ := attr(attrs, "href")
		if idx, frag, ok := r.lk.link(ref); ok {
			r.out.WriteString(`<a data-ch="` + strconv.Itoa(idx) + `"`)
			if frag != "" {
				r.out.WriteString(` data-frag="` + html.EscapeString(frag) + `"`)
			}
			r.out.WriteString(`>`)
			r.stack = append(r.stack, "a")
		}
		return
	case "img":
		src, _ := attr(attrs, "src")
		alt, _ := attr(attrs, "alt")
		r.image(src, alt)
		return
	}
	keep, ok := allowed[tag]
	if !ok {
		return
	}
	r.out.WriteString("<" + tag)
	if id, ok := attr(attrs, "id"); ok && anchorRE.MatchString(id) {
		r.out.WriteString(` id="` + id + `"`)
	}
	for _, p := range attrs {
		for _, k := range keep {
			if p.key == k && k != "href" && k != "src" && k != "alt" {
				r.out.WriteString(" " + k + `="` + html.EscapeString(p.val) + `"`)
			}
		}
	}
	r.out.WriteString(">")
	if voidTags[tag] {
		return
	}
	if selfClosing {
		r.out.WriteString("</" + tag + ">")
		return
	}
	r.stack = append(r.stack, tag)
}

// image writes an image that exists in the book. Pictures from elsewhere
// are dropped, so a page never fetches from the network.
func (r *renderer) image(ref, alt string) {
	if target, ok := r.lk.resource(ref); ok {
		r.out.WriteString(`<img src="api/books/` + r.lk.bookID + `/res?p=` + url.QueryEscape(target) + `" alt="` + html.EscapeString(alt) + `">`)
	}
}

func (r *renderer) end(tag string) {
	if voidTags[tag] {
		return
	}
	for i := len(r.stack) - 1; i >= 0; i-- {
		if r.stack[i] == tag {
			r.closeTo(i)
			return
		}
	}
}

// closeTo closes every open element from the top of the stack down to index i.
func (r *renderer) closeTo(i int) {
	for j := len(r.stack) - 1; j >= i; j-- {
		r.out.WriteString("</" + r.stack[j] + ">")
	}
	r.stack = r.stack[:i]
}

// link resolves a reference to another part of the book. External links
// return false, so their text stays but they are not clickable.
func (lk chapterLinks) link(ref string) (int, string, bool) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return 0, "", false
	}
	u, err := url.Parse(ref)
	if err != nil || u.Scheme != "" || u.Host != "" {
		return 0, "", false
	}
	target, frag := resolve(lk.chapter, ref)
	idx, ok := lk.index[target]
	if !ok {
		return 0, "", false
	}
	return idx, frag, true
}

// resource resolves a picture reference to a file inside the book.
func (lk chapterLinks) resource(ref string) (string, bool) {
	ref = strings.TrimSpace(ref)
	u, err := url.Parse(ref)
	if err != nil || u.Scheme != "" || u.Host != "" || ref == "" {
		return "", false
	}
	target, _ := resolve(lk.chapter, ref)
	if !lk.hasEntry(target) || !imageType(target) {
		return "", false
	}
	return target, true
}

// imageType reports whether a file name is a picture the reader shows.
func imageType(name string) bool {
	return contentTypeFor(name) != ""
}

// contentTypeFor names the picture formats the reader shows. SVG is not
// included: it can carry script, and the reader never needs it.
func contentTypeFor(name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.HasSuffix(n, ".jpg"), strings.HasSuffix(n, ".jpeg"):
		return "image/jpeg"
	case strings.HasSuffix(n, ".png"):
		return "image/png"
	case strings.HasSuffix(n, ".gif"):
		return "image/gif"
	case strings.HasSuffix(n, ".webp"):
		return "image/webp"
	}
	return ""
}
