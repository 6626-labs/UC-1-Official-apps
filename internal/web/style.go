package web

import "html/template"

// CSS is the base stylesheet shared by the official apps. It follows the
// dashboard's neutral look and respects the host's light or dark setting.
const CSS = `:root { color-scheme: light dark; --bg:#f6f7f9; --surface:#fff; --text:#1c1e21; --muted:#5f6672; --border:#d9dde3; --accent:#1f6feb; --accent-text:#fff; --bad:#cf222e; --good:#1a7f37; --code:#eef1f4; font-family: system-ui, sans-serif; font-size: 15px; line-height: 1.45; }
@media (prefers-color-scheme: dark) { :root { --bg:#0f1216; --surface:#181c22; --text:#e6e8eb; --muted:#9aa3ad; --border:#2b323b; --accent:#4c8dff; --bad:#f85149; --good:#3fb950; --code:#11151a; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); }
a { color: var(--accent); }
.wrap { max-width: 56rem; margin: 0 auto; padding: 24px 16px 48px; }
header.top { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 8px; }
header.top h1 { font-size: 22px; margin: 0; }
header.top h1 a { color: inherit; text-decoration: none; }
nav.tabs { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0 4px; }
nav.tabs a { padding: 6px 12px; border-radius: 8px; color: var(--text); text-decoration: none; border: 1px solid transparent; }
nav.tabs a.on { background: var(--surface); border-color: var(--border); font-weight: 650; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin: 12px 0; }
.card h2 { font-size: 17px; margin: 0 0 8px; }
label { display: block; margin: 10px 0 4px; font-weight: 650; }
label.inline { display: inline-flex; gap: 6px; align-items: center; font-weight: 400; margin: 4px 12px 4px 0; }
input, textarea, select { width: 100%; font: inherit; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); }
input[type=checkbox], input[type=radio] { width: auto; }
textarea.mono, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
button, .button { appearance: none; border: 0; background: var(--accent); color: var(--accent-text); border-radius: 8px; padding: 8px 14px; font: inherit; font-weight: 650; cursor: pointer; text-decoration: none; display: inline-block; }
button.quiet, .button.quiet { background: transparent; color: var(--text); border: 1px solid var(--border); }
button.danger { background: var(--bad); }
.err { color: var(--bad); }
.ok { color: var(--good); }
.muted { color: var(--muted); }
.small { font-size: 13px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 6px 8px; border-top: 1px solid var(--border); vertical-align: top; }
th { color: var(--muted); font-weight: 600; font-size: 13px; }
pre { background: var(--code); border: 1px solid var(--border); border-radius: 8px; padding: 10px; overflow: auto; font-size: 13px; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; align-items: center; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 640px) { .grid2 { grid-template-columns: 1fr; } }
.tag { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
`

// Style is CSS ready for a template.
var Style = template.CSS(CSS)
