package main

// A LaTeX-to-HTML renderer for a useful subset of LaTeX. There is no TeX
// engine on the device: this is one forward pass over the source that knows
// the common structure (sections, lists, emphasis, tables, footnotes, math)
// and shows everything else literally in a muted style. Every character is
// consumed once; searches for closing delimiters that fail are remembered so
// they are not repeated; nesting is capped.

import (
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const maxTeXDepth = 48

type texMode int

const (
	tBlock texMode = iota // paragraphs
	tItem                 // paragraphs, stops at \item
	tGroup                // stops at }
	tCell                 // stops at &, \\ and \end
	tOpt                  // stops at ]
)

type texRenderer struct {
	s        string
	i        int
	out      *strings.Builder
	para     bool
	paraOK   bool
	depth    int
	sec      [3]int
	eqn      int
	title    string
	author   string
	date     string
	notes    []string
	envs     []string
	closers  []string
	noDollar bool // no closing $ anywhere after the current position
	noDD     bool
	noParen  bool
	noBrack  bool
	lastStop string
}

// RenderLaTeX renders a LaTeX document (or fragment) to safe HTML.
func RenderLaTeX(src string) string {
	src = stripTeXComments(src)
	body := src
	r := &texRenderer{}
	if k := strings.Index(src, `\begin{document}`); k >= 0 {
		// The preamble is only read for \title, \author and \date.
		pre := &texRenderer{s: src[:k], out: &strings.Builder{}}
		pre.run(tBlock)
		r.title, r.author, r.date = pre.title, pre.author, pre.date
		body = src[k+len(`\begin{document}`):]
		if e := strings.Index(body, `\end{document}`); e >= 0 {
			body = body[:e]
		}
	}
	var b strings.Builder
	r.s, r.out, r.paraOK = body, &b, true
	r.run(tBlock)
	r.closePara()
	if len(r.notes) > 0 {
		b.WriteString(`<section class="footnotes"><ol>`)
		for n, note := range r.notes {
			id := strconv.Itoa(n + 1)
			b.WriteString(`<li id="fn-` + id + `">` + note + ` <a href="#fnref-` + id + `" aria-label="Back">↩</a></li>`)
		}
		b.WriteString(`</ol></section>`)
	}
	return b.String()
}

// stripTeXComments removes % comments (and the line end after them, as TeX
// does) but keeps verbatim environments and \verb untouched.
func stripTeXComments(s string) string {
	if !strings.Contains(s, "%") {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c == '\\' && strings.HasPrefix(s[i:], `\begin{verbatim}`), c == '\\' && strings.HasPrefix(s[i:], `\begin{lstlisting}`):
			name := "verbatim"
			if s[i+7] == 'l' {
				name = "lstlisting"
			}
			end := strings.Index(s[i:], `\end{`+name+`}`)
			if end < 0 {
				b.WriteString(s[i:])
				return b.String()
			}
			b.WriteString(s[i : i+end])
			i += end
			b.WriteString(`\end{`)
			i += len(`\end{`)
		case c == '\\' && strings.HasPrefix(s[i:], `\verb`) && i+6 < len(s):
			j := i + 5
			if s[j] == '*' {
				j++
			}
			d := s[j]
			k := strings.IndexAny(s[j+1:], string(d)+"\n")
			if k < 0 || isASCIILetter(d) {
				b.WriteString(s[i : j+1])
				i = j + 1
				continue
			}
			b.WriteString(s[i : j+2+k])
			i = j + 2 + k
		case c == '\\' && i+1 < len(s):
			b.WriteString(s[i : i+2])
			i += 2
		case c == '%':
			nl := strings.IndexByte(s[i:], '\n')
			if nl < 0 {
				return b.String()
			}
			i += nl + 1
			for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
				i++
			}
		default:
			b.WriteByte(c)
			i++
		}
	}
	return b.String()
}

func (r *texRenderer) w(s string) { r.out.WriteString(s) }

