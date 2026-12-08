package main

import (
	"net/url"
	"regexp"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// HTML mail is untrusted. It is rebuilt from an allowlist of elements and
// attributes, then shown in a sandboxed frame without scripts and with a
// strict CSP. Remote content (images, CSS backgrounds) is removed unless
// the person asks for it, so opening a message tells no sender anything.

type sanitizeOpts struct {
	RemoteImages bool                       // keep http(s) images and CSS backgrounds
	CID          func(cid string) string    // inline picture by Content-ID: data URI, or ""
	Remote       func(src string) string    // optional: replace a remote image (saved copies)
	quote        bool                       // used for reply quoting: drop remote images entirely
	countBlocked *int
}

type sanitized struct {
	HTML      string
	Blocked   int    // remote images or backgrounds that were left out
	BodyStyle string // the mail's own <body> style and colours
}

// dropWithContent are elements removed together with everything in them.
var dropWithContent = map[string]bool{
	"script": true, "style": true, "noscript": true, "iframe": true, "frame": true, "frameset": true,
	"object": true, "embed": true, "applet": true, "svg": true, "math": true, "template": true,
	"link": true, "meta": true, "base": true, "title": true, "head": true, "audio": true, "video": true,
	"canvas": true, "input": true, "select": true, "textarea": true, "button": true, "option": true,
	"datalist": true, "dialog": true, "portal": true, "param": true, "source": true, "track": true,
	"map": true, "area": true, "xml": true,
}

// allowed elements and the attributes each may keep (beyond the global ones).
var allowedTags = map[string][]string{
	"a": {"href", "name"}, "abbr": nil, "address": nil, "b": nil, "bdi": nil, "bdo": nil, "big": nil,
	"blockquote": {"type"}, "br": nil, "caption": nil, "center": nil, "cite": nil, "code": nil,
	"col": {"span", "width"}, "colgroup": {"span", "width"}, "dd": nil, "del": nil, "details": nil,
	"dfn": nil, "div": nil, "dl": nil, "dt": nil, "em": nil, "figcaption": nil, "figure": nil,
	"font": {"color", "face", "size"}, "h1": nil, "h2": nil, "h3": nil, "h4": nil, "h5": nil, "h6": nil,
	"hr": {"size", "noshade"}, "i": nil, "img": {"src", "alt", "width", "height", "hspace", "vspace"},
	"ins": nil, "kbd": nil, "li": {"value"}, "mark": nil, "ol": {"start", "type", "reversed"},
	"p": nil, "pre": nil, "q": nil, "s": nil, "samp": nil, "small": nil, "span": nil, "strike": nil,
	"strong": nil, "sub": nil, "summary": nil, "sup": nil,
	"table": {"cellpadding", "cellspacing", "border", "width", "height", "background", "frame", "rules", "summary"},
	"tbody": nil, "td": {"colspan", "rowspan", "width", "height", "nowrap", "background", "headers", "scope"},
	"tfoot": nil, "th": {"colspan", "rowspan", "width", "height", "nowrap", "background", "scope"},
	"thead": nil, "time": {"datetime"}, "tr": {"height"}, "tt": nil, "u": nil, "ul": {"type"}, "var": nil, "wbr": nil,
}

var globalAttrs = map[string]bool{"align": true, "valign": true, "bgcolor": true, "color": true, "dir": true, "lang": true, "title": true, "style": true, "border": true, "width": true, "height": true}

var voidTags = map[string]bool{"br": true, "hr": true, "img": true, "wbr": true, "col": true}

// sanitizeHTML rebuilds untrusted HTML from the allowlist.
func sanitizeHTML(src string, o sanitizeOpts) sanitized {
	doc, err := html.Parse(strings.NewReader(src))
	if err != nil {
		return sanitized{HTML: html.EscapeString(src)}
	}
	var res sanitized
	o.countBlocked = &res.Blocked
	var b strings.Builder
	body := findBody(doc)
	if body == nil {
		body = doc
	}
	if body.DataAtom == atom.Body {
		var st []string
		for _, at := range body.Attr {
			switch strings.ToLower(at.Key) {
			case "style":
				if s := cleanStyle(at.Val, o); s != "" {
					st = append(st, s)
				}
			case "bgcolor":
				if colorRe.MatchString(at.Val) {
					st = append(st, "background-color:"+at.Val)
				}
			case "text":
				if colorRe.MatchString(at.Val) {
					st = append(st, "color:"+at.Val)
				}
			}
		}
		res.BodyStyle = strings.Join(st, ";")
	}
	for c := body.FirstChild; c != nil; c = c.NextSibling {
		writeNode(&b, c, o, 0)
	}
	res.HTML = b.String()
	return res
}

func findBody(n *html.Node) *html.Node {
	if n.Type == html.ElementNode && n.DataAtom == atom.Body {
		return n
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if f := findBody(c); f != nil {
			return f
		}
	}
	return nil
}

const maxDepth = 200

func writeNode(b *strings.Builder, n *html.Node, o sanitizeOpts, depth int) {
	if depth > maxDepth {
		return
	}
	switch n.Type {
	case html.TextNode:
		b.WriteString(html.EscapeString(n.Data))
		return
	case html.ElementNode:
	default:
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			writeNode(b, c, o, depth+1)
		}
		return
	}
	tag := strings.ToLower(n.Data)
	if n.Namespace != "" || dropWithContent[tag] {
		return
	}
	extra, ok := allowedTags[tag]
	if !ok {
		// Unknown or structural (html, body, form, o:p...): keep the content.
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			writeNode(b, c, o, depth+1)
		}
		return
	}
	attrs := cleanAttrs(tag, n.Attr, extra, o)
	if tag == "img" && attrs == nil {
		return // image dropped (blocked or unsafe)
	}
	b.WriteByte('<')
	b.WriteString(tag)
	for _, a := range attrs {
		b.WriteByte(' ')
		b.WriteString(a.Key)
		b.WriteString(`="`)
		b.WriteString(html.EscapeString(a.Val))
		b.WriteByte('"')
	}
	b.WriteByte('>')
	if voidTags[tag] {
		return
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		writeNode(b, c, o, depth+1)
	}
	b.WriteString("</")
	b.WriteString(tag)
	b.WriteByte('>')
}

