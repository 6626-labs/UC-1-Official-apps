package main

// A compact CommonMark-style Markdown renderer with the GitHub extensions
// people expect (tables, task lists, strikethrough, bare links) and TeX
// math through the shared math renderer. Raw HTML is never passed through:
// it is shown as text. Nesting is capped and closing-delimiter searches that
// fail are remembered, so pathological input stays linear-ish.

import (
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxBlockDepth  = 24
	maxInlineDepth = 12
)

type mdRenderer struct {
	inlineDepth int
	inLink      bool
}

// RenderMarkdown renders Markdown source to safe HTML.
func RenderMarkdown(src string) string {
	src = strings.ReplaceAll(src, "\r\n", "\n")
	src = strings.ReplaceAll(src, "\r", "\n")
	src = strings.ReplaceAll(src, "\x00", "\uFFFD")
	lines := strings.Split(src, "\n")
	for k, l := range lines {
		if strings.HasPrefix(l, "\t") || strings.HasPrefix(l, " \t") || strings.HasPrefix(l, "  \t") || strings.HasPrefix(l, "   \t") {
			lines[k] = expandLeadingTabs(l)
		}
	}
	m := &mdRenderer{}
	var b strings.Builder
	m.blocks(&b, lines, 0, false)
	return b.String()
}

func expandLeadingTabs(l string) string {
	var b strings.Builder
	col := 0
	k := 0
	for ; k < len(l) && (l[k] == ' ' || l[k] == '\t'); k++ {
		if l[k] == '\t' {
			n := 4 - col%4
			b.WriteString(strings.Repeat(" ", n))
			col += n
		} else {
			b.WriteByte(' ')
			col++
		}
	}
	return b.String() + l[k:]
}

func isBlank(l string) bool { return strings.TrimSpace(l) == "" }

func indentOf(l string) int {
	n := 0
	for n < len(l) && l[n] == ' ' {
		n++
	}
	return n
}

// stripIndent removes up to n leading spaces.
func stripIndent(l string, n int) string {
	k := 0
	for k < n && k < len(l) && l[k] == ' ' {
		k++
	}
	return l[k:]
}

func isHR(t string) bool {
	if t == "" || (t[0] != '*' && t[0] != '-' && t[0] != '_') {
		return false
	}
	n := 0
	for k := 0; k < len(t); k++ {
		switch t[k] {
		case t[0]:
			n++
		case ' ', '\t':
		default:
			return false
		}
	}
	return n >= 3
}

func atxLevel(t string) int {
	n := 0
	for n < len(t) && t[n] == '#' {
		n++
	}
	if n == 0 || n > 6 || n < len(t) && t[n] != ' ' && t[n] != '\t' {
		return 0
	}
	return n
}

func fenceOf(t string) (byte, int) {
	if len(t) < 3 || (t[0] != '`' && t[0] != '~') {
		return 0, 0
	}
	n := 0
	for n < len(t) && t[n] == t[0] {
		n++
	}
	if n < 3 || t[0] == '`' && strings.Contains(t[n:], "`") {
		return 0, 0
	}
	return t[0], n
}

type listMarker struct {
	ordered bool
	ch      byte // bullet char or ) / . for ordered
	start   int
	width   int // indent of the content
	rest    string
}

func parseMarker(l string) (listMarker, bool) {
	ind := indentOf(l)
	if ind > 3 {
		return listMarker{}, false
	}
	t := l[ind:]
	var m listMarker
	k := 0
	switch {
	case t != "" && (t[0] == '-' || t[0] == '*' || t[0] == '+'):
		m.ch = t[0]
		k = 1
	default:
		for k < len(t) && k < 9 && t[k] >= '0' && t[k] <= '9' {
			k++
		}
		if k == 0 || k >= len(t) || (t[k] != '.' && t[k] != ')') {
			return m, false
		}
		m.ordered = true
		m.start, _ = strconv.Atoi(t[:k])
		m.ch = t[k]
		k++
	}
	if k < len(t) && t[k] != ' ' {
		return m, false
	}
	sp := 0
	for k+sp < len(t) && t[k+sp] == ' ' {
		sp++
	}
	if sp > 4 || k+sp == len(t) {
		sp = 1
	}
	m.width = ind + k + sp
	if k+sp <= len(t) {
		m.rest = t[min(k+sp, len(t)):]
	}
	return m, true
}