func (r *texRenderer) openPara() {
	if r.paraOK && !r.para {
		r.w("<p>")
		r.para = true
	}
}

func (r *texRenderer) closePara() {
	if r.para {
		r.w("</p>\n")
		r.para = false
	}
}

func (r *texRenderer) text(s string) {
	if s == "" {
		return
	}
	if !r.para && r.paraOK {
		if strings.TrimSpace(s) == "" {
			return
		}
		r.openPara()
	}
	r.w(esc(s))
}

// inline writes already-safe HTML that belongs inside a paragraph.
func (r *texRenderer) inline(h string) {
	r.openPara()
	r.w(h)
}

func (r *texRenderer) unknown(s string) { r.inline(`<span class="unk">` + esc(s) + `</span>`) }

func (r *texRenderer) skipSpace() {
	for r.i < len(r.s) && (r.s[r.i] == ' ' || r.s[r.i] == '\t' || r.s[r.i] == '\n' || r.s[r.i] == '\r') {
		r.i++
	}
}

// peekAfterSpace reports the next non-space byte without consuming it.
func (r *texRenderer) peekAfterSpace() byte {
	j := r.i
	for j < len(r.s) && (r.s[j] == ' ' || r.s[j] == '\t' || r.s[j] == '\n') {
		j++
	}
	if j < len(r.s) {
		return r.s[j]
	}
	return 0
}

// rawArg reads a braced argument as raw text, honouring nested braces.
func (r *texRenderer) rawArg() string {
	if r.peekAfterSpace() != '{' {
		return ""
	}
	r.skipSpace()
	r.i++
	start, depth := r.i, 1
	for r.i < len(r.s) {
		switch r.s[r.i] {
		case '\\':
			r.i++
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				r.i++
				return r.s[start : r.i-1]
			}
		}
		r.i++
	}
	r.i = len(r.s)
	return r.s[start:]
}

// optRaw skips an optional [ … ] argument and returns it raw.
func (r *texRenderer) optRaw() string {
	if r.peekAfterSpace() != '[' {
		return ""
	}
	r.skipSpace()
	end := strings.IndexByte(r.s[r.i:], ']')
	if end < 0 {
		r.i++
		return ""
	}
	v := r.s[r.i+1 : r.i+end]
	r.i += end + 1
	return v
}

// capture renders what fn writes into a separate buffer, outside any paragraph.
func (r *texRenderer) capture(fn func()) string {
	var b strings.Builder
	out, para, ok := r.out, r.para, r.paraOK
	r.out, r.para, r.paraOK = &b, false, false
	fn()
	r.out, r.para, r.paraOK = out, para, ok
	return b.String()
}

// arg renders the next argument: a braced group, or a single character.
func (r *texRenderer) arg() {
	if r.peekAfterSpace() == '{' {
		r.skipSpace()
		r.i++
		r.group()
		return
	}
	r.skipSpace()
	if r.i < len(r.s) {
		_, n := utf8.DecodeRuneInString(r.s[r.i:])
		r.text(r.s[r.i : r.i+n])
		r.i += n
	}
}

func (r *texRenderer) argHTML() string { return r.capture(r.arg) }

// group renders up to the matching } (already past the {).
func (r *texRenderer) group() {
	if r.depth >= maxTeXDepth {
		return // too deep: the content flows into the enclosing level
	}
	r.run(tGroup)
}

func (r *texRenderer) inEnv(name string) bool {
	for _, e := range r.envs {
		if e == name {
			return true
		}
	}
	return false
}

