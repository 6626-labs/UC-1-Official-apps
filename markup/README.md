# Markup

Write Markdown and LaTeX documents on the UC-1 and read them rendered.
Three views: **Code** (source only), **Split** (source and a live preview
side by side, stacked on narrow screens) and **Preview** (the rendered
document). The last view you picked is remembered. Download the source
(.md or .tex), upload a file to start a document, or export the rendered
result as a standalone .html file. No network.

Rendering happens on the device in one small Go renderer, used for the
preview, the live preview (the page posts the text to `render` as you type)
and the export. Formulas become MathML, which browsers draw natively:
nothing is downloaded. Without JavaScript, Split view has Preview and Save
buttons instead.

## Security model

- Rendered documents are built from escaped text only. Raw HTML in Markdown
  is shown as text, links may only use http, https, mailto or relative
  URLs, and images only relative paths or `data:image/…` (no remote
  fetches). No event handlers or scripts are ever produced; the page's
  Content-Security-Policy allows only the app's own script.
- Exported HTML files contain no scripts and carry a restrictive
  Content-Security-Policy of their own.
- The renderers cap nesting and remember failed searches for closing
  delimiters, so hostile or broken input renders in linear time. They are
  fuzzed and tested against XSS attempts and pathological input.
- Saves are atomic (write to a temporary file, then rename), so a power
  loss leaves the old or the new version.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `MARKUP_LISTEN` | `0.0.0.0:8080` | Listen address |
| `MARKUP_STATE` | `/data` | State directory (the `documents` volume) |

Each document is stored as `docs/<id>.md` or `docs/<id>.tex` plus a small
`docs/<id>.json` with its title and dates.

## Supported Markdown

CommonMark-style, plus the GitHub extensions people expect:

- ATX (`#`) and setext (`===`, `---`) headings, paragraphs, hard line
  breaks (two spaces or `\` at line end), backslash escapes
- `*emphasis*`, `**strong**`, `_` variants, `~~strikethrough~~`,
  `` `code` ``
- fenced (```` ``` ```` and `~~~`) and indented code blocks
- block quotes, nested; bullet and ordered lists, nested, tight and loose,
  with start numbers; task lists `- [ ]` / `- [x]`
- links `[text](url "title")`, autolinks `<https://…>`, `<me@host>` and
  bare `https://…` links; images `![alt](path)` (relative or data: only)
- horizontal rules; GFM tables with column alignment
- math: inline `$…$` (not `$5 and $6`), display `$$…$$` and
  ```` ```math ```` blocks, using the same renderer as LaTeX

Not supported: raw HTML (shown as text), HTML entities (shown literally),
reference-style links and footnotes.

## Supported LaTeX

There is no TeX engine on the device; a useful subset renders to HTML:

- `\documentclass`, `\usepackage` and other preamble commands are ignored;
  `\title`, `\author` (with `\and`), `\date` and `\maketitle`
- `\section`, `\subsection`, `\subsubsection` (numbered; `*` forms
  unnumbered), `\paragraph`
- `\textbf`, `\textit`, `\emph`, `\texttt`, `\underline`, `\textsc`,
  `{\bf …}`, `{\em …}` and similar declarations inside a group
- `itemize`, `enumerate` (nested), `description`, `\item[label]`; `quote`,
  `quotation`, `verse`, `center`, `abstract`, `figure`/`table` with
  `\caption`, theorem-like environments
- `verbatim`, `lstlisting`, `\verb|…|`
- `tabular` with `l`/`c`/`r` columns, `&`, `\\` (`\hline` and rules are
  dropped)
- `\href`, `\url`, `\footnote` (collected at the end)
- `%` comments, blank-line paragraphs, `\\` and `\newline`, `~`, `--`,
  `---`, ` ``…'' `, escaped `\% \& \$ \# \_ \{ \}`, accents such as `\'e`
- math: inline `$…$` and `\(…\)`; display `$$…$$`, `\[…\]`, `equation`
  (numbered), `align`, `align*`, `gather`, `multline`

Math (in both formats) supports letters, numbers and operators, `^` and
`_` with grouping, primes, `\frac`, `\binom`, `\sqrt` and `\sqrt[n]`, Greek
letters, common symbols and relations (`\sum \int \prod \lim \infty \leq
\geq \neq \approx \cdot \times \pm \to \partial \nabla \in \forall \exists`
and many more), function names (`\sin`, `\log`, `\operatorname`), accents
(`\hat`, `\bar`, `\vec`, `\overline`, …), `\left … \middle … \right`,
`\big` sizes, `\text`, `\mathbf`, `\mathbb`, `\mathcal`, `\mathfrak`,
`\mathrm`, spacing commands, `matrix`, `pmatrix`, `bmatrix`, `vmatrix`,
`cases`, `aligned`, and `&` / `\\` alignment.

Anything else — unknown commands or environments, `\ref`, `\cite`,
`\includegraphics` — is shown literally in a muted style instead of
failing.

## Limitations

- Documents are limited to 1 MiB each.
- LaTeX is not typeset by TeX: macros (`\newcommand`), counters,
  bibliographies, cross-references and page layout are not processed, and
  `align` gets one equation number per environment, not per line. `\date`
  is shown only when given.
- Formula rendering depends on the browser's MathML support (current
  Chrome, Edge, Firefox and Safari have it).
- Uploads are also limited by the platform proxy's request cap.