// startsBlock reports whether a line would interrupt a paragraph.
func startsBlock(l string) bool {
	if indentOf(l) > 3 {
		return false
	}
	t := strings.TrimLeft(l, " ")
	if atxLevel(t) > 0 || isHR(t) || strings.HasPrefix(t, ">") || strings.HasPrefix(t, "$$") {
		return true
	}
	if c, _ := fenceOf(t); c != 0 {
		return true
	}
	if m, ok := parseMarker(l); ok && strings.TrimSpace(m.rest) != "" && (!m.ordered || m.start == 1) {
		return true
	}
	return false
}

func (m *mdRenderer) blocks(b *strings.Builder, lines []string, depth int, tight bool) {
	noMathClose := false
	for i := 0; i < len(lines); {
		line := lines[i]
		if isBlank(line) {
			i++
			continue
		}
		ind := indentOf(line)
		if ind >= 4 {
			j := i
			var code []string
			for j < len(lines) && (isBlank(lines[j]) || indentOf(lines[j]) >= 4) {
				code = append(code, stripIndent(lines[j], 4))
				j++
			}
			for len(code) > 0 && isBlank(code[len(code)-1]) {
				code = code[:len(code)-1]
				j--
			}
			b.WriteString("<pre><code>" + esc(strings.Join(code, "\n")) + "\n</code></pre>\n")
			i = j
			continue
		}
		t := line[ind:]
		if ch, n := fenceOf(t); ch != 0 {
			info := strings.TrimSpace(t[n:])
			j := i + 1
			var code []string
			for ; j < len(lines); j++ {
				lt := strings.TrimLeft(lines[j], " ")
				if indentOf(lines[j]) < 4 {
					if c2, n2 := fenceOf(lt); c2 == ch && n2 >= n && strings.TrimSpace(lt[n2:]) == "" {
						break
					}
				}
				code = append(code, stripIndent(lines[j], ind))
			}
			i = j + 1
			lang := ""
			if f := strings.Fields(info); len(f) > 0 {
				lang = f[0]
			}
			body := strings.Join(code, "\n")
			if lang == "math" {
				b.WriteString(`<div class="eq">` + RenderMath(body, true) + "</div>\n")
				continue
			}
			b.WriteString("<pre><code")
			if cls := langClass(lang); cls != "" {
				b.WriteString(` class="language-` + cls + `"`)
			}
			b.WriteString(">" + esc(body))
			if len(code) > 0 {
				b.WriteString("\n")
			}
			b.WriteString("</code></pre>\n")
			continue
		}
		if strings.HasPrefix(t, "$$") && !noMathClose {
			rest := strings.TrimSpace(t[2:])
			if strings.HasSuffix(rest, "$$") {
				b.WriteString(`<div class="eq">` + RenderMath(strings.TrimSuffix(rest, "$$"), true) + "</div>\n")
				i++
				continue
			}
			j := i + 1
			for j < len(lines) && !strings.HasSuffix(strings.TrimSpace(lines[j]), "$$") {
				j++
			}
			if j < len(lines) {
				body := rest + "\n" + strings.Join(lines[i+1:j], "\n") + "\n" + strings.TrimSuffix(strings.TrimSpace(lines[j]), "$$")
				b.WriteString(`<div class="eq">` + RenderMath(body, true) + "</div>\n")
				i = j + 1
				continue
			}
			noMathClose = true
		}
		if lvl := atxLevel(t); lvl > 0 {
			h := strings.TrimSpace(t[lvl:])
			if k := strings.TrimRight(h, "#"); k != h && (k == "" || strings.HasSuffix(k, " ")) {
				h = strings.TrimSpace(k)
			}
			tag := "h" + strconv.Itoa(lvl)
			b.WriteString("<" + tag + ">" + m.inline(h) + "</" + tag + ">\n")
			i++
			continue
		}
		if isHR(t) {
			b.WriteString("<hr>\n")
			i++
			continue
		}
		if depth >= maxBlockDepth {
			// Too deeply nested: the rest is plain text.
			b.WriteString("<p>" + esc(strings.Join(lines[i:], "\n")) + "</p>\n")
			return
		}
		if strings.HasPrefix(t, ">") {
			var inner []string
			j := i
			for j < len(lines) {
				l := lines[j]
				lt := strings.TrimLeft(l, " ")
				if indentOf(l) < 4 && strings.HasPrefix(lt, ">") {
					lt = lt[1:]
					if strings.HasPrefix(lt, " ") {
						lt = lt[1:]
					}
					inner = append(inner, lt)
					j++
					continue
				}
				if isBlank(l) || startsBlock(l) || len(inner) == 0 || isBlank(inner[len(inner)-1]) {
					break
				}
				inner = append(inner, l) // lazy continuation
				j++
			}
			b.WriteString("<blockquote>\n")
			m.blocks(b, inner, depth+1, false)
			b.WriteString("</blockquote>\n")
			i = j
			continue
		}
		if mk, ok := parseMarker(line); ok {
			i = m.list(b, lines, i, mk, depth)
			continue
		}
		if i+1 < len(lines) && strings.Contains(t, "|") {
			if aligns, ok := tableDelims(lines[i+1]); ok {
				if head := splitRow(t); len(head) == len(aligns) {
					i = m.table(b, lines, i, head, aligns)
					continue
				}
			}
		}
		// Paragraph, possibly a setext heading.
		var para []string
		j := i
		level := 0
		for j < len(lines) {
			l := lines[j]
			if isBlank(l) {
				break
			}
			if len(para) > 0 {
				lt := strings.TrimSpace(l)
				if indentOf(l) < 4 && lt != "" && (strings.Trim(lt, "=") == "" || strings.Trim(lt, "-") == "") {
					if lt[0] == '=' {
						level = 1
					} else {
						level = 2
					}
					j++
					break
				}
				if startsBlock(l) {
					break
				}
			}
			para = append(para, strings.TrimLeft(l, " \t"))
			j++
		}
		i = j
		text := strings.TrimRight(strings.Join(para, "\n"), " \t")
		switch {
		case level > 0:
			tag := "h" + strconv.Itoa(level)
			b.WriteString("<" + tag + ">" + m.inline(text) + "</" + tag + ">\n")
		case tight:
			b.WriteString(m.inline(text) + "\n")
		default:
			b.WriteString("<p>" + m.inline(text) + "</p>\n")
		}
	}
}