// run renders until the stop condition of mode and returns what stopped
// it: "}", "]", "&", `\\`, "item", "end" (own \end consumed), "outer" (an
// enclosing environment's \end, left unconsumed) or "" at the end.
func (r *texRenderer) run(mode texMode) string {
	r.depth++
	defer func() { r.depth-- }()
	paraOK := r.paraOK
	switch mode {
	case tBlock, tItem:
		r.paraOK = true
	case tCell, tOpt:
		r.paraOK = false
	}
	mark := len(r.closers)
	defer func() {
		for k := len(r.closers) - 1; k >= mark; k-- {
			r.w(r.closers[k])
		}
		r.closers = r.closers[:mark]
		if mode == tBlock || mode == tItem {
			r.closePara()
		}
		r.paraOK = paraOK
	}()
	myEnv := ""
	if len(r.envs) > 0 && mode != tGroup && mode != tOpt {
		myEnv = r.envs[len(r.envs)-1]
	}
	for r.i < len(r.s) {
		c := r.s[r.i]
		switch c {
		case '\n':
			r.i++
			j := r.i
			for j < len(r.s) && (r.s[j] == ' ' || r.s[j] == '\t' || r.s[j] == '\r') {
				j++
			}
			if j < len(r.s) && r.s[j] == '\n' && (mode == tBlock || mode == tItem) {
				r.closePara()
				r.i = j
				r.skipSpace()
				continue
			}
			if r.para || !r.paraOK {
				r.w(" ")
			}
		case '{':
			r.i++
			r.group()
		case '}':
			r.i++
			if mode == tGroup {
				return "}"
			}
		case ']':
			r.i++
			if mode == tOpt {
				return "]"
			}
			r.text("]")
		case '&':
			r.i++
			if mode == tCell {
				return "&"
			}
			r.text("&")
		case '~':
			r.i++
			r.text(" ")
		case '$':
			r.dollar()
		case '-':
			n := 1
			for r.i+n < len(r.s) && r.s[r.i+n] == '-' && n < 3 {
				n++
			}
			r.i += n
			r.text([]string{"", "-", "–", "—"}[n])
		case '`':
			if strings.HasPrefix(r.s[r.i:], "``") {
				r.i += 2
				r.text("“")
			} else {
				r.i++
				r.text("‘")
			}
		case '\'':
			if strings.HasPrefix(r.s[r.i:], "''") {
				r.i += 2
				r.text("”")
			} else {
				r.i++
				r.text("’")
			}
		case '\\':
			if stop := r.command(mode, myEnv); stop != "" {
				return stop
			}
		default:
			j := r.i + 1
			for j < len(r.s) && !strings.ContainsRune("\n{}]&~$-`'\\", rune(r.s[j])) {
				j++
			}
			r.text(r.s[r.i:j])
			r.i = j
		}
	}
	return ""
}

func (r *texRenderer) dollar() {
	if strings.HasPrefix(r.s[r.i:], "$$") {
		if !r.noDD {
			if k := strings.Index(r.s[r.i+2:], "$$"); k >= 0 {
				r.inline(RenderMath(r.s[r.i+2:r.i+2+k], true))
				r.i += k + 4
				return
			}
			r.noDD = true
		}
		r.i += 2
		r.text("$$")
		return
	}
	if !r.noDollar {
		for j := r.i + 1; j < len(r.s); {
			k := strings.IndexByte(r.s[j:], '$')
			if k < 0 {
				break
			}
			if r.s[j+k-1] == '\\' {
				j += k + 1
				continue
			}
			r.inline(RenderMath(r.s[r.i+1:j+k], false))
			r.i = j + k + 1
			return
		}
		r.noDollar = true
	}
	r.i++
	r.text("$")
}

// mathDelim renders \( … \) or \[ … \].
func (r *texRenderer) mathDelim(closer string, display bool, failed *bool) {
	if !*failed {
		if k := strings.Index(r.s[r.i:], closer); k >= 0 {
			r.inline(RenderMath(r.s[r.i:r.i+k], display))
			r.i += k + 2
			return
		}
		*failed = true
	}
	r.text(closer[:1] + map[bool]string{true: "[", false: "("}[display])
}

