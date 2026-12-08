package main

import (
	"html/template"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type crumb struct{ Name, Path string }

type page struct {
	Mode      string // list, search, item, delete, upload, mkdir, error
	Dir       string // current folder, relative
	Crumbs    []crumb
	Entries   []entry
	Truncated bool
	Sort      string
	Desc      bool
	Query     string
	Item      *entry
	Folders   []string
	Count     int
	Value     string
	Notice    string
	Err       string

	Total, Used, Free uint64
}

func (page) Style() template.CSS { return web.Style }

// Percent is the share of the volume in use, for the meter.
func (p page) Percent() int {
	if p.Total == 0 {
		return 0
	}
	return int(p.Used * 100 / p.Total)
}

// SortLink is the link for a column header: the same column flips the
// order, another column starts ascending (newest and largest first for
// date and size).
func (p page) SortLink(col string) string {
	v := url.Values{"sort": {col}}
	if p.Dir != "" {
		v.Set("p", p.Dir)
	}
	if p.Query != "" {
		v.Set("q", p.Query)
	}
	desc := col != "name"
	if col == p.Sort {
		desc = !p.Desc
	}
	if desc {
		v.Set("order", "desc")
	}
	return "./?" + v.Encode()
}

func (p page) Arrow(col string) string {
	if col != p.Sort {
		return ""
	}
	if p.Desc {
		return " ↓"
	}
	return " ↑"
}

func crumbs(segs []string) []crumb {
	out := []crumb{{Name: "Files", Path: ""}}
	for i, s := range segs {
		out = append(out, crumb{Name: s, Path: strings.Join(segs[:i+1], "/")})
	}
	return out
}

// link builds base?p=rel, or base alone for the top folder.
func link(base, rel string) string {
	if rel == "" {
		if base == "" {
			return "./"
		}
		return base
	}
	if base == "" {
		base = "./"
	}
	return base + "?" + url.Values{"p": {rel}}.Encode()
}

func human(n uint64) string {
	const unit = 1024
	if n < unit {
		return strconv.FormatUint(n, 10) + " B"
	}
	div, exp := uint64(unit), 0
	for m := n / unit; m >= unit && exp < 4; m /= unit {
		div *= unit
		exp++
	}
	v := float64(n) / float64(div)
	prec := 1
	if v >= 100 {
		prec = 0
	}
	return strconv.FormatFloat(v, 'f', prec, 64) + " " + string("KMGTP"[exp]) + "B"
}

func render(w http.ResponseWriter, status int, p page) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"link":  link,
	"size":  func(n int64) string { return human(uint64(n)) },
	"bytes": human,
	"date":  func(t time.Time) string { return t.UTC().Format("2006-01-02 15:04") },
	"parent": func(rel string) string {
		if i := strings.LastIndexByte(rel, '/'); i >= 0 {
			return rel[:i]
		}
		return ""
	},
	"folderName": func(rel string) string {
		if rel == "" {
			return "Files (top folder)"
		}
		return rel
	},
}).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Files</title>
<style>{{.Style}}
.crumbs { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; font-size: 17px; font-weight: 600; margin: 0; }
.crumbs a { color: var(--text); }
.crumbs .sep { color: var(--muted); font-weight: 400; }
td.num, th.num { text-align: right; white-space: nowrap; }
td.when { white-space: nowrap; }
td.name { word-break: break-word; }
td.act { text-align: right; white-space: nowrap; }
th a { color: var(--muted); }
.kind { display: inline-block; width: 1.4em; color: var(--muted); }
meter { width: 100%; height: 8px; }
@media (max-width: 640px) { td.when, th.when { display: none; } }
</style>
</head>
<body>
{{bar "Files" "./"}}{{barEnd}}
{{if not (eq .Mode "error")}}<div class="uc-tool">
  <form method="get" action="./" role="search">{{if .Dir}}<input type="hidden" name="p" value="{{.Dir}}">{{end}}<input type="search" name="q" value="{{.Query}}" placeholder="Search by name" aria-label="Search by name"></form>
  <div class="r"><a class="button quiet" href="{{link "upload" .Dir}}">{{ico "import"}}Upload</a><a class="button" href="{{link "mkdir" .Dir}}">{{ico "new"}}New folder</a></div>
</div>{{end}}
<div class="uc-shell">
<nav class="uc-side" aria-label="Places">
  <a href="./" class="on">All files</a>
  {{if .Total}}<div class="end small muted" style="padding:0 10px"><meter min="0" max="100" value="{{.Percent}}" aria-label="Space used">{{.Percent}}%</meter><p>{{bytes .Used}} used of {{bytes .Total}} · {{bytes .Free}} free</p></div>{{end}}
