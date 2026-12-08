package main

import (
	"html/template"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type page struct {
	Mode   string // list, pad, delete
	Status int
	Err    string
	Notice string
	Query  string
	Hits   []hit
	Total  int
	Pad    *meta
	Text   string
	Counts counts
}

func (page) Style() template.CSS { return web.Style }

func render(w http.ResponseWriter, p page) {
	// The page loads the app's own small script (static/notepad.js) for
	// Ctrl+S and live counts; everything works without it.
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if p.Status != 0 {
		w.WriteHeader(p.Status)
	}
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

func plural(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return strconv.Itoa(n) + " " + many
}

func size(n int) string {
	switch {
	case n < 1000:
		return plural(n, "byte", "bytes")
	case n < 1000*1000:
		return strconv.FormatFloat(float64(n)/1000, 'f', 1, 64) + " kB"
	}
	return strconv.FormatFloat(float64(n)/1000/1000, 'f', 1, 64) + " MB"
}

func when(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format("2006-01-02 15:04") + " UTC"
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"plural": plural, "size": size, "when": when,
}).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{if and .Pad .Pad.ID}}{{.Pad.Title}} · {{end}}Notepad</title>
<style>{{.Style}}
.pads { list-style: none; padding: 0; margin: 0; }
.pads li { padding: 12px 0; border-top: 1px solid var(--separator); }
.pads li:first-child { border-top: 0; padding-top: 0; }
.pads li:last-child { padding-bottom: 0; }
.pads a.name { font-weight: 600; }
.pads .line { margin: 4px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.editor textarea { min-height: 60vh; line-height: 1.5; }
.editor input.title { font-size: 17px; font-weight: 600; }
.back { display: inline-block; margin: 0 0 4px; font-size: 13px; }
</style>
<script src="static/notepad.js" defer></script>
</head>
<body>
{{bar "Notepad" "./"}}{{barEnd}}
{{if eq .Mode "list"}}<div class="uc-tool">
  <form method="get" action="./" role="search"><input type="search" name="q" value="{{.Query}}" placeholder="Search pads" aria-label="Search pads"></form>
  <div class="r">
    <details class="uc-pop"><summary class="button quiet">{{ico "import"}}Upload</summary><div>
    <form method="post" action="upload" enctype="multipart/form-data">
      <label for="file">Text file (up to 1 MB)</label><input id="file" type="file" name="file" accept=".txt,text/plain" required>
      <div class="actions"><button type="submit">Upload</button></div>
    </form></div></details>
    <a class="button" href="pad">{{ico "new"}}New pad</a>
  </div>
</div>{{end}}
<main class="wrap">
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
{{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}

{{if eq .Mode "list"}}
{{if or .Hits .Query}}<section class="card">
  {{if .Query}}<p class="muted small">{{plural (len .Hits) "pad matches" "pads match"}} “{{.Query}}”. <a href="./">Show all</a></p>{{end}}
  {{if .Hits}}
  <ul class="pads">
  {{range .Hits}}<li>
    <a class="name" href="pad?id={{.ID}}">{{.Title}}</a>
    <div class="muted small">{{when .Updated}} · {{size .Size}}</div>
    {{if .Line}}<p class="line small mono">{{.Line}}</p>{{end}}
  </li>{{end}}
  </ul>
  {{else}}<p class="muted">Nothing found. Try another word.</p>{{end}}
</section>
{{else}}
<div class="uc-blank">{{ico "box"}}<p>No pads here yet.</p><div class="actions"><a class="button" href="pad">New pad</a></div></div>
{{end}}

{{else if eq .Mode "pad"}}{{with .Pad}}
<a class="back" href="./">All pads</a>
<form class="card editor" id="editor" method="post" action="save">
  <input type="hidden" name="id" value="{{.ID}}">
  <label for="title">Title</label>
  <input id="title" class="title" name="title" value="{{if .ID}}{{.Title}}{{end}}" maxlength="200" placeholder="Untitled (the first line is used)" autocomplete="off">
  <label for="text">Text</label>
  {{/* The newline after the tag is dropped by the HTML parser, so a pad
       that starts with a blank line keeps it. */}}
  <textarea id="text" name="text" rows="24" spellcheck="false" {{if .Mono}}class="mono"{{end}} {{if not .ID}}autofocus{{end}}>
{{$.Text}}</textarea>
  <div class="row">
    <span class="muted small" id="counts" aria-live="polite">{{plural $.Counts.Words "word" "words"}} · {{plural $.Counts.Chars "character" "characters"}} · {{plural $.Counts.Lines "line" "lines"}}</span>
    <label class="inline"><input type="checkbox" name="mono" value="yes" id="mono" {{if .Mono}}checked{{end}}> Monospace</label>
  </div>
  <div class="actions">
    <button type="submit">Save</button>
    {{if .ID}}<a class="button quiet" href="download?id={{.ID}}">Download .txt</a>
    <a class="button quiet" href="delete?id={{.ID}}">Delete</a>{{end}}
    <span class="muted small">{{if .ID}}Changed {{when .Updated}}{{else}}Not saved yet{{end}}</span>
  </div>
</form>
{{end}}

{{else if eq .Mode "delete"}}{{with .Pad}}
<section class="card">
  <h2>Delete “{{.Title}}”?</h2>
  <p>This cannot be undone. Download the pad first if you may need it again.</p>
  <form method="post" action="delete"><input type="hidden" name="id" value="{{.ID}}">
  <div class="actions"><button class="danger" type="submit">Delete</button><a href="pad?id={{.ID}}">Cancel</a></div>
  </form>
</section>
{{end}}{{end}}
</main>
</body>
</html>
`))