var (
	colorRe  = regexp.MustCompile(`^(#[0-9A-Fa-f]{3,8}|[A-Za-z]{3,20}|rgba?\([0-9., %]+\))$`)
	numberRe = regexp.MustCompile(`^[0-9]{1,5}(%|px)?$`)
	dataImg  = regexp.MustCompile(`^data:image/(png|gif|jpeg|jpg|webp|bmp);base64,[A-Za-z0-9+/=\s]+$`)
)

func cleanAttrs(tag string, in []html.Attribute, extra []string, o sanitizeOpts) []html.Attribute {
	ok := map[string]bool{}
	for _, e := range extra {
		ok[e] = true
	}
	var out []html.Attribute
	hasSrc := false
	for _, a := range in {
		if a.Namespace != "" {
			continue
		}
		k := strings.ToLower(a.Key)
		if !ok[k] && !globalAttrs[k] {
			continue // on*, class, id, srcset, formaction...
		}
		v := strings.TrimSpace(a.Val)
		switch k {
		case "href":
			if u := safeLink(v); u != "" {
				out = append(out, html.Attribute{Key: "href", Val: u})
			}
		case "src":
			if tag != "img" {
				continue
			}
			if s := imageSrc(v, o); s != "" {
				out = append(out, html.Attribute{Key: "src", Val: s})
				hasSrc = true
			}
		case "background":
			if s := imageSrc(v, o); s != "" && !strings.HasPrefix(s, "data:") {
				out = append(out, html.Attribute{Key: "background", Val: s})
			}
		case "style":
			if s := cleanStyle(v, o); s != "" {
				out = append(out, html.Attribute{Key: "style", Val: s})
			}
		case "bgcolor", "color":
			if colorRe.MatchString(v) {
				out = append(out, html.Attribute{Key: k, Val: v})
			}
		case "width", "height", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "span", "start", "size", "hspace", "vspace", "value":
			if numberRe.MatchString(v) {
				out = append(out, html.Attribute{Key: k, Val: v})
			}
		case "type":
			if tag == "blockquote" && strings.EqualFold(v, "cite") || tag == "ol" || tag == "ul" {
				out = append(out, html.Attribute{Key: k, Val: clip(v, 16)})
			}
		default:
			out = append(out, html.Attribute{Key: k, Val: clip(v, 512)})
		}
	}
	if tag == "a" {
		for _, a := range out {
			if a.Key == "href" && !strings.HasPrefix(a.Val, "#") {
				out = append(out, html.Attribute{Key: "target", Val: "_blank"}, html.Attribute{Key: "rel", Val: "noopener noreferrer"})
				break
			}
		}
	}
	if tag == "img" && !hasSrc {
		if o.quote {
			return nil
		}
		// Keep a placeholder of the right size, so the layout holds.
		out = append(out, html.Attribute{Key: "data-blocked", Val: "1"})
	}
	if out == nil {
		out = []html.Attribute{}
	}
	return out
}

