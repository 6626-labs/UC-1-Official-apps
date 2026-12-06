package main

// A small TeX math to MathML Core translator, shared by the Markdown and
// LaTeX renderers. Browsers draw MathML natively, so nothing is downloaded.
// It is a single recursive-descent pass over a token slice: every token is
// consumed once, nesting is capped (deeper input is shown as text), and
// anything it does not know is shown literally in a muted style.

import (
	"html"
	"strings"
	"unicode"
	"unicode/utf8"
)

const maxMathDepth = 32

type mtok struct {
	kind byte // c command, l letter, d number, o other, { } ^ _ & n (\\)
	s    string
	pos  int // byte offsets in the source
	end  int
}

func mathTokens(src string) []mtok {
	var t []mtok
	for i := 0; i < len(src); {
		if n := len(t); n > 0 && t[n-1].end == 0 {
			t[n-1].end = i
		}
		start := i
		c := src[i]
		switch {
		case c == '\\':
			j := i + 1
			for j < len(src) && isASCIILetter(src[j]) {
				j++
			}
			if j == i+1 && j < len(src) {
				_, n := utf8.DecodeRuneInString(src[j:])
				j += n
			}
			name := src[i+1 : j]
			if name == "\\" {
				t = append(t, mtok{kind: 'n', pos: start})
			} else {
				t = append(t, mtok{kind: 'c', s: name, pos: start})
			}
			i = j
		case c == ' ' || c == '\t' || c == '\n' || c == '\r':
			i++
		case c == '{' || c == '}' || c == '^' || c == '_' || c == '&':
			t = append(t, mtok{kind: c, s: string(c), pos: start})
			i++
		case c >= '0' && c <= '9' || c == '.' && i+1 < len(src) && src[i+1] >= '0' && src[i+1] <= '9':
			j := i + 1
			for j < len(src) && (src[j] >= '0' && src[j] <= '9' || src[j] == '.' && j+1 < len(src) && src[j+1] >= '0' && src[j+1] <= '9') {
				j++
			}
			t = append(t, mtok{kind: 'd', s: src[i:j], pos: start})
			i = j
		default:
			r, n := utf8.DecodeRuneInString(src[i:])
			if unicode.IsLetter(r) {
				t = append(t, mtok{kind: 'l', s: src[i : i+n], pos: start})
			} else {
				t = append(t, mtok{kind: 'o', s: src[i : i+n], pos: start})
			}
			i += n
		}
	}
	if n := len(t); n > 0 && t[n-1].end == 0 {
		t[n-1].end = len(src)
	}
	return t
}