func langClass(s string) string {
	var b strings.Builder
	for _, c := range s {
		if c < 0x80 && (isASCIILetter(byte(c)) || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '+') {
			b.WriteRune(c)
		}
		if b.Len() >= 32 {
			break
		}
	}
	return b.String()
}

// list renders the list starting at lines[i] and returns the next index.
func (m *mdRenderer) list(b *strings.Builder, lines []string, i int, first listMarker, depth int) int {
	type item struct {
		lines []string
		task  int // 0 none, 1 open, 2 done
	}
	var items []item
	loose := false
	j := i
	mk := first
	for {
		it := item{lines: []string{mk.rest}}
		j++
		sawBlank := false
		for j < len(lines) {
			l := lines[j]
			if isBlank(l) {
				it.lines = append(it.lines, "")
				sawBlank = true
				j++
				continue
			}
			if indentOf(l) >= mk.width {
				if sawBlank {
					loose = true
				}
				it.lines = append(it.lines, stripIndent(l, mk.width))
				sawBlank = false
				j++
				continue
			}
			if !sawBlank && !startsBlock(l) {
				if _, isItem := parseMarker(l); !isItem {
					it.lines = append(it.lines, strings.TrimLeft(l, " ")) // lazy continuation
					j++
					continue
				}
			}
			break
		}
		// Trailing blank lines belong between items, not to the item.
		trail := 0
		for len(it.lines) > 1 && it.lines[len(it.lines)-1] == "" {
			it.lines = it.lines[:len(it.lines)-1]
			trail++
		}
		t := it.lines[0]
		if len(t) >= 3 && t[0] == '[' && t[2] == ']' && (len(t) == 3 || t[3] == ' ') {
			switch t[1] {
			case ' ':
				it.task = 1
			case 'x', 'X':
				it.task = 2
			}
			if it.task > 0 {
				it.lines[0] = strings.TrimLeft(t[3:], " ")
			}
		}
		items = append(items, it)
		if j >= len(lines) {
			break
		}
		next, ok := parseMarker(lines[j])
		if !ok || next.ordered != first.ordered || next.ch != first.ch || isHR(strings.TrimLeft(lines[j], " ")) {
			break
		}
		if trail > 0 {
			loose = true
		}
		mk = next
	}
	tag := "ul"
	if first.ordered {
		tag = "ol"
		if first.start != 1 {
			b.WriteString(`<ol start="` + strconv.Itoa(first.start) + `">` + "\n")
		} else {
			b.WriteString("<ol>\n")
		}
	} else {
		b.WriteString("<ul>\n")
	}
	for _, it := range items {
		switch it.task {
		case 1:
			b.WriteString(`<li class="task"><input type="checkbox" disabled> `)
		case 2:
			b.WriteString(`<li class="task"><input type="checkbox" checked disabled> `)
		default:
			b.WriteString("<li>")
		}
		m.blocks(b, it.lines, depth+1, !loose)
		b.WriteString("</li>\n")
	}
	b.WriteString("</" + tag + ">\n")
	return j
}