// safeLink allows web, mail and phone links and in-page anchors.
func safeLink(v string) string {
	v = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, v)
	if strings.HasPrefix(v, "#") {
		return v
	}
	u, err := url.Parse(v)
	if err != nil {
		return ""
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https", "mailto", "tel":
		return u.String()
	}
	return ""
}

// imageSrc decides what an image source becomes.
func imageSrc(v string, o sanitizeOpts) string {
	lv := strings.ToLower(v)
	switch {
	case strings.HasPrefix(lv, "cid:"):
		if o.CID == nil || o.quote {
			return ""
		}
		cid, _ := url.PathUnescape(v[4:])
		return o.CID(cid)
	case strings.HasPrefix(lv, "data:"):
		if len(v) < 2<<20 && dataImg.MatchString(v) {
			return v
		}
		return ""
	case strings.HasPrefix(lv, "http://"), strings.HasPrefix(lv, "https://"), strings.HasPrefix(lv, "//"):
		if strings.HasPrefix(lv, "//") {
			v = "https:" + v
		}
		if o.Remote != nil {
			if s := o.Remote(v); s != "" {
				return s
			}
		}
		if o.RemoteImages && !o.quote {
			if u := safeLink(v); u != "" {
				return u
			}
		}
		if o.countBlocked != nil && !o.quote {
			*o.countBlocked++
		}
		return ""
	}
	return ""
}

var (
	propRe   = regexp.MustCompile(`^-?[a-z][a-z0-9-]{0,40}$`)
	cssURLRe = regexp.MustCompile(`(?i)url\(\s*['"]?([^'")]*)['"]?\s*\)`)
)

// cleanStyle keeps harmless declarations of a style attribute. Anything
// that could run code, load from elsewhere or escape the frame is dropped.
func cleanStyle(s string, o sanitizeOpts) string {
	if len(s) > 8<<10 {
		s = s[:8<<10]
	}
	var out []string
	for _, decl := range strings.Split(s, ";") {
		i := strings.IndexByte(decl, ':')
		if i < 0 {
			continue
		}
		prop := strings.ToLower(strings.TrimSpace(decl[:i]))
		val := strings.TrimSpace(decl[i+1:])
		lv := strings.ToLower(val)
		if !propRe.MatchString(prop) || val == "" {
			continue
		}
		if strings.Contains(lv, "expression") || strings.Contains(lv, "javascript:") || strings.Contains(lv, "vbscript:") ||
			strings.Contains(lv, "@import") || strings.Contains(val, "\\") || strings.Contains(lv, "behavior") ||
			strings.Contains(prop, "binding") || strings.Contains(lv, "<") || strings.Contains(lv, "/*") {
			continue
		}
		if prop == "position" && lv != "relative" && lv != "static" {
			continue
		}
		if strings.Contains(lv, "url(") {
			keep := true
			val = cssURLRe.ReplaceAllStringFunc(val, func(m string) string {
				src := cssURLRe.FindStringSubmatch(m)[1]
				r := imageSrc(strings.TrimSpace(src), o)
				if r == "" || strings.ContainsAny(r, `"'()`) {
					keep = false
					return ""
				}
				return `url("` + r + `")`
			})
			if !keep || strings.Contains(strings.ToLower(cssURLRe.ReplaceAllString(val, "")), "url(") {
				continue
			}
		}
		out = append(out, prop+":"+val)
	}
	return strings.Join(out, ";")
}