var texSymbols = map[string]string{
	"LaTeX": "LaTeX", "TeX": "TeX", "LaTeXe": "LaTeX2ε", "ldots": "…", "dots": "…", "textellipsis": "…",
	"textbackslash": "\\", "textasciitilde": "~", "textasciicircum": "^", "textbar": "|", "textless": "<",
	"textgreater": ">", "S": "§", "P": "¶", "copyright": "©", "textcopyright": "©", "textregistered": "®",
	"texttrademark": "™", "dag": "†", "ddag": "‡", "ss": "ß", "ae": "æ", "AE": "Æ", "o": "ø", "O": "Ø",
	"aa": "å", "AA": "Å", "l": "ł", "L": "Ł", "i": "ı", "oe": "œ", "OE": "Œ", "textendash": "–",
	"textemdash": "—", "textbullet": "•", "pounds": "£", "euro": "€", "textdegree": "°", "quad": " ",
	"qquad": "  ", "enspace": " ", "slash": "/", "textquotedblleft": "“", "textquotedblright": "”",
	"%": "%", "&": "&", "$": "$", "#": "#", "_": "_", "{": "{", "}": "}", " ": " ", ",": " ", "@": "",
	"/": "", "-": "", "textunderscore": "_", "checkmark": "✓",
}

// Commands that take no visible part; the number is how many braced
// arguments they swallow (optional [..] arguments are always skipped).
var texIgnore = map[string]int{
	"noindent": 0, "indent": 0, "centering": 0, "raggedright": 0, "raggedleft": 0, "hfill": 0, "vfill": 0,
	"smallskip": 0, "medskip": 0, "bigskip": 0, "tableofcontents": 0, "listoffigures": 0, "listoftables": 0,
	"hline": 0, "toprule": 0, "midrule": 0, "bottomrule": 0, "normalfont": 0, "rm": 0, "rmfamily": 0,
	"small": 0, "footnotesize": 0, "scriptsize": 0, "tiny": 0, "large": 0, "Large": 0, "LARGE": 0,
	"huge": 0, "Huge": 0, "normalsize": 0, "protect": 0, "relax": 0, "maketitlepage": 0, "frontmatter": 0,
	"mainmatter": 0, "backmatter": 0, "appendix": 0, "sloppy": 0, "fussy": 0, "nopagebreak": 0,
	"label": 1, "hspace": 1, "hspace*": 1, "vspace": 1, "vspace*": 1, "cline": 1, "usepackage": 1,
	"documentclass": 1, "pagestyle": 1, "thispagestyle": 1, "setlength": 2, "newcommand": 2,
	"renewcommand": 2, "setcounter": 2, "addtolength": 2, "bibliographystyle": 1, "bibliography": 1,
	"geometry": 1, "hypersetup": 1, "graphicspath": 1, "addcontentsline": 3, "linespread": 1,
}

var texWrap = map[string][2]string{
	"textbf": {"<strong>", "</strong>"}, "textit": {"<em>", "</em>"}, "emph": {"<em>", "</em>"},
	"textsl": {"<em>", "</em>"}, "texttt": {"<code>", "</code>"}, "underline": {"<u>", "</u>"},
	"textsc": {`<span class="sc">`, "</span>"}, "textrm": {"", ""}, "textsf": {"", ""}, "textup": {"", ""},
	"textnormal": {"", ""}, "mbox": {"", ""}, "text": {"", ""}, "textmd": {"", ""}, "fbox": {"", ""},
	"textsuperscript": {"<sup>", "</sup>"}, "textsubscript": {"<sub>", "</sub>"}, "sout": {"<s>", "</s>"},
	"uline": {"<u>", "</u>"}, "makebox": {"", ""}, "framebox": {"", ""}, "textcolor": {"", ""},
	"colorbox": {"", ""}, "and": {"", ""},
}

var texDecl = map[string][2]string{
	"bf": {"<strong>", "</strong>"}, "bfseries": {"<strong>", "</strong>"}, "it": {"<em>", "</em>"},
	"itshape": {"<em>", "</em>"}, "em": {"<em>", "</em>"}, "sl": {"<em>", "</em>"},
	"slshape": {"<em>", "</em>"}, "tt": {"<code>", "</code>"}, "ttfamily": {"<code>", "</code>"},
	"sc": {`<span class="sc">`, "</span>"}, "scshape": {`<span class="sc">`, "</span>"},
}

