package main

import (
	"regexp"
	"strings"
	"testing"
	"time"
)

type golden struct {
	name, in string
	want     []string // substrings that must appear
	not      []string // substrings that must not appear
}

func runGolden(t *testing.T, fn func(string) string, cases []golden) {
	t.Helper()
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			out := fn(c.in)
			for _, w := range c.want {
				if !strings.Contains(out, w) {
					t.Errorf("missing %q in\n%s", w, out)
				}
			}
			for _, n := range c.not {
				if strings.Contains(out, n) {
					t.Errorf("unexpected %q in\n%s", n, out)
				}
			}
			assertSafe(t, out)
		})
	}
}

func TestMarkdown(t *testing.T) {
	runGolden(t, RenderMarkdown, []golden{
		{"headings", "# One\n## Two ##\nSetext\n===\n", []string{"<h1>One</h1>", "<h2>Two</h2>", "<h1>Setext</h1>"}, nil},
		{"emphasis", "*a* **b** _c_ __d__ ***e*** ~~f~~ snake_case_word", []string{"<em>a</em>", "<strong>b</strong>", "<em>c</em>", "<strong>d</strong>", "<em><strong>e</strong></em>", "<del>f</del>", "snake_case_word"}, nil},
		{"nested emphasis", "*a **b** c*", []string{"<em>a <strong>b</strong> c</em>"}, nil},
		{"code span", "`a <b> *c*` and ``x ` y``", []string{"<code>a &lt;b&gt; *c*</code>", "<code>x ` y</code>"}, nil},
		{"fenced", "```py\nprint('<x>')\n```\n", []string{`<pre><code class="language-py">print(&#39;&lt;x&gt;&#39;)`}, nil},
		{"indented code", "    code\n    more\n", []string{"<pre><code>code\nmore\n</code></pre>"}, nil},
		{"quote", "> a\n> > b\n", []string{"<blockquote>\n<p>a</p>\n<blockquote>"}, nil},
		{"lists", "- a\n  - b\n    1. c\n- d\n", []string{"<ul>\n<li>a\n<ul>\n<li>b\n<ol>\n<li>c", "<li>d"}, []string{"<p>"}},
		{"loose list", "- a\n\n- b\n", []string{"<li><p>a</p>"}, nil},
		{"ordered start", "3. x\n4. y\n", []string{`<ol start="3">`}, nil},
		{"tasks", "- [ ] todo\n- [x] done\n", []string{`<input type="checkbox" disabled> todo`, `<input type="checkbox" checked disabled> done`}, nil},
		{"link", `[a](https://e.org "T") [r](./x.md) <https://auto.org> <me@e.org>`, []string{`<a title="T" href="https://e.org"`, `<a href="./x.md">r</a>`, `href="https://auto.org"`, `href="mailto:me@e.org"`}, nil},
		{"image", "![alt](pic.png) ![d](data:image/png;base64,iVBO) ![r](https://e.org/x.png)", []string{`<img src="pic.png" alt="alt">`, `<img src="data:image/png;base64,iVBO"`, `[image: r]`}, []string{`src="https://`}},
		{"hr", "a\n\n***\n", []string{"<hr>"}, nil},
		{"table", "| a | b | c |\n|:--|:-:|--:|\n| 1 | `|` | 3 |\n| 4 |\n", []string{`<th style="text-align:left">a</th>`, `<td style="text-align:center"><code>|</code></td>`, `<td style="text-align:right"></td>`}, nil},
		{"math", "Inline $a_i^2$ and $$\\frac{1}{2}$$ but $5 and $6.\n\n$$\nx = y\n$$\n", []string{"<msubsup><mi>a</mi><mi>i</mi><mn>2</mn></msubsup>", `<math display="block"><mfrac>`, "$5 and $6", `<div class="eq"><math display="block">`}, nil},
		{"math fence", "```math\n\\alpha\n```\n", []string{"<mi>α</mi>"}, nil},
		{"hard break", "a  \nb\\\nc", []string{"a<br>\nb<br>\nc"}, nil},
		{"escapes", `\*no\* \# 1 &copy; <b>x</b>`, []string{"*no* # 1 &amp;copy; &lt;b&gt;x&lt;/b&gt;"}, nil},
		{"bare link", "see https://e.org/a_b. ok", []string{`<a href="https://e.org/a_b" target="_blank" rel="noopener noreferrer">https://e.org/a_b</a>.`}, nil},
	})
}