// ---- plain text ------------------------------------------------------------

var linkRe = regexp.MustCompile(`https?://[^\s<>"]+[^\s<>".,;:!?)\]'}]`)

// textToHTML shows a plain-text message: escaped, links made clickable and
// quoted lines ("> ") as nested quotes.
func textToHTML(s string) string {
	var b strings.Builder
	level := 0
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	for i, line := range lines {
		l := 0
		rest := line
		for {
			t := strings.TrimLeft(rest, " ")
			if strings.HasPrefix(t, ">") {
				l++
				rest = strings.TrimPrefix(t[1:], " ")
				continue
			}
			break
		}
		if l > 20 {
			l = 20
		}
		for level < l {
			b.WriteString(`<blockquote type="cite">`)
			level++
		}
		for level > l {
			b.WriteString(`</blockquote>`)
			level--
		}
		b.WriteString(linkify(rest))
		if i < len(lines)-1 {
			b.WriteString("\n")
		}
	}
	for ; level > 0; level-- {
		b.WriteString(`</blockquote>`)
	}
	return `<div class="plain">` + b.String() + `</div>`
}

func linkify(s string) string {
	var b strings.Builder
	last := 0
	for _, m := range linkRe.FindAllStringIndex(s, -1) {
		b.WriteString(html.EscapeString(s[last:m[0]]))
		u := s[m[0]:m[1]]
		if safe := safeLink(u); safe != "" {
			b.WriteString(`<a href="` + html.EscapeString(safe) + `" target="_blank" rel="noopener noreferrer">` + html.EscapeString(u) + `</a>`)
		} else {
			b.WriteString(html.EscapeString(u))
		}
		last = m[1]
	}
	b.WriteString(html.EscapeString(s[last:]))
	return b.String()
}

// mailDoc wraps sanitized content in the document the reading frame shows.
// Plain text follows the system appearance; HTML mail keeps the light
// background its authors designed for.
func mailDoc(content, bodyStyle string, plain bool) string {
	scheme := "light"
	dark := ""
	if plain {
		scheme = "light dark"
		dark = `@media (prefers-color-scheme: dark){body{background:#1c1c1e;color:#f5f5f7}a{color:#0a84ff}blockquote[type=cite]{border-color:#3a3a3c;color:#98989d}}`
	}
	style := ""
	if bodyStyle != "" {
		style = ` style="` + html.EscapeString(bodyStyle) + `"`
	}
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="color-scheme" content="` + scheme + `"><meta name="referrer" content="no-referrer"><style>` +
		`html{-webkit-text-size-adjust:100%}body{margin:0;padding:18px 22px 28px;font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,"Segoe UI",Roboto,sans-serif;color:#1d1d1f;background:#fff;overflow-wrap:anywhere}` +
		`img{max-width:100%;height:auto}img[data-blocked]{display:inline-block;background:repeating-linear-gradient(45deg,#f2f2f7,#f2f2f7 6px,#e5e5ea 6px,#e5e5ea 12px);min-width:16px;min-height:16px;border-radius:4px}` +
		`table{max-width:100%}pre{white-space:pre-wrap}a{color:#0066cc}` +
		`blockquote[type=cite]{margin:8px 0 8px 2px;padding:0 0 0 12px;border-left:3px solid #c7c7cc;color:#515154}` +
		`.plain{white-space:pre-wrap;font-family:inherit}.wrap{max-width:100%}` + dark +
		`</style></head><body><div class="wrap"` + style + `>` + content + `</div></body></html>`
}

// bodyCSP is the policy of the reading frame: no scripts, nothing from
// elsewhere unless remote images were allowed, links open in new tabs.
func bodyCSP(remote bool) string {
	img := "img-src data:"
	if remote {
		img = "img-src data: https: http:"
	}
	return "default-src 'none'; " + img + "; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox"
}