var texAccents = map[string]string{
	"'": "́", "`": "̀", "^": "̂", "\"": "̈", "~": "̃", "=": "̄", ".": "̇",
	"u": "̆", "v": "̌", "H": "̋", "c": "̧", "r": "̊", "k": "̨", "d": "̣", "b": "̱",
}

var sectionLevel = map[string]int{"part": 0, "chapter": 0, "section": 0, "subsection": 1, "subsubsection": 2, "paragraph": 3, "subparagraph": 3}

// command handles a backslash sequence; a non-empty result stops run.
func (r *texRenderer) command(mode texMode, myEnv string) string {
	start := r.i
	j := r.i + 1
	for j < len(r.s) && isASCIILetter(r.s[j]) {
		j++
	}
	if j == r.i+1 && j < len(r.s) {
		_, n := utf8.DecodeRuneInString(r.s[j:])
		j += n
	}
	name := r.s[r.i+1 : j]
	r.i = j
	if name == "" {
		r.text("\\")
		return ""
	}
	star := false
	if r.i < len(r.s) && r.s[r.i] == '*' && (sectionLevel[name] > 0 || name == "section" || name == "part" || name == "chapter" || name == "hspace" || name == "vspace" || name == "\\") {
		star = true
		r.i++
	}
	// Control words eat the spaces after them.
	if isASCIILetter(name[0]) {
		for r.i < len(r.s) && (r.s[r.i] == ' ' || r.s[r.i] == '\t') {
			r.i++
		}
	}
	if a, ok := texAccents[name]; ok && (len(name) == 1 && !isASCIILetter(name[0]) || r.peekAfterSpace() == '{') {
		base := ""
		if r.peekAfterSpace() == '{' {
			base = r.rawArg()
			if base == `\i` {
				base = "ı"
			}
		} else if r.i < len(r.s) {
			_, n := utf8.DecodeRuneInString(r.s[r.i:])
			base = r.s[r.i : r.i+n]
			r.i += n
		}
		r.text(base + a)
		return ""
	}
	if s, ok := texSymbols[name]; ok {
		r.text(s)
		return ""
	}
	if n, ok := texIgnore[name]; ok {
		for k := 0; k < n; k++ {
			r.optRaw()
			r.rawArg()
		}
		r.optRaw()
		return ""
	}
	if t, ok := texWrap[name]; ok {
		if name == "textcolor" || name == "colorbox" {
			r.rawArg()
		}
		if name == "makebox" || name == "framebox" {
			r.optRaw()
			r.optRaw()
		}
		if name == "and" {
			r.text("and ")
			return ""
		}
		r.inline(t[0])
		r.arg()
		r.w(t[1])
		return ""
	}
	if t, ok := texDecl[name]; ok {
		if mode == tGroup {
			r.inline(t[0])
			r.closers = append(r.closers, t[1])
		}
		return ""
	}
	if lvl, ok := sectionLevel[name]; ok {
		r.optRaw()
		r.closePara()
		title := r.argHTML()
		r.heading(lvl, title, star || name == "part" || lvl == 3)
		return ""
	}
	switch name {
	case "\\":
		if mode == tCell {
			r.optRaw()
			return `\\`
		}
		r.optRaw()
		r.inline("<br>")
	case "newline", "linebreak":
		r.inline("<br>")
	case "par", "newpage", "clearpage", "pagebreak", "cleardoublepage":
		r.closePara()
	case "(":
		r.mathDelim(`\)`, false, &r.noParen)
	case "[":
		r.mathDelim(`\]`, true, &r.noBrack)
	case "title":
		r.optRaw()
		r.title = r.argHTML()
	case "author":
		r.optRaw()
		r.author = r.argHTML()
	case "date":
		r.date = r.argHTML()
	case "thanks":
		r.footnote()
	case "maketitle":
		r.closePara()
		if r.title == "" && r.author == "" && r.date == "" {
			return ""
		}
		r.w(`<header class="title">`)
		if r.title != "" {
			r.w("<h1>" + r.title + "</h1>")
		}
		if r.author != "" {
			r.w(`<p class="author">` + r.author + "</p>")
		}
		if r.date != "" {
			r.w(`<p class="date">` + r.date + "</p>")
		}
		r.w("</header>\n")
	case "today":
		r.text(time.Now().Format("January 2, 2006"))
	case "footnote":
		r.optRaw()
		r.footnote()
	case "href":
		u := texURL(r.rawArg())
		label := r.argHTML()
		r.inline(link(u, label))
	case "url", "nolinkurl":
		raw := texURL(r.rawArg())
		r.inline(link(raw, "<code>"+esc(raw)+"</code>"))
	case "verb":
		r.verb()
	case "caption":
		r.optRaw()
		r.closePara()
		r.w(`<p class="caption">` + r.argHTML() + "</p>\n")
	case "includegraphics":
		r.optRaw()
		r.unknown("[image: " + r.rawArg() + "]")
	case "ref", "eqref", "pageref", "cite", "autoref", "cref", "Cref":
		r.optRaw()
		r.unknown("[" + r.rawArg() + "]")
	case "item":
		if mode == tItem {
			return "item"
		}
		r.optRaw()
		r.text("• ")
	case "begin":
		envName := strings.TrimSpace(r.rawArg())
		r.env(envName)
	case "end":
		envName := strings.TrimSpace(r.rawArg())
		if mode != tGroup && mode != tOpt && envName == myEnv {
			return "end"
		}
		if r.inEnv(envName) {
			r.i = start // let the enclosing environment close itself
			return "outer"
		}
		r.unknown(`\end{` + envName + `}`)
	default:
		r.unknown("\\" + name)
	}
	return ""
}