func tableDelims(l string) ([]string, bool) {
	if !strings.Contains(l, "-") || indentOf(l) > 3 {
		return nil, false
	}
	cells := splitRow(strings.TrimSpace(l))
	aligns := make([]string, len(cells))
	for k, c := range cells {
		c = strings.TrimSpace(c)
		left, right := strings.HasPrefix(c, ":"), strings.HasSuffix(c, ":")
		c = strings.Trim(c, ":")
		if c == "" || strings.Trim(c, "-") != "" {
			return nil, false
		}
		switch {
		case left && right:
			aligns[k] = "center"
		case right:
			aligns[k] = "right"
		case left:
			aligns[k] = "left"
		}
	}
	return aligns, true
}

// splitRow splits a table row on unescaped pipes, outside code spans.
func splitRow(l string) []string {
	l = strings.TrimSpace(l)
	l = strings.TrimPrefix(l, "|")
	if strings.HasSuffix(l, "|") && !strings.HasSuffix(l, `\|`) {
		l = l[:len(l)-1]
	}
	var cells []string
	var cur strings.Builder
	code := false
	for k := 0; k < len(l); k++ {
		c := l[k]
		switch {
		case c == '\\' && k+1 < len(l) && l[k+1] == '|':
			cur.WriteByte('|')
			k++
		case c == '`':
			code = !code
			cur.WriteByte(c)
		case c == '|' && !code:
			cells = append(cells, strings.TrimSpace(cur.String()))
			cur.Reset()
		default:
			cur.WriteByte(c)
		}
	}
	return append(cells, strings.TrimSpace(cur.String()))
}

func (m *mdRenderer) table(b *strings.Builder, lines []string, i int, head, aligns []string) int {
	cell := func(tag, content, align string) {
		if align != "" {
			b.WriteString("<" + tag + ` style="text-align:` + align + `">`)
		} else {
			b.WriteString("<" + tag + ">")
		}
		b.WriteString(m.inline(content) + "</" + tag + ">")
	}
	b.WriteString(`<div class="tablewrap"><table><thead><tr>`)
	for k, h := range head {
		cell("th", h, aligns[k])
	}
	b.WriteString("</tr></thead><tbody>")
	j := i + 2
	for ; j < len(lines); j++ {
		l := lines[j]
		if isBlank(l) || !strings.Contains(l, "|") && startsBlock(l) {
			break
		}
		row := splitRow(l)
		b.WriteString("<tr>")
		for k := range aligns {
			c := ""
			if k < len(row) {
				c = row[k]
			}
			cell("td", c, aligns[k])
		}
		b.WriteString("</tr>")
	}
	b.WriteString("</tbody></table></div>\n")
	return j
}

// ---- inline ---------------------------------------------------------------

type inode struct {
	html      string
	ch        byte // delimiter run character, 0 for text
	n, orig   int
	canOpen   bool
	canClose  bool
	open      string
	close     string
	prev, nxt int // delimiter list links
}

func isPunct(r rune) bool { return unicode.IsPunct(r) || unicode.IsSymbol(r) }

func asciiPunct(c byte) bool {
	return c > 0x20 && c < 0x7f && !(c >= '0' && c <= '9' || isASCIILetter(c))
}

