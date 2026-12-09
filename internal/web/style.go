package web

import (
	"html/template"
	"strings"
)

// CSS is the base stylesheet shared by the official apps. It mirrors the
// UC-1 dashboard (platform web/shell/src/styles.css): the system font, a soft
// grey canvas with white rounded cards, pill buttons, filled inputs and a
// translucent top bar. Light and dark follow the host.
//
// Every app page starts with the same top bar (see Bar):
//
//	{{bar "App name" "./"}} … app actions … {{barEnd}}
//	<main class="wrap"> … </main>
const CSS = `@font-face { font-family: "Archivo"; src: url("uc-fonts/archivo.woff2") format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }
@font-face { font-family: "Instrument Sans"; src: url("uc-fonts/instrument-sans.woff2") format("woff2"); font-weight: 400 700; font-display: swap; }
:root {
  color-scheme: light dark;
  --bg: #f5f5f7; --surface: #ffffff; --surface-2: #f2f2f7;
  --text: #1d1d1f; --muted: #6e6e73;
  --border: rgba(60, 60, 67, 0.14); --separator: rgba(60, 60, 67, 0.12);
  --accent: #0071e3; --accent-hover: #0077ed; --accent-text: #ffffff;
  --good: #248a3d; --bad: #d70015; --warn: #c93400;
  --good-dot: #34c759; --bad-dot: #ff3b30; --warn-dot: #ff9500;
  --fill: rgba(120, 120, 128, 0.12); --fill-hover: rgba(120, 120, 128, 0.2);
  --code: rgba(120, 120, 128, 0.08);
  --tk-keyword: #0000ff; --tk-string: #a31515; --tk-number: #098658; --tk-comment: #008000; --tk-function: #795e26;
  --toolbar: rgba(245, 245, 247, 0.72);
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 16px rgba(0, 0, 0, 0.04);
  --shadow-pop: 0 10px 30px rgba(0, 0, 0, 0.14), 0 1px 3px rgba(0, 0, 0, 0.08);
  --radius: 18px; --radius-sm: 10px;
  --page: 100%; /* full width, like the dashboard */
  --tint: color-mix(in srgb, var(--accent) 14%, transparent);
  --sans: "Instrument Sans", "Helvetica Neue", system-ui, "Segoe UI", "Helvetica Neue", "Cantarell", "Ubuntu", Arial, sans-serif;
  --display: "Archivo", "Arial Black", system-ui, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, "Cascadia Mono", "Liberation Mono", monospace;
  font-family: var(--sans); font-size: 15px; line-height: 1.47;
  -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #000000; --surface: #1c1c1e; --surface-2: #2c2c2e;
    --text: #f5f5f7; --muted: #98989d;
    --border: rgba(84, 84, 88, 0.6); --separator: rgba(84, 84, 88, 0.45);
    --accent: #0a84ff; --accent-hover: #409cff;
    --good: #30d158; --bad: #ff453a; --warn: #ff9f0a;
    --good-dot: #30d158; --bad-dot: #ff453a; --warn-dot: #ff9f0a;
    --fill: rgba(120, 120, 128, 0.24); --fill-hover: rgba(120, 120, 128, 0.34);
    --code: rgba(120, 120, 128, 0.16);
    --tk-keyword: #569cd6; --tk-string: #ce9178; --tk-number: #b5cea8; --tk-comment: #6a9955; --tk-function: #dcdcaa;
    --toolbar: rgba(22, 22, 23, 0.72);
    --shadow: none;
    --shadow-pop: 0 10px 30px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08);
  }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--text); }
/* Always reserve the scrollbar's space, like the dashboard, so the bar
   never shifts between short and long pages. */
html { scrollbar-gutter: stable; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 2px; border-radius: 6px; }
h1, h2, h3 { font-family: var(--display); font-stretch: 125%; }

/* Top bar: the same on every app. */
.uc-bar { position: sticky; top: 0; z-index: 20; background: var(--toolbar); -webkit-backdrop-filter: saturate(180%) blur(20px); backdrop-filter: saturate(180%) blur(20px); border-bottom: 1px solid var(--separator); }
.uc-bar-in { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; max-width: var(--page); margin: 0 auto; padding: 10px 28px; min-height: 52px; }
.uc-back { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 500; padding: 5px 12px 5px 9px; border-radius: 999px; background: var(--fill); color: var(--accent); }
.uc-back:hover { background: var(--fill-hover); text-decoration: none; }
.uc-back svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.uc-title { font-family: var(--display); font-stretch: 125%; font-weight: 700; font-size: 15px; color: var(--text); margin: 0; }
.uc-title:hover { text-decoration: none; }
.uc-spacer { flex: 1; }
.uc-actions { display: flex; align-items: center; gap: 8px; }
.uc-actions form { margin: 0; }
.uc-actions button, .uc-actions .button { padding: 5px 14px; font-size: 13px; }
/* Inside the dashboard (data-embed) its bar is already above the app: drop
   the way back and the title, and the whole bar when the app adds no
   actions to it. */
body[data-embed] .uc-back, body[data-embed] .uc-title { display: none; }
body[data-embed] .uc-bar:not(:has(.uc-actions > *)) { display: none; }

/* Page */
/* The bar and the page share the dashboard's padding, full width. */
.wrap { max-width: var(--page); margin: 0 auto; padding: 36px 28px 80px; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.card { background: var(--surface); border: 0; border-radius: var(--radius); box-shadow: var(--shadow); padding: 20px 22px; margin: 16px 0; min-width: 0; }
.card h2 { font-size: 19px; font-weight: 600; margin: 0 0 12px; }
details.card > summary { cursor: pointer; font-weight: 600; list-style: none; display: flex; align-items: center; gap: 10px; }
details.card > summary::-webkit-details-marker { display: none; }
details.card > summary::before { content: ""; width: 7px; height: 7px; border-right: 2px solid var(--muted); border-bottom: 2px solid var(--muted); transform: rotate(-45deg); transition: transform 0.15s ease; }
details.card[open] > summary::before { transform: rotate(45deg); }
details.card[open] > summary { margin-bottom: 12px; }
details > summary.small { cursor: pointer; color: var(--accent); margin: 12px 0 4px; }

/* Tabs: one style everywhere. */
nav.tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 16px; padding: 0 0 8px; border-bottom: 1px solid var(--separator); }
nav.tabs a { padding: 6px 12px; border-radius: 8px; color: var(--muted); font-size: 13px; font-weight: 600; text-decoration: none; }
nav.tabs a:hover { background: var(--fill); }
nav.tabs a.on { background: var(--tint); color: var(--accent); }

/* Toolbar under the top bar: search on the left, then secondary and main
   buttons on the right. */
.uc-tool { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 8px 28px; border-bottom: 1px solid var(--separator); min-height: 53px; }
.uc-tool form { margin: 0; }
.uc-tool input[type=search] { width: 280px; max-width: 60vw; padding: 5px 12px; }
.uc-tool .r { margin-left: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.uc-i { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }

/* A toolbar button that opens a small form, without a script. */
details.uc-pop { position: relative; }
details.uc-pop > summary { list-style: none; }
details.uc-pop > summary::-webkit-details-marker { display: none; }
.uc-pop > div { position: absolute; right: 0; top: calc(100% + 8px); z-index: 30; width: 320px; max-width: 80vw; padding: 14px 16px 16px; border-radius: var(--radius-sm); background: var(--surface); box-shadow: var(--shadow-pop); text-align: left; }
.uc-pop > div label:first-child { margin-top: 0; }

/* Empty screen: icon, one line, the same buttons as the toolbar. */
.uc-blank { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 18px; padding: 64px 16px; color: var(--muted); }
.uc-blank p { margin: 0; }
.uc-blank > .uc-i { width: 36px; height: 36px; stroke-width: 1; }
.uc-blank .actions { margin: 0; justify-content: center; }

/* Side menu. */
.uc-shell { display: flex; align-items: stretch; min-height: calc(100vh - 107px); }
.uc-side { width: 220px; flex: none; display: flex; flex-direction: column; gap: 2px; padding: 12px 8px; background: var(--surface-2); border-right: 1px solid var(--separator); }
.uc-side a { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: 8px; color: var(--text); font-size: 13px; font-weight: 600; }
.uc-side a:hover { background: var(--fill-hover); text-decoration: none; }
.uc-side a.on { background: var(--tint); color: var(--accent); }
.uc-side h2 { margin: 12px 10px 4px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.uc-side .end { margin-top: auto; }
/* With no toolbar between them, the side menu starts right under the bar. */
.uc-bar + .uc-shell { min-height: calc(100vh - 53px); }
.uc-main { flex: 1; min-width: 0; }
.uc-main > .wrap { padding-top: 20px; }
@media (max-width: 720px) { .uc-shell, .uc-bar + .uc-shell { flex-direction: column; min-height: 0; } .uc-side { width: auto; border-right: 0; border-bottom: 1px solid var(--separator); } .uc-tool { padding: 8px 12px; } }

/* Setup and unlock screens. */
.uc-gate { max-width: 440px; margin: 48px auto 0; }

/* Forms */
label { display: block; margin: 14px 0 6px; font-size: 13px; font-weight: 600; color: var(--text); }
label.inline { display: inline-flex; gap: 8px; align-items: center; font-weight: 400; font-size: 14px; margin: 10px 14px 4px 0; }
input, textarea, select { width: 100%; font: inherit; padding: 9px 12px; border: 1px solid transparent; border-radius: var(--radius-sm); background: var(--fill); color: var(--text); transition: box-shadow 0.15s ease, background-color 0.15s ease; }
input:focus, textarea:focus, select:focus { outline: none; background: var(--surface); border-color: var(--accent); box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 25%, transparent); }
input[type=checkbox], input[type=radio] { width: auto; accent-color: var(--accent); }
input[type=file] { padding: 7px; }
input[type=file]::file-selector-button { font: inherit; font-size: 13px; font-weight: 500; border: 0; border-radius: 999px; padding: 5px 12px; margin-right: 10px; background: var(--surface); color: var(--accent); cursor: pointer; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
textarea { resize: vertical; }
textarea.mono, .mono { font-family: var(--mono); font-size: 13px; }

/* Buttons: pills, like the dashboard. Plain buttons are the primary action. */
button, .button { appearance: none; border: 0; background: var(--accent); color: var(--accent-text); border-radius: 999px; padding: 7px 16px; font: inherit; font-size: 14px; font-weight: 500; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: background-color 0.15s ease; }
button:hover, .button:hover { background: var(--accent-hover); text-decoration: none; }
button.quiet, .button.quiet { background: var(--fill); color: var(--accent); }
button.quiet:hover, .button.quiet:hover { background: var(--fill-hover); }
button.danger, .button.danger { background: var(--bad-dot); color: #fff; }
button:disabled { opacity: 0.4; cursor: not-allowed; }
.actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 16px; align-items: center; }

/* Messages */
.err { color: var(--bad); }
.ok { color: var(--good); }
p.err[role=alert], p.ok[role=status] { color: var(--text); background: var(--surface); box-shadow: var(--shadow); border-radius: 14px; padding: 12px 16px; margin: 16px 0; border-left: 4px solid var(--bad-dot); }
p.ok[role=status] { border-left-color: var(--good-dot); }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.tag { display: inline-block; font-size: 12px; font-weight: 500; padding: 2px 9px; border-radius: 999px; background: var(--fill); color: var(--muted); }
.tag.err { color: var(--bad); }

/* Tables and code */
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--separator); vertical-align: top; }
tr:last-child > td, tr:last-child > th { border-bottom: 0; }
th { color: var(--muted); font-weight: 500; font-size: 12px; }
pre { background: var(--code); border-radius: var(--radius-sm); padding: 12px 14px; overflow: auto; font-size: 13px; }
code { font-family: var(--mono); font-size: 0.88em; }
:not(pre) > code { background: var(--fill); padding: 1px 6px; border-radius: 6px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; }
@media (max-width: 640px) { .grid2 { grid-template-columns: 1fr; } }
@media (max-width: 800px) { .uc-bar-in { padding: 8px 12px; } .wrap { padding: 22px 16px 56px; } }
`