// texURL undoes the escapes LaTeX allows inside \href and \url.
func texURL(s string) string {
	return strings.NewReplacer(`\#`, "#", `\%`, "%", `\_`, "_", `\&`, "&", `\~`, "~").Replace(strings.TrimSpace(s))
}

func (r *texRenderer) heading(lvl int, title string, unnumbered bool) {
	num := ""
	if !unnumbered && lvl < 3 {
		r.sec[lvl]++
		for k := lvl + 1; k < 3; k++ {
			r.sec[k] = 0
		}
		parts := make([]string, lvl+1)
		for k := 0; k <= lvl; k++ {
			parts[k] = strconv.Itoa(r.sec[k])
		}
		num = strings.Join(parts, ".")
	}
	tag := "h" + strconv.Itoa(lvl+2)
	r.w("<" + tag)
	if num != "" {
		r.w(` id="sec-` + strings.ReplaceAll(num, ".", "-") + `"><span class="secno">` + num + "</span> ")
	} else {
		r.w(">")
	}
	r.w(title + "</" + tag + ">\n")
}

func (r *texRenderer) footnote() {
	if r.peekAfterSpace() != '{' {
		return
	}
	note := r.argHTML()
	r.notes = append(r.notes, note)
	id := strconv.Itoa(len(r.notes))
	r.inline(`<sup class="fn"><a href="#fn-` + id + `" id="fnref-` + id + `">` + id + `</a></sup>`)
}

func (r *texRenderer) verb() {
	if r.i < len(r.s) && r.s[r.i] == '*' {
		r.i++
	}
	if r.i >= len(r.s) {
		return
	}
	d := r.s[r.i]
	k := strings.IndexAny(r.s[r.i+1:], string(d)+"\n")
	if k < 0 || isASCIILetter(d) || r.s[r.i+1+k] == '\n' {
		r.unknown(`\verb`)
		return
	}
	r.inline("<code>" + esc(r.s[r.i+1:r.i+1+k]) + "</code>")
	r.i += k + 2
}