func TestLaTeX(t *testing.T) {
	doc := `\documentclass{article}
\title{My \emph{Paper}}
\author{Ada \and Bob}
\date{2026}
\begin{document}
\maketitle
\section{Intro} Text with ` + "``quotes''" + ` -- and --- 50\% \& \$5 \#1 \_ \{x\} a~b.\footnote{See \url{https://e.org}.}
% a comment that is dropped
\subsection{Sub}
\textbf{b} \textit{i} \emph{e} \texttt{t} \underline{u} {\bf decl} line\\break
\subsubsection{Deep}
\section*{Starred}
\section{Second}
\begin{itemize}
  \item one
  \begin{enumerate}\item inner\end{enumerate}
  \item two
\end{itemize}
\begin{description}\item[Term] Meaning\end{description}
\begin{quote}Quoted\end{quote}
\begin{verbatim}
raw \textbf{x} % kept <tag>
\end{verbatim}
\href{https://e.org}{site} \href{javascript:alert(1)}{bad}
\begin{tabular}{lcr}
\hline
a & b & c \\
d & e & f \\
\hline
\end{tabular}
$x^2$ \(y\) $$z$$ \[w\]
\begin{equation} E = mc^2 \end{equation}
\begin{align*} a &= b \\ c &= d \end{align*}
\mystery{arg} \'e \"o
\end{document}
ignored after end`
	runGolden(t, RenderLaTeX, []golden{
		{"document", doc, []string{
			`<header class="title"><h1>My <em>Paper</em></h1><p class="author">Ada and Bob</p><p class="date">2026</p></header>`,
			`<h2 id="sec-1"><span class="secno">1</span> Intro</h2>`,
			"“quotes”", "– and —", "50% &amp; $5 #1 _ {x} a b.",
			`<sup class="fn"><a href="#fn-1" id="fnref-1">1</a></sup>`,
			`<h3 id="sec-1-1"><span class="secno">1.1</span> Sub</h3>`,
			`<h4 id="sec-1-1-1"><span class="secno">1.1.1</span> Deep</h4>`,
			"<h2>Starred</h2>", `<span class="secno">2</span> Second`,
			"<strong>b</strong>", "<em>i</em>", "<em>e</em>", "<code>t</code>", "<u>u</u>", "<strong>decl</strong>", "line<br>break",
			"<ul><li>", "<ol><li>", "<dt>Term</dt><dd>", "<blockquote>",
			"<pre><code>raw \\textbf{x} % kept &lt;tag&gt;</code></pre>",
			`<a href="https://e.org" target="_blank" rel="noopener noreferrer">site</a>`, " bad",
			`<td>a</td><td style="text-align:center">b</td><td style="text-align:right">c</td>`,
			"<msup><mi>x</mi><mn>2</mn></msup>", "<math><mi>y</mi></math>", `<math display="block"><mi>z</mi></math>`,
			`<span class="eqno">(1)</span>`, `<mtable class="align">`,
			`<span class="unk">\mystery</span>arg`, "é", "ö",
			`<li id="fn-1">See <a href="https://e.org"`,
		}, []string{"a comment", "ignored after end", "javascript"}},
		{"fragment", `Just \textbf{text} with $\alpha$.`, []string{"<p>Just <strong>text</strong> with <math><mi>α</mi></math>.</p>"}, nil},
		{"unclosed", `\textbf{open \begin{itemize}\item x $y \section{z`, []string{"<strong>open"}, nil},
		{"stray end", `a \end{itemize} b }`, []string{`<span class="unk">\end{itemize}</span>`}, nil},
	})
}