// matchBrackets pairs [ and ] in one pass (backslash escapes respected).
func matchBrackets(s string) map[int]int {
	var stack []int
	var pairs map[int]int
	for k := 0; k < len(s); k++ {
		switch s[k] {
		case '\\':
			k++
		case '[':
			stack = append(stack, k)
		case ']':
			if len(stack) > 0 {
				if pairs == nil {
					pairs = map[int]int{}
				}
				pairs[stack[len(stack)-1]] = k
				stack = stack[:len(stack)-1]
			}
		}
	}
	return pairs
}

// linkTail parses "(dest "title")" at s[k] and returns dest and the index
// after the closing parenthesis.
func linkTail(s string, k int) (dest, title string, end int, ok bool) {
	if k >= len(s) || s[k] != '(' {
		return
	}
	limit := min(len(s), k+4096)
	p := k + 1
	for p < limit && (s[p] == ' ' || s[p] == '\n') {
		p++
	}
	if p < limit && s[p] == '<' {
		q := strings.IndexAny(s[p+1:limit], ">\n")
		if q < 0 || s[p+1+q] != '>' {
			return
		}
		dest = s[p+1 : p+1+q]
		p += q + 2
	} else {
		start, depth := p, 0
		for p < limit {
			c := s[p]
			if c == '\\' && p+1 < limit {
				p += 2
				continue
			}
			if c == ' ' || c == '\n' || c < 0x20 {
				break
			}
			if c == '(' {
				depth++
			} else if c == ')' {
				if depth == 0 {
					break
				}
				depth--
			}
			p++
		}
		dest = unescapeMD(s[start:p])
	}
	for p < limit && (s[p] == ' ' || s[p] == '\n') {
		p++
	}
	if p < limit && (s[p] == '"' || s[p] == '\'' || s[p] == '(') {
		closer := s[p]
		if closer == '(' {
			closer = ')'
		}
		q := strings.IndexByte(s[p+1:limit], closer)
		if q < 0 {
			return
		}
		title = unescapeMD(s[p+1 : p+1+q])
		p += q + 2
		for p < limit && (s[p] == ' ' || s[p] == '\n') {
			p++
		}
	}
	if p >= limit || s[p] != ')' {
		return
	}
	return dest, title, p + 1, true
}

func unescapeMD(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for k := 0; k < len(s); k++ {
		if s[k] == '\\' && k+1 < len(s) && asciiPunct(s[k+1]) {
			k++
		}
		b.WriteByte(s[k])
	}
	return b.String()
}