// Style is CSS ready for a template.
var Style = template.CSS(CSS)

const backIcon = `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2 3.5 6l4 4"/></svg>`

// Bar opens the shared top bar: a "Dashboard" button that leaves the app,
// then the app's name linking to its home (home, e.g. "./"). Anything
// written after it (app-wide actions such as Lock) sits on the right; close
// it with BarEnd. The link targets the top window so the dashboard is never
// loaded inside the app.
func Bar(title, home string) template.HTML {
	esc := template.HTMLEscapeString
	return template.HTML(`<header class="uc-bar"><div class="uc-bar-in"><a class="uc-back" href="/" target="_top">` + backIcon +
		`Dashboard</a><a class="uc-title" href="` + esc(home) + `">` + esc(title) +
		`</a><span class="uc-spacer"></span><div class="uc-actions">`)
}

// BarEnd closes the top bar opened by Bar.
func BarEnd() template.HTML { return template.HTML(`</div></div></header>`) }

// Funcs are the template functions every app page uses: bar and barEnd.
func Funcs() template.FuncMap {
	return template.FuncMap{"bar": Bar, "barEnd": BarEnd, "ico": Icon}
}

// BarHTML is the whole bar with no actions, for pages that build it once
// (the Code app).
func BarHTML(title, home string) string {
	return strings.TrimSpace(string(Bar(title, home)) + string(BarEnd()))
}