func TestMath(t *testing.T) {
	m := func(s string) string { return RenderMath(s, false) }
	runGolden(t, m, []golden{
		{"frac sqrt", `\frac{a+1}{b} \sqrt{x} \sqrt[n]{y}`, []string{"<mfrac><mrow><mi>a</mi><mo>+</mo><mn>1</mn></mrow><mrow><mi>b</mi></mrow></mfrac>", "<msqrt>", "<mroot><mrow><mi>y</mi></mrow><mi>n</mi></mroot>"}, nil},
		{"scripts", `x_{i,j}^{2} e^{-x} f'`, []string{"<msubsup><mi>x</mi>", "<mo>−</mo>", "<msup><mi>f</mi><mo>′</mo></msup>"}, nil},
		{"greek symbols", `\alpha \Omega \leq \geq \neq \approx \cdot \times \pm \to \partial \nabla \in \forall \exists \infty`, []string{"<mi>α</mi>", `<mi mathvariant="normal">Ω</mi>`, "<mo>≤</mo>", "<mo>≥</mo>", "<mo>≠</mo>", "<mo>≈</mo>", "<mo>⋅</mo>", "<mo>×</mo>", "<mo>±</mo>", "<mo>→</mo>", "<mo>∂</mo>", "<mo>∇</mo>", "<mo>∈</mo>", "<mo>∀</mo>", "<mo>∃</mo>", "<mo>∞</mo>"}, nil},
		{"big ops", `\sum_{i=1}^n \int_0^1 \prod_k \lim_{x\to 0}`, []string{"<munderover><mo>∑</mo>", "<msubsup><mo>∫</mo>", "<munder><mo>∏</mo>", `<munder><mo movablelimits="true" form="prefix">lim</mo>`}, nil},
		{"left right", `\left( \frac{a}{b} \right]`, []string{`<mo stretchy="true">(</mo>`, `<mo stretchy="true">]</mo>`}, nil},
		{"text fonts", `\text{if } x \mathbf{v} \mathbb{R} \mathcal{L}`, []string{"<mtext>if </mtext>", "𝐯", "ℝ", "ℒ"}, nil},
		{"matrices", `\begin{pmatrix} a & b \\ c & d \end{pmatrix} \begin{bmatrix}1\end{bmatrix}`, []string{`<mo stretchy="true">(</mo><mtable class="matrix"><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr>`, `<mo stretchy="true">[</mo>`}, nil},
		{"align rows", `a &= b \\ &= c`, []string{`<mtable class="align"><mtr><mtd><mi>a</mi></mtd>`}, nil},
		{"unknown", `\weird x`, []string{`<mtext class="unk">\weird</mtext>`}, nil},
		{"escaping", `a < b > c & \text{<script>}`, []string{"<mo>&lt;</mo>", "<mo>&gt;</mo>", "<mtext>&lt;script&gt;</mtext>"}, []string{"<script"}},
		{"unbalanced", `{{{x}`, []string{"<mi>x</mi>"}, nil},
		{"dangling", `x^ _ \frac{a} \sqrt \left( \right`, []string{"<mi>x</mi>"}, nil},
	})
}

var (
	tagRe     = regexp.MustCompile(`<(/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>`)
	attrRe    = regexp.MustCompile(`\s([a-zA-Z-]+)(?:="([^"]*)")?`)
	allowTags = map[string]bool{}
	allowAttr = map[string]bool{"class": true, "id": true, "href": true, "src": true, "alt": true, "title": true, "target": true, "rel": true,
		"start": true, "type": true, "checked": true, "disabled": true, "style": true, "display": true, "mathvariant": true,
		"stretchy": true, "symmetric": true, "minsize": true, "maxsize": true, "movablelimits": true, "form": true,
		"accent": true, "accentunder": true, "linethickness": true, "width": true, "aria-label": true}
)

func init() {
	for _, t := range strings.Fields(`p h1 h2 h3 h4 h5 h6 em strong del code pre a img ul ol li blockquote hr br table thead tbody tr th td div span input
		sup sub u s dl dt dd header section figure math mrow mi mn mo mtext mspace mfrac msqrt mroot msub msup msubsup munder mover munderover mtable mtr mtd`) {
		allowTags[t] = true
	}
}