func (m *mdRenderer) inline(s string) string {
	if m.inlineDepth >= maxInlineDepth {
		return esc(s)
	}
	m.inlineDepth++
	defer func() { m.inlineDepth-- }()

	var nodes []inode
	var text strings.Builder
	flush := func() {
		if text.Len() > 0 {
			nodes = append(nodes, inode{html: text.String()})
			text.Reset()
		}
	}
	emit := func(h string) {
		flush()
		nodes = append(nodes, inode{html: h})
	}
	brackets := matchBrackets(s)
	noCode := map[int]bool{}
	noDollar, noDD := false, false

	for i := 0; i < len(s); {
		c := s[i]
		switch c {
		case '\\':
			if i+1 < len(s) && s[i+1] == '\n' {
				text.WriteString("<br>\n")
				i += 2
				continue
			}
			if i+1 < len(s) && asciiPunct(s[i+1]) {
				text.WriteString(esc(s[i+1 : i+2]))
				i += 2
				continue
			}
			text.WriteByte('\\')
			i++
		case '`':
			n := 0
			for i+n < len(s) && s[i+n] == '`' {
				n++
			}
			if !noCode[n] {
				if end := findRun(s, i+n, '`', n); end >= 0 {
					code := strings.ReplaceAll(s[i+n:end], "\n", " ")
					if len(code) >= 2 && code[0] == ' ' && code[len(code)-1] == ' ' && strings.Trim(code, " ") != "" {
						code = code[1 : len(code)-1]
					}
					emit("<code>" + esc(code) + "</code>")
					i = end + n
					continue
				}
				noCode[n] = true
			}
			text.WriteString(s[i : i+n])
			i += n
		case '$':
			if strings.HasPrefix(s[i:], "$$") {
				if !noDD {
					if k := strings.Index(s[i+2:], "$$"); k >= 0 {
						emit(RenderMath(s[i+2:i+2+k], true))
						i += k + 4
						continue
					}
					noDD = true
				}
				text.WriteString("$$")
				i += 2
				continue
			}
			if !noDollar && i+1 < len(s) && s[i+1] != ' ' && s[i+1] != '\n' {
				if end := findDollar(s, i+1); end >= 0 {
					emit(RenderMath(s[i+1:end], false))
					i = end + 1
					continue
				}
				noDollar = true
			}
			text.WriteByte('$')
			i++
		case '<':
			if end := strings.IndexByte(s[i:min(len(s), i+2048)], '>'); end > 0 {
				inner := s[i+1 : i+end]
				if !strings.ContainsAny(inner, " <\n") && (strings.Contains(inner, ":") || strings.Contains(inner, "@")) && !m.inLink {
					u := inner
					if !strings.Contains(inner, ":") {
						u = "mailto:" + inner
					}
					if safe, ok := safeURL(u, false); ok && strings.Contains(safe, ":") {
						emit(link(safe, esc(inner)))
						i += end + 1
						continue
					}
				}
			}
			text.WriteString("&lt;")
			i++
		case '!', '[':
			open := i
			if c == '!' {
				if i+1 >= len(s) || s[i+1] != '[' {
					text.WriteByte('!')
					i++
					continue
				}
				open = i + 1
			}
			closeAt, ok := brackets[open]
			if ok && !(m.inLink && c == '[') {
				if dest, title, end, ok := linkTail(s, closeAt+1); ok {
					label := s[open+1 : closeAt]
					if c == '!' {
						emit(image(dest, title, label))
					} else {
						was := m.inLink
						m.inLink = true
						inner := m.inline(label)
						m.inLink = was
						h := link(dest, inner)
						if title != "" && strings.HasPrefix(h, "<a ") {
							h = `<a title="` + esc(title) + `" ` + h[3:]
						}
						emit(h)
					}
					i = end
					continue
				}
			}
			text.WriteString(esc(s[i : open+1]))
			i = open + 1
		case '*', '_', '~':
			n := 0
			for i+n < len(s) && s[i+n] == c {
				n++
			}
			if c == '~' && n != 2 {
				text.WriteString(s[i : i+n])
				i += n
				continue
			}
			before, after := ' ', ' '
			if i > 0 {
				before, _ = utf8.DecodeLastRuneInString(s[:i])
			}
			if i+n < len(s) {
				after, _ = utf8.DecodeRuneInString(s[i+n:])
			}
			left := !unicode.IsSpace(after) && (!isPunct(after) || unicode.IsSpace(before) || isPunct(before))
			right := !unicode.IsSpace(before) && (!isPunct(before) || unicode.IsSpace(after) || isPunct(after))
			canOpen, canClose := left, right
			if c == '_' {
				canOpen = left && (!right || isPunct(before))
				canClose = right && (!left || isPunct(after))
			}
			flush()
			nodes = append(nodes, inode{ch: c, n: n, orig: n, canOpen: canOpen, canClose: canClose})
			i += n
		case '\n':
			txt := text.String()
			if strings.HasSuffix(txt, "  ") {
				text.Reset()
				text.WriteString(strings.TrimRight(txt, " "))
				text.WriteString("<br>\n")
			} else {
				text.WriteByte('\n')
			}
			i++
		case '&':
			text.WriteString("&amp;")
			i++
		case '>':
			text.WriteString("&gt;")
			i++
		case '"':
			text.WriteString("&#34;")
			i++
		case '\'':
			text.WriteString("&#39;")
			i++
		case 'h':
			if !m.inLink && (strings.HasPrefix(s[i:], "https://") || strings.HasPrefix(s[i:], "http://")) && (i == 0 || strings.ContainsRune(" \n(*_~", rune(s[i-1]))) {
				end := i
				for end < len(s) && s[end] > ' ' && s[end] != '<' {
					end++
				}
				u := strings.TrimRight(s[i:end], ".,:;!?\"')*_~")
				emit(link(u, esc(u)))
				i += len(u)
				continue
			}
			text.WriteByte('h')
			i++
		default:
			j := i + 1
			for j < len(s) && !strings.ContainsRune("\\`$<![*_~\n&>\"'h", rune(s[j])) {
				j++
			}
			text.WriteString(s[i:j])
			i = j
		}
	}
	flush()
	emphasis(nodes)
	var b strings.Builder
	for _, nd := range nodes {
		if nd.ch == 0 {
			b.WriteString(nd.html)
			continue
		}
		b.WriteString(nd.close)
		b.WriteString(strings.Repeat(string(nd.ch), nd.n))
		b.WriteString(nd.open)
	}
	return b.String()
}