func isASCIILetter(c byte) bool { return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' }

// Stop conditions for expr.
const (
	stBrace   = 1 << iota // }
	stCell                // & and \\
	stRight               // \right or \middle
	stBracket             // ]
	stEnd                 // \end
)

type mathParser struct {
	src   string
	t     []mtok
	i     int
	depth int
	style string // \mathbf etc. applied to letters and digits
}

// RenderMath turns TeX math into a MathML element. Rows separated by \\ and
// columns by & become a table (align-style: right, left, right, …).
func RenderMath(src string, display bool) string {
	p := &mathParser{src: src, t: mathTokens(src)}
	rows := p.table(0)
	var b strings.Builder
	if display {
		b.WriteString(`<math display="block">`)
	} else {
		b.WriteString(`<math>`)
	}
	if len(rows) == 1 && len(rows[0]) == 1 {
		b.WriteString(rows[0][0])
	} else {
		b.WriteString(mtable(rows, "align"))
	}
	b.WriteString(`</math>`)
	return b.String()
}

func (p *mathParser) peek() (mtok, bool) {
	if p.i < len(p.t) {
		return p.t[p.i], true
	}
	return mtok{}, false
}

func (p *mathParser) stops(t mtok, mask int) bool {
	switch {
	case t.kind == '}':
		return mask&stBrace != 0
	case t.kind == '&' || t.kind == 'n':
		return mask&stCell != 0
	case t.kind == 'o' && t.s == "]":
		return mask&stBracket != 0
	case t.kind == 'c' && (t.s == "right" || t.s == "middle"):
		return mask&stRight != 0
	case t.kind == 'c' && t.s == "end":
		return mask&stEnd != 0
	}
	return false
}

// expr parses atoms until a stop token (left unconsumed) or the end.
func (p *mathParser) expr(mask int) string {
	var b strings.Builder
	n := 0
	for {
		t, ok := p.peek()
		if !ok || p.stops(t, mask) {
			break
		}
		switch {
		case t.kind == '}' || t.kind == '&' || t.kind == 'n':
			p.i++ // stray: dropped
			continue
		case t.kind == 'c' && (t.s == "right" || t.s == "middle"):
			p.i++
			if d := p.delim(); d != "" && t.s == "middle" {
				b.WriteString(d)
				n++
			}
			continue
		case t.kind == 'c' && t.s == "end":
			p.i++
			p.rawArg()
			continue
		}
		if s := p.atom(); s != "" {
			b.WriteString(s)
			n++
		}
	}
	if n == 1 {
		return b.String()
	}
	return "<mrow>" + b.String() + "</mrow>"
}

// table parses cells separated by & and rows by \\ until a stop in mask.
func (p *mathParser) table(mask int) [][]string {
	rows := [][]string{{}}
	for {
		cell := p.expr(mask | stCell)
		rows[len(rows)-1] = append(rows[len(rows)-1], cell)
		t, ok := p.peek()
		if !ok || t.kind != '&' && t.kind != 'n' {
			break
		}
		p.i++
		if t.kind == 'n' {
			rows = append(rows, []string{})
		}
	}
	// A trailing \\ leaves an empty last row.
	if last := rows[len(rows)-1]; len(rows) > 1 && len(last) == 1 && last[0] == "<mrow></mrow>" {
		rows = rows[:len(rows)-1]
	}
	return rows
}

func mtable(rows [][]string, kind string) string {
	var b strings.Builder
	b.WriteString(`<mtable class="` + kind + `">`)
	for _, r := range rows {
		b.WriteString("<mtr>")
		for _, c := range r {
			b.WriteString("<mtd>" + c + "</mtd>")
		}
		b.WriteString("</mtr>")
	}
	b.WriteString("</mtable>")
	return b.String()
}

// atom parses one primary with its sub- and superscripts.
func (p *mathParser) atom() string {
	base, limits := "<mrow></mrow>", false
	if t, _ := p.peek(); t.kind != '^' && t.kind != '_' {
		base, limits = p.primary()
		if base == "" {
			return ""
		}
	}
	var sub, sup []string
	for {
		t, ok := p.peek()
		if !ok {
			break
		}
		if t.kind == 'o' && t.s == "'" {
			p.i++
			sup = append(sup, "<mo>′</mo>")
			continue
		}
		if t.kind != '^' && t.kind != '_' {
			break
		}
		p.i++
		arg := p.scriptArg()
		if t.kind == '^' {
			sup = append(sup, arg)
		} else {
			sub = append(sub, arg)
		}
	}
	return script(base, limits, mrowOf(sub), mrowOf(sup))
}

func mrowOf(parts []string) string {
	switch len(parts) {
	case 0:
		return ""
	case 1:
		return parts[0]
	}
	return "<mrow>" + strings.Join(parts, "") + "</mrow>"
}

func script(base string, limits bool, sub, sup string) string {
	under, over, both := "msub", "msup", "msubsup"
	if limits {
		under, over, both = "munder", "mover", "munderover"
	}
	switch {
	case sub != "" && sup != "":
		return "<" + both + ">" + base + sub + sup + "</" + both + ">"
	case sub != "":
		return "<" + under + ">" + base + sub + "</" + under + ">"
	case sup != "":
		return "<" + over + ">" + base + sup + "</" + over + ">"
	}
	return base
}

func (p *mathParser) scriptArg() string {
	t, ok := p.peek()
	if !ok || t.kind == '}' || t.kind == '&' || t.kind == 'n' {
		return "<mrow></mrow>"
	}
	s, _ := p.primary()
	if s == "" {
		return "<mrow></mrow>"
	}
	return s
}

// group parses a braced argument, or a single primary when there is no brace.
func (p *mathParser) group() string {
	t, ok := p.peek()
	if !ok {
		return "<mrow></mrow>"
	}
	if t.kind != '{' {
		s, _ := p.primary()
		if s == "" {
			return "<mrow></mrow>"
		}
		return s
	}
	s, _ := p.primary()
	return s
}

// rawArg reads a braced argument as plain text (for \text, \begin, …).
func (p *mathParser) rawArg() string {
	t, ok := p.peek()
	if !ok {
		return ""
	}
	if t.kind != '{' {
		p.i++
		return tokText(t)
	}
	open := t
	p.i++
	depth := 1
	for p.i < len(p.t) {
		t := p.t[p.i]
		p.i++
		if t.kind == '{' {
			depth++
		} else if t.kind == '}' {
			depth--
			if depth == 0 {
				return p.src[open.end:t.pos]
			}
		}
	}
	return p.src[open.end:]
}

func tokText(t mtok) string {
	switch t.kind {
	case 'c':
		if len(t.s) == 1 && !isASCIILetter(t.s[0]) {
			return t.s // \{ → {, \  → space
		}
		return "\\" + t.s + " "
	case 'n':
		return " "
	}
	return t.s
}

// optArg reads an optional [ … ] argument as math, or "" when absent.
func (p *mathParser) optArg() string {
	if t, ok := p.peek(); !ok || t.kind != 'o' || t.s != "[" {
		return ""
	}
	p.i++
	p.depth++
	s := p.expr(stBracket)
	p.depth--
	if t, ok := p.peek(); ok && t.kind == 'o' && t.s == "]" {
		p.i++
	}
	return s
}

func esc(s string) string { return html.EscapeString(s) }

func mo(s string) string { return "<mo>" + esc(s) + "</mo>" }

func unknownMath(name string) string {
	return `<mtext class="unk">` + esc(name) + `</mtext>`
}

// primary parses one item and reports whether scripts go under/over it.
func (p *mathParser) primary() (string, bool) {
	t := p.t[p.i]
	p.i++
	if p.depth >= maxMathDepth {
		// Too deep: show the rest literally instead of recursing.
		return "<mtext>" + esc(tokText(t)) + "</mtext>", false
	}
	switch t.kind {
	case '{':
		p.depth++
		s := p.expr(stBrace)
		p.depth--
		if t, ok := p.peek(); ok && t.kind == '}' {
			p.i++
		}
		if !strings.HasPrefix(s, "<mrow>") {
			s = "<mrow>" + s + "</mrow>"
		}
		return s, false
	case 'l':
		return p.letter(t.s), false
	case 'd':
		return p.number(t.s), false
	case 'o':
		switch t.s {
		case "-":
			return "<mo>−</mo>", false
		case "*":
			return "<mo>∗</mo>", false
		case "'":
			return "<mo>′</mo>", false
		case "~":
			return `<mspace width="0.333em"></mspace>`, false
		}
		return mo(t.s), false
	case 'c':
		return p.command(t.s)
	case '^', '_', '}', '&', 'n':
		return "", false
	}
	return "", false
}

// Unicode mathematical alphanumeric blocks: base for A, a, 0 and the
// letters that live elsewhere (holes in the block).
type alphabet struct {
	upper, lower, digit rune
	holes               map[rune]rune
}

var alphabets = map[string]alphabet{
	"bf":   {0x1D400, 0x1D41A, 0x1D7CE, nil},
	"it":   {0x1D434, 0x1D44E, 0, map[rune]rune{'h': 'ℎ'}},
	"bb":   {0x1D538, 0x1D552, 0x1D7D8, map[rune]rune{'C': 'ℂ', 'H': 'ℍ', 'N': 'ℕ', 'P': 'ℙ', 'Q': 'ℚ', 'R': 'ℝ', 'Z': 'ℤ'}},
	"cal":  {0x1D49C, 0x1D4B6, 0, map[rune]rune{'B': 'ℬ', 'E': 'ℰ', 'F': 'ℱ', 'H': 'ℋ', 'I': 'ℐ', 'L': 'ℒ', 'M': 'ℳ', 'R': 'ℛ', 'e': 'ℯ', 'g': 'ℊ', 'o': 'ℴ'}},
	"frak": {0x1D504, 0x1D51E, 0, map[rune]rune{'C': 'ℭ', 'H': 'ℌ', 'I': 'ℑ', 'R': 'ℜ', 'Z': 'ℨ'}},
	"sf":   {0x1D5A0, 0x1D5BA, 0x1D7E2, nil},
	"tt":   {0x1D670, 0x1D68A, 0x1D7F6, nil},
}

func styled(style string, r rune) rune {
	a, ok := alphabets[style]
	if !ok {
		return r
	}
	if h, ok := a.holes[r]; ok {
		return h
	}
	switch {
	case r >= 'A' && r <= 'Z':
		return a.upper + r - 'A'
	case r >= 'a' && r <= 'z':
		return a.lower + r - 'a'
	case r >= '0' && r <= '9' && a.digit != 0:
		return a.digit + r - '0'
	}
	return r
}

func (p *mathParser) letter(s string) string {
	switch p.style {
	case "", "it":
		return "<mi>" + esc(s) + "</mi>"
	case "rm":
		return `<mi mathvariant="normal">` + esc(s) + "</mi>"
	}
	r, _ := utf8.DecodeRuneInString(s)
	return `<mi mathvariant="normal">` + esc(string(styled(p.style, r))) + "</mi>"
}

func (p *mathParser) number(s string) string {
	if p.style == "" || p.style == "rm" || p.style == "it" {
		return "<mn>" + esc(s) + "</mn>"
	}
	var b strings.Builder
	for _, r := range s {
		b.WriteRune(styled(p.style, r))
	}
	return "<mn>" + esc(b.String()) + "</mn>"
}

var greek = map[string]string{
	"alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ϵ", "varepsilon": "ε", "zeta": "ζ", "eta": "η",
	"theta": "θ", "vartheta": "ϑ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ",
	"omicron": "ο", "pi": "π", "varpi": "ϖ", "rho": "ρ", "varrho": "ϱ", "sigma": "σ", "varsigma": "ς", "tau": "τ",
	"upsilon": "υ", "phi": "ϕ", "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
	"hbar": "ℏ", "ell": "ℓ", "Re": "ℜ", "Im": "ℑ", "aleph": "ℵ", "wp": "℘", "imath": "ı", "jmath": "ȷ",
}

var greekUpper = map[string]string{
	"Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π", "Sigma": "Σ",
	"Upsilon": "Υ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
}

var mathSymbols = map[string]string{
	"leq": "≤", "le": "≤", "geq": "≥", "ge": "≥", "neq": "≠", "ne": "≠", "approx": "≈", "equiv": "≡",
	"sim": "∼", "simeq": "≃", "cong": "≅", "propto": "∝", "cdot": "⋅", "times": "×", "div": "÷",
	"pm": "±", "mp": "∓", "to": "→", "rightarrow": "→", "leftarrow": "←", "gets": "←", "Rightarrow": "⇒",
	"Leftarrow": "⇐", "leftrightarrow": "↔", "Leftrightarrow": "⇔", "iff": "⟺", "implies": "⟹",
	"longrightarrow": "⟶", "longleftarrow": "⟵", "Longrightarrow": "⟹", "mapsto": "↦", "uparrow": "↑",
	"downarrow": "↓", "in": "∈", "notin": "∉", "ni": "∋", "subset": "⊂", "subseteq": "⊆", "supset": "⊃",
	"supseteq": "⊇", "cup": "∪", "cap": "∩", "setminus": "∖", "wedge": "∧", "land": "∧", "vee": "∨",
	"lor": "∨", "neg": "¬", "lnot": "¬", "forall": "∀", "exists": "∃", "nexists": "∄", "partial": "∂",
	"nabla": "∇", "infty": "∞", "emptyset": "∅", "varnothing": "∅", "circ": "∘", "bullet": "∙",
	"star": "⋆", "ast": "∗", "oplus": "⊕", "otimes": "⊗", "odot": "⊙", "perp": "⊥", "parallel": "∥",
	"mid": "∣", "ll": "≪", "gg": "≫", "prec": "≺", "succ": "≻", "ldots": "…", "cdots": "⋯", "vdots": "⋮",
	"ddots": "⋱", "dots": "…", "langle": "⟨", "rangle": "⟩", "lfloor": "⌊", "rfloor": "⌋", "lceil": "⌈",
	"rceil": "⌉", "vert": "|", "Vert": "‖", "lvert": "|", "rvert": "|", "lVert": "‖", "rVert": "‖",
	"angle": "∠", "triangle": "△", "prime": "′", "colon": ":", "top": "⊤", "bot": "⊥", "vdash": "⊢",
	"models": "⊨", "therefore": "∴", "because": "∵", "dagger": "†", "ddagger": "‡", "wr": "≀",
	"leqslant": "⩽", "geqslant": "⩾", "lesssim": "≲", "gtrsim": "≳", "sqcup": "⊔", "sqcap": "⊓",
	"uplus": "⊎", "lbrace": "{", "rbrace": "}", "lbrack": "[", "rbrack": "]", "backslash": "∖",
	"{": "{", "}": "}", "|": "‖", "%": "%", "$": "$", "#": "#", "&": "&", "_": "_", "/": "/",
}

var bigOps = map[string]string{
	"sum": "∑", "prod": "∏", "coprod": "∐", "bigcup": "⋃", "bigcap": "⋂", "bigoplus": "⨁",
	"bigotimes": "⨂", "bigvee": "⋁", "bigwedge": "⋀", "bigsqcup": "⨆", "bigodot": "⨀",
}

var integrals = map[string]string{"int": "∫", "iint": "∬", "iiint": "∭", "oint": "∮"}

var funcNames = map[string]bool{
	"sin": true, "cos": true, "tan": true, "cot": true, "sec": true, "csc": true, "arcsin": true,
	"arccos": true, "arctan": true, "sinh": true, "cosh": true, "tanh": true, "coth": true, "log": true,
	"ln": true, "lg": true, "exp": true, "det": true, "dim": true, "ker": true, "deg": true, "gcd": true,
	"arg": true, "hom": true, "Pr": true, "mod": true,
}

var limitFuncs = map[string]bool{"lim": true, "limsup": true, "liminf": true, "max": true, "min": true, "sup": true, "inf": true, "argmax": true, "argmin": true}

var accents = map[string]string{
	"hat": "^", "widehat": "^", "bar": "¯", "overline": "‾", "vec": "→", "overrightarrow": "→",
	"overleftarrow": "←", "dot": "˙", "ddot": "¨", "tilde": "~", "widetilde": "~", "acute": "´",
	"grave": "`", "breve": "˘", "check": "ˇ",
}

var mathSpaces = map[string]string{",": "0.1667em", ":": "0.2222em", ">": "0.2222em", ";": "0.2778em", " ": "0.333em", "quad": "1em", "qquad": "2em", "enspace": "0.5em", "thinspace": "0.1667em"}

var fontCmds = map[string]string{
	"mathbf": "bf", "boldsymbol": "bf", "bm": "bf", "mathbb": "bb", "mathcal": "cal", "mathscr": "cal",
	"mathfrak": "frak", "mathsf": "sf", "mathtt": "tt", "mathit": "it", "mathrm": "rm", "mathnormal": "",
}

var bigSizes = map[string]string{"big": "1.2em", "Big": "1.8em", "bigg": "2.4em", "Bigg": "3em"}

// ignored commands take no argument and draw nothing.
var ignored = map[string]bool{
	"displaystyle": true, "textstyle": true, "scriptstyle": true, "limits": true, "nolimits": true,
	"nonumber": true, "notag": true, "!": true, "relax": true, "allowbreak": true,
}

func (p *mathParser) command(name string) (string, bool) {
	if s, ok := greek[name]; ok {
		return "<mi>" + s + "</mi>", false
	}
	if s, ok := greekUpper[name]; ok {
		return `<mi mathvariant="normal">` + s + "</mi>", false
	}
	if s, ok := mathSymbols[name]; ok {
		return mo(s), false
	}
	if s, ok := bigOps[name]; ok {
		return "<mo>" + s + "</mo>", true
	}
	if s, ok := integrals[name]; ok {
		return "<mo>" + s + "</mo>", false
	}
	if funcNames[name] {
		return "<mi>" + name + "</mi><mo>⁡</mo>", false
	}
	if limitFuncs[name] {
		return `<mo movablelimits="true" form="prefix">` + name + "</mo>", true
	}
	if w, ok := mathSpaces[name]; ok {
		return `<mspace width="` + w + `"></mspace>`, false
	}
	if ignored[name] {
		return "", false
	}
	if st, ok := fontCmds[name]; ok {
		old := p.style
		p.style = st
		s := p.group()
		p.style = old
		return s, false
	}
	if a, ok := accents[name]; ok {
		base := p.group()
		stretch := ""
		if strings.HasPrefix(name, "wide") || strings.HasPrefix(name, "over") {
			stretch = ` stretchy="true"`
		}
		return `<mover accent="true">` + base + "<mo" + stretch + ">" + esc(a) + "</mo></mover>", false
	}
	if sz, ok := bigSizes[strings.TrimRight(name, "lrm")]; ok {
		d := p.delimChar()
		if d == "" {
			return "", false
		}
		return `<mo stretchy="true" symmetric="true" minsize="` + sz + `" maxsize="` + sz + `">` + esc(d) + "</mo>", false
	}
	switch name {
	case "frac", "dfrac", "tfrac", "cfrac":
		p.depth++
		num := p.group()
		den := p.group()
		p.depth--
		return "<mfrac>" + num + den + "</mfrac>", false
	case "binom", "dbinom", "tbinom":
		p.depth++
		n := p.group()
		k := p.group()
		p.depth--
		return `<mrow><mo>(</mo><mfrac linethickness="0">` + n + k + `</mfrac><mo>)</mo></mrow>`, false
	case "sqrt":
		p.depth++
		idx := p.optArg()
		body := p.group()
		p.depth--
		if idx != "" {
			return "<mroot>" + body + idx + "</mroot>", false
		}
		return "<msqrt>" + body + "</msqrt>", false
	case "overset", "stackrel", "underset":
		p.depth++
		top := p.group()
		base := p.group()
		p.depth--
		if name == "underset" {
			return "<munder>" + base + top + "</munder>", false
		}
		return "<mover>" + base + top + "</mover>", false
	case "underline":
		return `<munder accentunder="true">` + p.group() + `<mo stretchy="true">_</mo></munder>`, false
	case "overbrace":
		return `<mover>` + p.group() + `<mo stretchy="true">⏞</mo></mover>`, true
	case "underbrace":
		return `<munder>` + p.group() + `<mo stretchy="true">⏟</mo></munder>`, true
	case "text", "textrm", "textup", "textnormal", "mbox", "textbf", "textit", "textsf", "texttt", "hbox":
		return "<mtext>" + esc(p.rawArg()) + "</mtext>", false
	case "operatorname", "operatorname*":
		s := strings.TrimSpace(p.rawArg())
		return "<mi>" + esc(s) + "</mi><mo>⁡</mo>", false
	case "tag":
		return `<mspace width="2em"></mspace><mtext>(` + esc(p.rawArg()) + ")</mtext>", false
	case "label", "color", "hspace", "vspace", "phantom":
		p.rawArg()
		return "", false
	case "textcolor":
		p.rawArg()
		return p.group(), false
	case "not":
		if t, ok := p.peek(); ok {
			neg := map[string]string{"=": "≠", "in": "∉", "subset": "⊄", "subseteq": "⊈", "equiv": "≢", "<": "≮", ">": "≯", "leq": "≰", "geq": "≱", "sim": "≁", "approx": "≉", "exists": "∄"}
			if s, ok := neg[t.s]; ok && (t.kind == 'o' || t.kind == 'c') {
				p.i++
				return mo(s), false
			}
		}
		return "", false
	case "pmod":
		return "<mrow><mo>(</mo><mi>mod</mi><mspace width=\"0.333em\"></mspace>" + p.group() + "<mo>)</mo></mrow>", false
	case "bmod":
		return "<mo>mod</mo>", false
	case "left":
		return p.leftRight(), false
	case "begin":
		return p.env(strings.TrimSpace(p.rawArg())), false
	}
	return unknownMath("\\" + name), false
}

// delimChar reads the delimiter after \left, \right or \big.
func (p *mathParser) delimChar() string {
	t, ok := p.peek()
	if !ok {
		return ""
	}
	switch t.kind {
	case 'o':
		p.i++
		if t.s == "." {
			return ""
		}
		return t.s
	case 'c':
		if s, ok := mathSymbols[t.s]; ok {
			p.i++
			return s
		}
	}
	return ""
}

func (p *mathParser) delim() string {
	d := p.delimChar()
	if d == "" {
		return ""
	}
	return `<mo stretchy="true">` + esc(d) + "</mo>"
}

func (p *mathParser) leftRight() string {
	open := p.delim()
	p.depth++
	var b strings.Builder
	b.WriteString("<mrow>" + open)
	for {
		b.WriteString(p.expr(stRight))
		t, ok := p.peek()
		if !ok {
			break
		}
		p.i++
		if t.s == "middle" {
			b.WriteString(p.delim())
			continue
		}
		b.WriteString(p.delim()) // \right
		break
	}
	p.depth--
	b.WriteString("</mrow>")
	return b.String()
}

var envFences = map[string][2]string{
	"pmatrix": {"(", ")"}, "bmatrix": {"[", "]"}, "Bmatrix": {"{", "}"}, "vmatrix": {"|", "|"},
	"Vmatrix": {"‖", "‖"}, "cases": {"{", ""}, "rcases": {"", "}"},
}

func (p *mathParser) env(name string) string {
	switch name {
	case "array", "alignedat", "alignat", "alignat*":
		p.rawArg() // column spec or column count
	}
	p.depth++
	rows := p.table(stEnd)
	p.depth--
	if t, ok := p.peek(); ok && t.kind == 'c' && t.s == "end" {
		p.i++
		p.rawArg()
	}
	kind := "matrix"
	switch name {
	case "cases", "rcases":
		kind = "cases"
	case "aligned", "align", "align*", "split", "alignedat", "alignat", "alignat*", "eqnarray", "eqnarray*":
		kind = "align"
	case "gathered", "gather", "gather*", "equation", "equation*", "multline", "multline*":
		kind = "gather"
	}
	t := mtable(rows, kind)
	f, ok := envFences[name]
	if !ok {
		return t
	}
	var b strings.Builder
	b.WriteString("<mrow>")
	if f[0] != "" {
		b.WriteString(`<mo stretchy="true">` + esc(f[0]) + "</mo>")
	}
	b.WriteString(t)
	if f[1] != "" {
		b.WriteString(`<mo stretchy="true">` + esc(f[1]) + "</mo>")
	}
	b.WriteString("</mrow>")
	return b.String()
}