// assertSafe checks rendered HTML only uses allowlisted tags and
// attributes, URLs with allowed schemes and fixed inline styles.
func assertSafe(t *testing.T, out string) {
	t.Helper()
	for _, m := range tagRe.FindAllStringSubmatch(out, -1) {
		if !allowTags[strings.ToLower(m[2])] {
			t.Fatalf("tag %q not allowed in %.300q", m[2], out)
		}
		for _, a := range attrRe.FindAllStringSubmatch(m[3], -1) {
			name, val := strings.ToLower(a[1]), a[2]
			if !allowAttr[name] {
				t.Fatalf("attribute %q not allowed in %q", name, m[0])
			}
			switch name {
			case "href", "src":
				l := strings.ToLower(val)
				if i := strings.IndexByte(l, ':'); i >= 0 && !strings.ContainsAny(l[:i], "/?#") {
					s := l[:i]
					if s != "http" && s != "https" && s != "mailto" && !(s == "data" && name == "src" && strings.HasPrefix(l, "data:image/")) {
						t.Fatalf("scheme %q in %q", s, m[0])
					}
				}
			case "style":
				if !regexp.MustCompile(`^text-align:(left|center|right)$`).MatchString(val) {
					t.Fatalf("style %q", val)
				}
			}
		}
	}
	// No stray tag-like text: every < must start an allowlisted tag.
	if n := strings.Count(out, "<"); n != len(tagRe.FindAllString(out, -1)) {
		t.Fatalf("unescaped < in %.300q", out)
	}
}

var attacks = []string{
	`<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`, `[x](javascript:alert(1))`, `[x](JaVaScRiPt:alert(1))`,
	"[x](java\tscript:alert(1))", "[x](\x01javascript:alert(1))", `[x](vbscript:msgbox)`, `[x](data:text/html,<script>alert(1)</script>)`,
	`![x](data:text/html;base64,PHNjcmlwdD4=)`, `![x](javascript:alert(1))`, `![x](//evil.org/a.png)`, `<javascript:alert(1)>`,
	`[x](<javascript:alert(1)>)`, `[a](https://e.org" onmouseover="alert(1))`, `[a](x "t\" onclick=\"alert(1)")`,
	`![a" onerror="alert(1)](p.png)`, "```\"><script>\nx\n```", "```x\" onload=\"y\nz\n```", `&lt;script&gt;`, `&#106;avascript:`,
	`\href{javascript:alert(1)}{x}`, `\url{javascript:alert(1)}`, `\href{https://e.org" onclick="x}{y}`, `\includegraphics{x" onerror="y}`,
	`$\text{<img src=x onerror=alert(1)>}$`, `$\href{javascript:x}{y}$`, `$\operatorname{<b>}$`, `\begin{<script>}x\end{<script>}`,
	`\section{<iframe src=x>}`, `\verb|<script>|`, `\footnote{<svg onload=alert(1)>}`, `<style>*{}</style>`, `<!-- x -->`,
	`$$\begin{pmatrix}<b>&</b>\end{pmatrix}$$`, `$<\mathbb{"}>$`, `[[x](javascript:a)](https://e.org)`,
}

func TestRenderersAreSafe(t *testing.T) {
	for _, a := range attacks {
		for name, fn := range map[string]func(string) string{"md": RenderMarkdown, "tex": RenderLaTeX, "math": func(s string) string { return RenderMath(s, true) }} {
			out := fn(a)
			assertSafe(t, out)
			if strings.Contains(strings.ToLower(out), "javascript:") && strings.Contains(out, `href="javascript`) {
				t.Fatalf("%s: %q gave a javascript link: %s", name, a, out)
			}
		}
	}
}