</nav>
<div class="uc-main">
<main class="wrap">
{{define "crumbs"}}<nav class="crumbs" aria-label="Folder">{{range $i, $c := .}}{{if $i}}<span class="sep">/</span>{{end}}<a href="{{link "" $c.Path}}">{{$c.Name}}</a>{{end}}</nav>{{end}}
{{if or (eq .Mode "list") (eq .Mode "search")}}
{{if or .Dir (eq .Mode "search")}}{{template "crumbs" .Crumbs}}{{end}}
{{else if .Crumbs}}{{template "crumbs" .Crumbs}}{{end}}
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
{{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}

{{if or (eq .Mode "list") (eq .Mode "search")}}
{{if and (eq .Mode "list") (not .Entries)}}
<div class="uc-blank">{{ico "box"}}<p>No files here yet.</p><div class="actions"><a class="button" href="{{link "mkdir" .Dir}}">New folder</a><a class="button quiet" href="{{link "upload" .Dir}}">Upload</a></div></div>
{{else}}
<section class="card">
{{if eq .Mode "search"}}<p class="muted small">Results for “{{.Query}}” in this folder and the folders inside it. <a href="{{link "" .Dir}}">Clear search</a></p>{{end}}
{{if not .Entries}}
  <p class="muted">Nothing here has a name containing “{{.Query}}”.</p>
{{else}}
  <table>
  <tr><th><a href="{{.SortLink "name"}}">Name{{.Arrow "name"}}</a></th><th class="num"><a href="{{.SortLink "size"}}">Size{{.Arrow "size"}}</a></th><th class="when"><a href="{{.SortLink "date"}}">Modified (UTC){{.Arrow "date"}}</a></th><th></th></tr>
  {{$search := eq .Mode "search"}}
  {{range .Entries}}<tr>
    {{if .Dir}}<td class="name"><span class="kind" aria-hidden="true">▸</span><a href="{{link "" .Path}}">{{if $search}}{{.Path}}{{else}}{{.Name}}{{end}}</a></td><td class="num muted">Folder</td>
    {{else}}<td class="name"><span class="kind" aria-hidden="true"></span><a href="{{link "download" .Path}}" download>{{if $search}}{{.Path}}{{else}}{{.Name}}{{end}}</a></td><td class="num">{{size .Size}}</td>{{end}}
    <td class="when muted">{{date .Mod}}</td>
    <td class="act"><a class="button quiet" href="{{link "item" .Path}}">Edit</a></td>
  </tr>{{end}}
  </table>
  {{if .Truncated}}<p class="muted small">Only the first {{len .Entries}} are shown. {{if eq .Mode "search"}}Search for something more precise.{{else}}Use search, or split this folder into smaller ones.{{end}}</p>{{end}}
{{end}}
</section>
{{end}}

{{else if eq .Mode "item"}}{{with .Item}}
<section class="card">
  <h2>{{.Name}}</h2>
  <p class="muted small">{{if .Dir}}Folder{{else}}{{size .Size}}{{end}} · modified {{date .Mod}} UTC</p>
  {{if not .Dir}}<div class="actions"><a class="button" href="{{link "download" .Path}}" download>Download</a></div>{{else}}<div class="actions"><a class="button" href="{{link "" .Path}}">Open</a></div>{{end}}
</section>
<section class="card"><h2>Rename</h2>
<form method="post" action="rename"><input type="hidden" name="p" value="{{.Path}}">
  <label for="nn">New name</label><input id="nn" name="name" value="{{.Name}}" maxlength="255" required autocomplete="off">
  <div class="actions"><button type="submit">Rename</button></div>
</form></section>{{end}}
<section class="card"><h2>Move</h2>
{{if .Folders}}<form method="post" action="move"><input type="hidden" name="p" value="{{.Item.Path}}">
  <label for="to">To folder</label><select id="to" name="to">{{range .Folders}}<option value="{{.}}">{{folderName .}}</option>{{end}}</select>
  <div class="actions"><button type="submit">Move</button></div>
</form>{{else}}<p class="muted">There is no other folder to move it to. Make one with New folder.</p>{{end}}
</section>
<section class="card"><h2>Delete</h2>
  <p class="muted small">{{if .Item.Dir}}Deletes the folder and everything in it.{{else}}Deletes the file from the UC-1.{{end}} You will be asked to confirm.</p>
  <div class="actions"><a class="button danger" href="{{link "delete" .Item.Path}}">Delete…</a></div>
</section>
<div class="actions"><a href="{{link "" (parent .Item.Path)}}">Back to the folder</a></div>

{{else if eq .Mode "delete"}}{{with .Item}}
<section class="card"><h2>Delete “{{.Name}}”?</h2>
  <p>{{if .Dir}}This deletes the folder and everything in it ({{$.Count}} {{if eq $.Count 1}}item{{else}}items{{end}}).{{else}}This deletes the file ({{size .Size}}).{{end}} It cannot be undone.</p>
  <form method="post" action="delete"><input type="hidden" name="p" value="{{.Path}}"><input type="hidden" name="confirm" value="yes">
  <div class="actions"><button class="danger" type="submit">Delete</button><a class="button quiet" href="{{link "item" .Path}}">Cancel</a></div></form>
</section>{{end}}

{{else if eq .Mode "upload"}}
<section class="card"><h2>Upload</h2>
<form method="post" action="{{link "upload" .Dir}}" enctype="multipart/form-data">
  <label for="f">Files (up to 8 MB in total per upload)</label><input id="f" type="file" name="files" multiple required>
  <p class="muted small">Files go into this folder. A file with a name that is already here gets a number added; nothing is replaced.</p>
  <div class="actions"><button type="submit">Upload</button><a href="{{link "" .Dir}}">Cancel</a></div>
</form></section>

{{else if eq .Mode "mkdir"}}
<section class="card"><h2>New folder</h2>
<form method="post" action="mkdir"><input type="hidden" name="p" value="{{.Dir}}">
  <label for="n">Name</label><input id="n" name="name" value="{{.Value}}" maxlength="255" required autocomplete="off" autofocus>
  <div class="actions"><button type="submit">Create</button><a href="{{link "" .Dir}}">Cancel</a></div>
</form></section>
{{end}}

</main>
</div>
</div>
</body>
</html>
`))