var mathEnvs = map[string]bool{
	"equation": true, "equation*": true, "align": true, "align*": true, "gather": true, "gather*": true,
	"multline": true, "multline*": true, "eqnarray": true, "eqnarray*": true, "displaymath": true,
	"math": true, "flalign": true, "flalign*": true, "alignat": true, "alignat*": true,
}

func (r *texRenderer) env(name string) {
	if r.depth >= maxTeXDepth {
		r.unknown(`\begin{` + name + `}`)
		return
	}
	if mathEnvs[name] {
		r.mathEnv(name)
		return
	}
	switch name {
	case "verbatim", "lstlisting", "Verbatim", "minted", "comment":
		if name == "minted" {
			r.rawArg()
		}
		if name != "verbatim" {
			r.optRaw()
		}
		end := `\end{` + name + `}`
		k := strings.Index(r.s[r.i:], end)
		body := r.s[r.i:]
		if k >= 0 {
			body = r.s[r.i : r.i+k]
			r.i += k + len(end)
		} else {
			r.i = len(r.s)
		}
		if name == "comment" {
			return
		}
		r.closePara()
		r.w("<pre><code>" + esc(strings.TrimPrefix(strings.TrimRight(body, " \t\n"), "\n")) + "</code></pre>\n")
		return
	}
	r.envs = append(r.envs, name)
	defer func() { r.envs = r.envs[:len(r.envs)-1] }()
	switch name {
	case "itemize", "enumerate", "description":
		r.list(name)
	case "tabular", "tabular*", "tabularx", "array", "longtable":
		r.tabular(name)
	case "quote", "quotation", "verse":
		r.block("<blockquote>", "</blockquote>")
	case "center", "flushleft", "flushright":
		r.block(`<div class="`+name+`">`, "</div>")
	case "abstract":
		r.block(`<div class="abstract"><p class="abshead">Abstract</p>`, "</div>")
	case "figure", "figure*", "table", "table*":
		r.optRaw()
		r.block("<figure>", "</figure>")
	case "minipage":
		r.optRaw()
		r.rawArg()
		r.block("<div>", "</div>")
	case "document", "small", "footnotesize", "large", "landscape", "multicols":
		if name == "multicols" {
			r.rawArg()
		}
		r.block("", "")
	case "theorem", "lemma", "proof", "definition", "corollary", "proposition", "remark", "example":
		label := strings.ToUpper(name[:1]) + name[1:]
		if o := r.optRaw(); o != "" {
			label += " (" + o + ")"
		}
		r.block(`<div class="thm"><p class="thmhead">`+esc(label)+".</p>", "</div>")
	default:
		r.closePara()
		r.w(`<div class="env">`)
		r.unknown(`\begin{` + name + `}`)
		r.closePara()
		r.run(tBlock)
		r.w("</div>\n")
	}
}

func (r *texRenderer) block(open, close string) {
	r.closePara()
	r.w(open)
	r.run(tBlock)
	r.w(close + "\n")
}

func (r *texRenderer) list(name string) {
	r.closePara()
	tag := map[string]string{"itemize": "ul", "enumerate": "ol", "description": "dl"}[name]
	r.w("<" + tag + ">")
	open := ""
	stop := r.run(tItem) // anything before the first \item
	for stop == "item" {
		r.w(open)
		label := ""
		if r.peekAfterSpace() == '[' {
			r.skipSpace()
			r.i++
			label = r.capture(func() { r.run(tOpt) })
		}
		switch {
		case tag == "dl":
			r.w("<dt>" + label + "</dt><dd>")
			open = "</dd>"
		case label != "":
			r.w(`<li class="lbl"><span class="itemlabel">` + label + "</span> ")
			open = "</li>"
		default:
			r.w("<li>")
			open = "</li>"
		}
		stop = r.run(tItem)
	}
	r.w(open + "</" + tag + ">\n")
}

