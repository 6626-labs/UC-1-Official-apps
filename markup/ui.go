package main

import (
	"html/template"
	"log"
	"net/http"
	"strconv"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type row struct {
	Doc     doc
	Snippet string
}

type page struct {
	Mode     string // list, doc, delete
	View     string // code, split, preview
	Query    string
	Notice   string
	Err      string
	Rows     []row
	Doc      doc
	Source   string
	Rendered string
	Unsaved  bool
}

func (page) Style() template.CSS    { return web.Style }
func (page) DocStyle() template.CSS { return template.CSS(docCSS) }

// HTML is the rendered document. The renderers escape all text and
// allowlist URLs, so it is trusted here.
func (p page) HTML() template.HTML { return template.HTML(p.Rendered) }

func render(w http.ResponseWriter, p page) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

func size(n int) string {
	switch {
	case n < 1000:
		return strconv.Itoa(n) + " B"
	case n < 1000*1000:
		return strconv.FormatFloat(float64(n)/1000, 'f', 1, 64) + " kB"
	}
	return strconv.FormatFloat(float64(n)/1e6, 'f', 1, 64) + " MB"
}

// docCSS styles a rendered document, in the app and in exported files.
const docCSS = `
.doc { line-height: 1.6; overflow-wrap: break-word; }
.doc > :first-child { margin-top: 0; }
.doc h1, .doc h2, .doc h3, .doc h4, .doc h5, .doc h6 { line-height: 1.25; margin: 1.4em 0 0.5em; }
.doc h1 { font-size: 28px; } .doc h2 { font-size: 22px; } .doc h3 { font-size: 18px; } .doc h4, .doc h5, .doc h6 { font-size: 15px; }
.doc p, .doc ul, .doc ol, .doc dl, .doc blockquote, .doc pre, .doc figure { margin: 0.8em 0; }
.doc ul, .doc ol { padding-left: 1.6em; }
.doc li > p { margin: 0.25em 0; }
.doc li.task { list-style: none; margin-left: -1.4em; }
.doc li.task input { width: auto; margin: 0 0.4em 0 0; vertical-align: -1px; }
.doc li.lbl { list-style: none; margin-left: -1.2em; }
.doc .itemlabel, .doc dt { font-weight: 600; }
.doc dd { margin: 0 0 0.4em 1.5em; }
.doc blockquote { padding: 2px 0 2px 16px; border-left: 4px solid var(--separator); color: var(--muted); }
.doc hr { border: 0; border-top: 1px solid var(--separator); margin: 1.6em 0; }
.doc img { max-width: 100%; height: auto; border-radius: var(--radius-sm); }
.doc .tablewrap { overflow-x: auto; margin: 0.8em 0; }
.doc table { width: auto; min-width: 50%; }
.doc table.tex td { border: 1px solid var(--separator); padding: 6px 10px; }
.doc thead th { color: var(--text); font-weight: 600; font-size: 14px; }
.doc .unk { color: var(--muted); font-family: var(--mono); font-size: 0.85em; }
.doc mtext.unk { color: var(--muted); }
.doc math { font-size: 1.1em; }
.doc math[display=block] { margin: 0.6em 0; overflow-x: auto; overflow-y: hidden; }
.doc .eq { display: flex; align-items: center; gap: 1em; overflow-x: auto; }
.doc .eq > math { flex: 1; }
.doc .eqno { color: var(--muted); }
.doc mtable.align > mtr > mtd:nth-child(odd) { text-align: right; padding-right: 0; }
.doc mtable.align > mtr > mtd:nth-child(even) { text-align: left; padding-left: 0; }
.doc mtable.cases > mtr > mtd { text-align: left; }
.doc header.title { text-align: center; margin: 0 0 2em; }
.doc header.title h1 { margin: 0 0 0.4em; }
.doc header.title p { margin: 0.2em 0; color: var(--muted); }
.doc .secno { color: var(--muted); margin-right: 0.35em; }
.doc .center { text-align: center; } .doc .flushright { text-align: right; }
.doc .abstract { margin: 1em 2em; font-size: 14px; }
.doc .abshead, .doc .thmhead { font-weight: 600; margin-bottom: 0.2em; }
.doc .abshead { text-align: center; }
.doc .caption { color: var(--muted); text-align: center; font-size: 13px; }
.doc .sc { font-variant: small-caps; }
.doc .env { border-left: 2px dashed var(--separator); padding-left: 12px; }
.doc sup.fn a { padding: 0 1px; }
.doc .footnotes { border-top: 1px solid var(--separator); margin-top: 2em; padding-top: 0.6em; font-size: 13px; }
`

const head = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
`

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"size": size,
	"date": func(t interface{ Format(string) string }) string { return t.Format("2006-01-02 15:04") },
}).Parse(head + `<title>{{if eq .Mode "doc" "delete"}}{{.Doc.Title}} – {{end}}Markup</title>
<style>{{.Style}}{{.DocStyle}}
.docs td { vertical-align: middle; }
.docs .snip { display: block; margin-top: 2px; }
.kinds { display: flex; gap: 4px 16px; flex-wrap: wrap; }
.dhead { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; margin-bottom: 12px; }
.dhead h1 { font-size: 22px; margin: 0; min-width: 0; overflow-wrap: anywhere; }
.dhead nav.tabs { margin: 0 0 0 auto; }
#status:empty { display: none; }
.panes { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
.v-split .panes { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
textarea.src { display: block; height: calc(100vh - 250px); min-height: 320px; resize: none; line-height: 1.5; tab-size: 4; background: var(--surface); box-shadow: var(--shadow); border-radius: var(--radius); padding: 18px 20px; }
.v-split .doc.card { margin: 0; height: calc(100vh - 250px); min-height: 320px; overflow: auto; }
.v-preview .doc.card { width: 100%; max-width: 46rem; margin: 0 auto; padding: 32px 40px; }
.js .nojs { display: none; }
@media (max-width: 900px) {
  .v-split .panes { grid-template-columns: minmax(0, 1fr); }
  .v-split textarea.src, .v-split .doc.card { height: 50vh; min-height: 240px; }
  .v-preview .doc.card { padding: 20px 22px; }
}
</style>
{{if eq .Mode "doc"}}<script src="static/markup.js" defer></script>{{end}}
</head>
<body>
{{if eq .Mode "doc"}}
{{bar "Markup" "./"}}{{if ne .View "preview"}}<button type="submit" form="edit">Save</button>{{end}}<a class="button quiet" href="download?id={{.Doc.ID}}">Download</a><a class="button quiet" href="export?id={{.Doc.ID}}">Export HTML</a>{{barEnd}}
{{else}}
{{bar "Markup" "./"}}{{barEnd}}
{{end}}
{{if eq .Mode "list"}}<div class="uc-tool">
  <form method="get" action="./" role="search"><input type="search" name="q" value="{{.Query}}" placeholder="Search titles and text" aria-label="Search documents"></form>
  <div class="r">
    <details class="uc-pop"><summary class="button quiet">{{ico "import"}}Upload</summary><div>
      <form method="post" action="upload" enctype="multipart/form-data">
        <label for="file">Markdown or LaTeX file (up to 1 MiB)</label><input id="file" type="file" name="file" accept=".md,.markdown,.tex,.latex,.txt" required>
        <div class="actions"><button type="submit">Upload</button></div>
      </form></div></details>
    <details class="uc-pop" id="newdoc"><summary class="button">{{ico "new"}}New document</summary><div>
      <form method="post" action="new">
        <label for="title">Title</label><input id="title" name="title" maxlength="120" placeholder="Untitled" autocomplete="off">
        <div class="kinds">
          <label class="inline"><input type="radio" name="kind" value="md" checked> Markdown</label>
          <label class="inline"><input type="radio" name="kind" value="tex"> LaTeX</label>
        </div>
        <div class="actions"><button type="submit">Create</button></div>
      </form></div></details>
  </div>
</div>
{{end}}
<main class="wrap{{if eq .Mode "doc"}} v-{{.View}}{{end}}">
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
{{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}

{{if eq .Mode "list"}}
{{if .Rows}}
<section class="card">
  <table class="docs">
  <tr><th>Title</th><th>Type</th><th>Changed</th><th>Size</th></tr>
  {{range .Rows}}<tr>
    <td><a href="doc?id={{.Doc.ID}}">{{.Doc.Title}}</a>{{if .Snippet}}<span class="snip small muted">{{.Snippet}}</span>{{end}}</td>
    <td><span class="tag">{{.Doc.KindName}}</span></td>
    <td class="small muted">{{date .Doc.Updated}}</td>
    <td class="small muted">{{size .Doc.Size}}</td>
  </tr>{{end}}
  </table>
</section>
{{else if .Query}}<p class="muted">No document matches “{{.Query}}”. <a href="./">Show all</a></p>
{{else}}
<div class="uc-blank">{{ico "box"}}<p>No documents here yet.</p>
  <form class="actions" method="post" action="new"><input type="hidden" name="kind" value="md"><button type="submit">New document</button></form></div>
{{end}}

{{else if eq .Mode "delete"}}
<section class="card">
  <h2>Delete “{{.Doc.Title}}”?</h2>
  <p>The document is removed from the UC-1. This cannot be undone. <a href="download?id={{.Doc.ID}}">Download a copy</a> first if you may need it.</p>
  <form method="post" action="delete">
    <input type="hidden" name="id" value="{{.Doc.ID}}">
    <div class="actions"><button class="danger" type="submit">Delete</button><a class="button quiet" href="doc?id={{.Doc.ID}}">Cancel</a></div>
  </form>
</section>

{{else if eq .Mode "doc"}}
<div class="dhead">
  <h1>{{.Doc.Title}}</h1>
  <span class="tag">{{.Doc.KindName}}</span>
  <span id="status" class="small muted" role="status">{{if .Unsaved}}Preview of unsaved changes{{end}}</span>
  <nav class="tabs" aria-label="View">
    <a href="doc?id={{.Doc.ID}}&amp;mode=code" data-mode="code" {{if eq .View "code"}}class="on" aria-current="page"{{end}}>Code</a>
    <a href="doc?id={{.Doc.ID}}&amp;mode=split" data-mode="split" {{if eq .View "split"}}class="on" aria-current="page"{{end}}>Split</a>
    <a href="doc?id={{.Doc.ID}}&amp;mode=preview" data-mode="preview" {{if eq .View "preview"}}class="on" aria-current="page"{{end}}>Preview</a>
  </nav>
</div>
<form id="edit" method="post" action="save" data-kind="{{.Doc.Kind}}">
  <input type="hidden" name="id" value="{{.Doc.ID}}">
  <input type="hidden" name="mode" value="{{.View}}">
  <div class="panes">
    {{if ne .View "preview"}}<textarea id="src" name="src" class="mono src" spellcheck="false" aria-label="Source">{{.Source}}</textarea>{{end}}
    {{if ne .View "code"}}<article id="preview" class="card doc" aria-label="Preview">{{.HTML}}</article>{{end}}
  </div>
  {{if eq .View "split"}}<div class="actions nojs"><button class="quiet" type="submit" formaction="preview">Preview</button><button type="submit">Save</button></div>{{end}}
</form>
<details class="card">
  <summary>Document</summary>
  <form method="post" action="rename">
    <input type="hidden" name="id" value="{{.Doc.ID}}">
    <label for="rt">Title</label><input id="rt" name="title" value="{{.Doc.Title}}" maxlength="120" required>
    <div class="actions"><button class="quiet" type="submit">Rename</button><a class="button danger" href="delete?id={{.Doc.ID}}">Delete…</a></div>
  </form>
  <p class="small muted">{{.Doc.KindName}} · {{size .Doc.Size}} · created {{date .Doc.Created}} UTC · changed {{date .Doc.Updated}} UTC</p>
</details>
{{end}}
</main>
</body>
</html>
`))

// exportTmpl is a standalone HTML file of the rendered document, with no
// scripts and nothing fetched from anywhere.
var exportTmpl = template.Must(template.New("export").Parse(head + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: 'self'">
<title>{{.Doc.Title}}</title>
<style>{{.Style}}{{.DocStyle}}
.doc.card { max-width: 46rem; margin: 0 auto; padding: 32px 40px; }
@media (max-width: 800px) { .doc.card { padding: 20px 22px; } }
@media print { html, body { background: #fff; } .wrap { padding: 0; } .doc.card { box-shadow: none; padding: 0; max-width: none; } }
</style>
</head>
<body>
<main class="wrap"><article class="card doc">{{.HTML}}</article></main>
</body>
</html>
`))