// findRun finds a run of exactly n copies of c at or after k.
func findRun(s string, k int, c byte, n int) int {
	for k < len(s) {
		p := strings.IndexByte(s[k:], c)
		if p < 0 {
			return -1
		}
		p += k
		q := p
		for q < len(s) && s[q] == c {
			q++
		}
		if q-p == n {
			return p
		}
		k = q
	}
	return -1
}

// findDollar finds the closing $ of inline math: not after a space or a
// backslash, and not followed by a digit (so "$5 and $6" stays text).
func findDollar(s string, k int) int {
	for k < len(s) {
		p := strings.IndexByte(s[k:], '$')
		if p < 0 {
			return -1
		}
		p += k
		if s[p-1] != ' ' && s[p-1] != '\\' && s[p-1] != '\n' && (p+1 >= len(s) || s[p+1] < '0' || s[p+1] > '9') {
			return p
		}
		k = p + 1
	}
	return -1
}

func image(dest, title, alt string) string {
	safe, ok := safeURL(dest, true)
	if !ok {
		return `<span class="unk">[image: ` + esc(alt) + `]</span>`
	}
	h := `<img src="` + esc(safe) + `" alt="` + esc(alt) + `"`
	if title != "" {
		h += ` title="` + esc(title) + `"`
	}
	return h + ">"
}

// emphasis pairs * _ ~ delimiter runs, following the CommonMark
// "process emphasis" procedure with a linked list and per-kind lower bounds.
func emphasis(nodes []inode) {
	first, last := -1, -1
	for k := range nodes {
		if nodes[k].ch == 0 {
			continue
		}
		nodes[k].prev, nodes[k].nxt = last, -1
		if last >= 0 {
			nodes[last].nxt = k
		} else {
			first = k
		}
		last = k
	}
	if first < 0 {
		return
	}
	remove := func(k int) {
		p, n := nodes[k].prev, nodes[k].nxt
		if p >= 0 {
			nodes[p].nxt = n
		}
		if n >= 0 {
			nodes[n].prev = p
		}
	}
	bottom := map[[3]int]int{}
	for c := first; c >= 0; {
		cl := &nodes[c]
		if !cl.canClose {
			c = cl.nxt
			continue
		}
		key := [3]int{int(cl.ch), boolInt(cl.canOpen), cl.orig % 3}
		low, ok := bottom[key]
		if !ok {
			low = -1
		}
		found := -1
		for o := cl.prev; o >= 0 && o > low; o = nodes[o].prev {
			op := &nodes[o]
			if op.ch != cl.ch || !op.canOpen || op.n == 0 {
				continue
			}
			if (op.canClose || cl.canOpen) && (op.orig+cl.orig)%3 == 0 && !(op.orig%3 == 0 && cl.orig%3 == 0) {
				continue
			}
			found = o
			break
		}
		if found < 0 {
			bottom[key] = cl.prev
			next := cl.nxt
			if !cl.canOpen {
				remove(c)
			}
			c = next
			continue
		}
		op := &nodes[found]
		use := 1
		if op.n >= 2 && cl.n >= 2 {
			use = 2
		}
		tag := "em"
		switch {
		case cl.ch == '~':
			tag = "del"
		case use == 2:
			tag = "strong"
		}
		op.n -= use
		cl.n -= use
		op.open = "<" + tag + ">" + op.open
		cl.close += "</" + tag + ">"
		// Delimiters between the pair can no longer match.
		for k := op.nxt; k >= 0 && k != c; k = nodes[k].nxt {
			remove(k)
		}
		if op.n == 0 {
			remove(found)
		}
		if cl.n == 0 {
			next := cl.nxt
			remove(c)
			c = next
		}
	}
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