func (r *texRenderer) tabular(name string) {
	r.closePara()
	if name == "tabular*" || name == "tabularx" {
		r.rawArg()
	}
	r.optRaw()
	var aligns []string
	for _, c := range r.rawArg() {
		switch c {
		case 'l', 'p', 'X', 'm', 'b':
			aligns = append(aligns, "")
		case 'c':
			aligns = append(aligns, "center")
		case 'r':
			aligns = append(aligns, "right")
		}
	}
	var rows, cells []string
	for {
		cell := strings.TrimSpace(r.capture(func() { r.lastStop = r.run(tCell) }))
		stop := r.lastStop
		cells = append(cells, cell)
		if stop == "&" {
			continue
		}
		if len(cells) > 1 || cells[0] != "" {
			var b strings.Builder
			b.WriteString("<tr>")
			for k, c := range cells {
				if k < len(aligns) && aligns[k] != "" {
					b.WriteString(`<td style="text-align:` + aligns[k] + `">` + c + "</td>")
				} else {
					b.WriteString("<td>" + c + "</td>")
				}
			}
			b.WriteString("</tr>")
			rows = append(rows, b.String())
		}
		cells = cells[:0]
		if stop != `\\` {
			break
		}
	}
	r.w(`<div class="tablewrap"><table class="tex">` + strings.Join(rows, "") + "</table></div>\n")
}

func (r *texRenderer) mathEnv(name string) {
	end := `\end{` + name + `}`
	k := strings.Index(r.s[r.i:], end)
	body := r.s[r.i:]
	if k >= 0 {
		body = r.s[r.i : r.i+k]
		r.i += k + len(end)
	} else {
		r.i = len(r.s)
	}
	if name == "math" {
		r.inline(RenderMath(body, false))
		return
	}
	r.closePara()
	numbered := !strings.HasSuffix(name, "*") && name != "displaymath" && !strings.Contains(body, `\nonumber`) && !strings.Contains(body, `\notag`)
	r.w(`<div class="eq">` + RenderMath(body, true))
	if numbered {
		r.eqn++
		r.w(`<span class="eqno">(` + strconv.Itoa(r.eqn) + ")</span>")
	}
	r.w("</div>\n")
}

// link renders an anchor for an allowed URL, or just the label otherwise.
func link(u, label string) string {
	safe, ok := safeURL(u, false)
	if !ok {
		return label
	}
	ext := ""
	if strings.HasPrefix(safe, "http:") || strings.HasPrefix(safe, "https:") || strings.HasPrefix(safe, "//") {
		ext = ` target="_blank" rel="noopener noreferrer"`
	}
	return `<a href="` + esc(safe) + `"` + ext + ">" + label + "</a>"
}

// safeURL allows http, https, mailto, fragment and relative links, and for
// images only relative paths and data:image (no remote fetches).
func safeURL(u string, image bool) (string, bool) {
	u = strings.TrimSpace(u)
	var b strings.Builder
	for _, c := range u {
		if c < 0x20 || c == 0x7f {
			continue // browsers drop these anyway; do it before checking
		}
		b.WriteRune(c)
	}
	u = b.String()
	if u == "" {
		return "", false
	}
	// Anything before a colon that comes ahead of / ? # is a scheme (or
	// something a browser might read as one): it must be an allowed one.
	scheme := ""
	if k := strings.IndexAny(u, ":/?#"); k >= 0 && u[k] == ':' {
		scheme = strings.ToLower(u[:k])
		if scheme == "" {
			return "", false
		}
	}
	if image {
		if scheme == "" && !strings.HasPrefix(u, "//") && !strings.HasPrefix(u, `\\`) && !strings.HasPrefix(u, `/\`) {
			return u, true
		}
		if scheme == "data" {
			l := strings.ToLower(u)
			for _, t := range []string{"png", "jpeg", "jpg", "gif", "webp", "avif", "svg+xml", "bmp"} {
				if strings.HasPrefix(l, "data:image/"+t+";") || strings.HasPrefix(l, "data:image/"+t+",") {
					return u, true
				}
			}
		}
		return "", false
	}
	switch scheme {
	case "", "http", "https", "mailto":
		return u, true
	}
	return "", false
}