// TestPathological runs deep nesting, unclosed delimiters and large inputs
// through every renderer: each must finish quickly with bounded output.
func TestPathological(t *testing.T) {
	const n = 200_000
	inputs := map[string]string{
		"braces":        strings.Repeat("{", n) + strings.Repeat("}", n/2),
		"close":         strings.Repeat("}", n),
		"brackets":      strings.Repeat("[", n) + strings.Repeat("](x)", n/4),
		"bracket-pairs": strings.Repeat("[a]", n/3),
		"quotes":        strings.Repeat(">", n),
		"quote-lines":   strings.Repeat("> ", 5000) + "x\n" + strings.Repeat(">\n", n/2),
		"lists":         strings.Repeat("- ", n/2) + "x",
		"nested-list": func() string {
			var b strings.Builder
			for i := 0; i < 3000; i++ {
				b.WriteString(strings.Repeat(" ", i*2) + "- x\n")
			}
			return b.String()
		}(),
		"stars":        strings.Repeat("*", n),
		"star-words":   strings.Repeat("*a _b ", n/6),
		"emphasis":     strings.Repeat("**a", n/3) + strings.Repeat("a**", n/3),
		"backticks":    strings.Repeat("`", n/2) + strings.Repeat("x`", n/4) + strings.Repeat("``x", n/6),
		"dollars":      strings.Repeat("$x ", n/3),
		"dollar-runs":  strings.Repeat("$", n),
		"double":       strings.Repeat("$$a", n/3),
		"links":        strings.Repeat("[x](", n/4),
		"lt":           strings.Repeat("<a", n/2),
		"fences":       strings.Repeat("```\n", n/4),
		"math-blocks":  strings.Repeat("$$\nx\n", n/6),
		"table":        "|a|b|\n|-|-|\n" + strings.Repeat("|1|2|\n", n/6),
		"tex-envs":     strings.Repeat(`\begin{itemize}\item `, n/20),
		"tex-ends":     strings.Repeat(`\end{itemize}`, n/12),
		"tex-cmds":     strings.Repeat(`\textbf{`, n/8),
		"tex-foot":     strings.Repeat(`\footnote{`, n/10),
		"tex-paren":    strings.Repeat(`\(`, n/2),
		"tex-brack":    strings.Repeat(`\[`, n/2),
		"tex-table":    `\begin{tabular}{c}` + strings.Repeat(`a & b \\`, n/8),
		"tex-verb":     strings.Repeat(`\verb`, n/5),
		"tex-comment":  strings.Repeat("%\n", n/2),
		"tex-math-env": strings.Repeat(`\begin{equation}`, n/16),
		"math-left":    "$" + strings.Repeat(`\left(`, n/6) + "$",
		"math-frac":    "$" + strings.Repeat(`\frac{`, n/6) + "$",
		"math-sqrt":    "$" + strings.Repeat(`\sqrt[`, n/6) + "$",
		"math-scripts": "$" + strings.Repeat("x^", n/2) + "$",
		"math-env":     "$" + strings.Repeat(`\begin{pmatrix}`, n/15) + "$",
		"math-braces":  "$" + strings.Repeat("{", n) + "$",
		"math-text":    "$" + strings.Repeat(`\text{`, n/6) + "$",
		"mixed":        strings.Repeat("# *[`$\\{<>&_~|\n- > 1. ", n/24),
		"utf8":         strings.Repeat("é́∑𝐀\x80\xff", n/10),
	}
	for name, in := range inputs {
		for kind, fn := range map[string]func(string) string{"md": RenderMarkdown, "tex": RenderLaTeX} {
			start := time.Now()
			out := fn(in)
			el := time.Since(start)
			if el > 3*time.Second {
				t.Errorf("%s/%s took %v", kind, name, el)
			}
			if len(out) > 40*len(in)+1024 {
				t.Errorf("%s/%s output %d bytes for %d input", kind, name, len(out), len(in))
			}
		}
	}
}

func FuzzMarkdown(f *testing.F) {
	for _, a := range attacks {
		f.Add(a)
	}
	f.Add("# h\n\n- a\n  - b\n\n> q\n\n| a |\n|---|\n| b |\n\n```\nx\n```\n$x^2$ **b** [l](u)")
	f.Fuzz(func(t *testing.T, s string) { assertSafe(t, RenderMarkdown(s)) })
}

func FuzzLaTeX(f *testing.F) {
	for _, a := range attacks {
		f.Add(a)
	}
	f.Add(`\section{a}\begin{itemize}\item x\end{itemize}\textbf{b}$x^2$\footnote{n}\begin{tabular}{c}a&b\\\end{tabular}`)
	f.Fuzz(func(t *testing.T, s string) { assertSafe(t, RenderLaTeX(s)) })
}

func FuzzMath(f *testing.F) {
	f.Add(`\frac{a}{b}\sqrt[3]{x}\left(\begin{pmatrix}1&2\\3&4\end{pmatrix}\right)x_i^2\mathbb{R}\text{t}`)
	f.Fuzz(func(t *testing.T, s string) { assertSafe(t, RenderMath(s, true)) })
}
