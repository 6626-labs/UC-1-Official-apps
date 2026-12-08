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
	Mode      string
	Base      string
	Host      string
	Err       string
	Values    map[string]string
	Repos     []repoInfo
	Repo      repoInfo
	Ref       string
	Head      string
	Path      string
	Crumbs    []crumb
	Branches  []string
	Tags      []string
	Entries   []treeEntry
	Commits   []commitInfo
	Commit    *commitInfo
	Body      string
	Parents   []string
	Diff      []diffLine
	Truncated bool
	Lines     []string
	Binary    bool
	Size      int
	Text      string
	Page      int
	More      bool
}

func (page) Style() template.CSS { return web.Style }

// CloneURL is the address the git client uses through the platform proxy.
func (p page) CloneURL() string { return p.Host + p.Base + p.Repo.Name + ".git" }

func render(w http.ResponseWriter, p page) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

func ago(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	d := time.Since(t)
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		return strconv.Itoa(int(d.Minutes())) + " min ago"
	case d < 48*time.Hour:
		return strconv.Itoa(int(d.Hours())) + " h ago"
	case d < 60*24*time.Hour:
		return strconv.Itoa(int(d.Hours()/24)) + " days ago"
	}
	return t.Format("2006-01-02")
}

func size(s string) string {
	n, err := strconv.Atoi(s)
	if err != nil {
		return ""
	}
	switch {
	case n < 1024:
		return strconv.Itoa(n) + " B"
	case n < 1<<20:
		return strconv.Itoa(n/1024) + " KB"
	}
	return strconv.FormatFloat(float64(n)/(1<<20), 'f', 1, 64) + " MB"
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"ago":  ago,
	"size": size,
	"inc":  func(i int) int { return i + 1 },
	"dec":  func(i int) int { return i - 1 },
	"num":  func(i int) int { return i + 1 },
	"itoa": strconv.Itoa,
}).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{if .Repo.Name}}{{.Repo.Name}} · {{end}}Git</title>
<style>{{.Style}}
.repo-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.repo-head h2 { margin: 0; font-size: 19px; }
.files td:first-child { width: 70%; }
.files a { text-decoration: none; }
.icon { display: inline-block; width: 1.2em; color: var(--muted); }
.code { font-family: var(--mono); font-size: 13px; overflow: auto; background: var(--surface); box-shadow: var(--shadow); border-radius: var(--radius-sm); padding: 8px 0; }
.code table td { border: 0; padding: 0 10px; white-space: pre; }
.code td.n { color: var(--muted); text-align: right; user-select: none; width: 1%; }
.diff div { white-space: pre; padding: 0 10px; }
.diff .add { background: color-mix(in srgb, var(--good) 15%, transparent); }
.diff .del { background: color-mix(in srgb, var(--bad) 15%, transparent); }
.diff .hunk { color: var(--accent); }
.diff .meta { color: var(--muted); font-weight: 600; }
.crumbs a { text-decoration: none; }
.commits td.id { font-family: var(--mono); font-size: 13px; width: 1%; white-space: nowrap; }
.commits td.when { color: var(--muted); white-space: nowrap; width: 1%; }
.readme { white-space: pre-wrap; font-family: var(--mono); font-size: 13px; }
select.ref { width: auto; }
</style>
</head>
<body>
{{bar "Git" "./"}}{{barEnd}}
{{if eq .Mode "list"}}<div class="uc-tool"><div class="r">
  <a class="button quiet" href="new#import">{{ico "import"}}Import</a>
  <a class="button" href="new">{{ico "new"}}New repository</a>
</div></div>{{end}}
<main class="wrap">
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}

{{define "repohead"}}
<div class="repo-head"><h2><a href="repo?name={{.Repo.Name}}">{{.Repo.Name}}</a></h2>
<nav class="tabs" style="margin:0">
<a href="tree?name={{.Repo.Name}}&ref={{.Ref}}" {{if or (eq .Mode "tree") (eq .Mode "blob")}}class="on"{{end}}>Files</a>
<a href="log?name={{.Repo.Name}}&ref={{.Ref}}" {{if or (eq .Mode "log") (eq .Mode "commit")}}class="on"{{end}}>History</a>
<a href="settings?name={{.Repo.Name}}" {{if eq .Mode "settings"}}class="on"{{end}}>Settings</a></nav></div>
{{end}}
{{define "crumbs"}}<p class="crumbs"><a href="tree?name={{.Repo.Name}}&ref={{.Ref}}">{{.Repo.Name}}</a>{{$r := .}}{{range .Crumbs}} / <a href="tree?name={{$r.Repo.Name}}&ref={{$r.Ref}}&path={{.Path}}">{{.Name}}</a>{{end}}{{if .Ref}} <span class="tag">{{.Ref}}</span>{{end}}</p>{{end}}
{{define "commits"}}<table class="commits">{{$name := .Repo.Name}}{{range .Commits}}<tr><td class="id"><a href="commit?name={{$name}}&id={{.ID}}">{{.Short}}</a></td><td>{{.Subject}}<div class="muted small">{{.Author}}</div></td><td class="when">{{ago .When}}</td></tr>{{end}}</table>{{end}}

{{if eq .Mode "list"}}
{{if .Repos}}
<section class="card">
  <table>{{range .Repos}}<tr>
    <td>{{if .Importing}}<b>{{.Name}}</b>{{else}}<a href="repo?name={{.Name}}"><b>{{.Name}}</b></a>{{end}}<div class="muted small">{{.Description}}</div></td>
    <td class="muted small" style="text-align:right">{{if .Importing}}{{if .Importing.Err}}<span class="err">Import failed: {{.Importing.Err}}</span>{{else}}Importing… <a href="./">refresh</a>{{end}}{{else if .Empty}}empty{{else}}{{ago .Updated}}{{end}}</td>
  </tr>{{end}}</table>
</section>
{{else}}
<div class="uc-blank">{{ico "box"}}<p>No repositories here yet.</p><div class="actions"><a class="button" href="new">New repository</a><a class="button quiet" href="new#import">Import</a></div></div>
{{end}}

{{else if eq .Mode "new"}}
<section class="card"><h2>New repository</h2>
<form method="post" action="new">
  <div class="grid2"><div><label for="n">Name</label><input id="n" name="name" value="{{index .Values "name"}}" pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" required autofocus></div>
  <div><label for="b">Default branch</label><input id="b" name="branch" value="main"></div></div>
  <label for="d">Description</label><input id="d" name="description" value="{{index .Values "description"}}">
  <div class="actions"><button type="submit">Create</button><a href="./">Cancel</a></div>
</form></section>
<section class="card" id="import"><h2>Import a public repository</h2>
<form method="post" action="import">
  <label for="u">URL</label><input id="u" name="url" value="{{index .Values "url"}}" placeholder="https://github.com/owner/project.git" required>
  <label for="in">Name on the UC-1 (optional)</label><input id="in" name="name" value="{{index .Values "iname"}}">
  <p class="muted small">The UC-1 downloads the repository over its own Internet connection and keeps a standalone copy.</p>
  <div class="actions"><button type="submit">Import</button></div>
</form></section>

{{else if eq .Mode "repo"}}
{{template "repohead" .}}
{{if .Repo.Description}}<p class="muted">{{.Repo.Description}}</p>{{end}}
{{if .Repo.Empty}}
<section class="card"><h2>This repository is empty</h2>
<p>Push an existing project to it:</p>
<pre>git remote add uc1 {{.CloneURL}}
git push uc1 --all</pre>
</section>
{{else}}
<div class="row">
<form method="get" action="repo"><input type="hidden" name="name" value="{{.Repo.Name}}">
<select class="ref" name="ref" aria-label="Branch or tag">{{$ref := .Ref}}{{range .Branches}}<option {{if eq . $ref}}selected{{end}}>{{.}}</option>{{end}}{{range .Tags}}<option {{if eq . $ref}}selected{{end}}>{{.}}</option>{{end}}</select> <button class="quiet" type="submit">Switch</button></form>
<a class="button quiet" href="archive?name={{.Repo.Name}}&ref={{.Ref}}">Download ZIP</a>
</div>
<section class="card files"><table>{{$r := .}}{{range .Entries}}<tr>
  <td><span class="icon">{{if eq .Type "tree"}}▸{{else}}·{{end}}</span>{{if eq .Type "tree"}}<a href="tree?name={{$r.Repo.Name}}&ref={{$r.Ref}}&path={{.Path}}">{{.Name}}/</a>{{else if eq .Type "blob"}}<a href="blob?name={{$r.Repo.Name}}&ref={{$r.Ref}}&path={{.Path}}">{{.Name}}</a>{{else}}{{.Name}} <span class="tag">submodule</span>{{end}}</td>
  <td class="muted small" style="text-align:right">{{if eq .Type "blob"}}{{size .Size}}{{end}}</td></tr>{{end}}</table></section>
<section class="card"><div class="row"><h2>Recent commits</h2><a href="log?name={{.Repo.Name}}&ref={{.Ref}}">All history</a></div>{{template "commits" .}}</section>
{{if .Text}}<section class="card"><h2>{{.Path}}</h2><div class="readme">{{.Text}}</div></section>{{end}}
{{end}}
<details class="card"><summary>Clone and push from a terminal</summary>
<p>Address: <code>{{.CloneURL}}</code></p>
<p class="small">The platform login protects this address. Until the platform offers access tokens, pass your dashboard session cookie to git (copy <code>platform_session</code> from your browser's developer tools; it expires when you log out):</p>
<pre>git -c http.extraHeader="Cookie: platform_session=PASTE_VALUE" clone {{.CloneURL}}</pre>
<p class="muted small">Pushes larger than 8 MB are refused by the platform proxy today. Push large histories in smaller steps.</p>
</details>

{{else if eq .Mode "tree"}}
{{template "repohead" .}}{{template "crumbs" .}}
<section class="card files"><table>{{$r := .}}{{range .Entries}}<tr>
  <td><span class="icon">{{if eq .Type "tree"}}▸{{else}}·{{end}}</span>{{if eq .Type "tree"}}<a href="tree?name={{$r.Repo.Name}}&ref={{$r.Ref}}&path={{.Path}}">{{.Name}}/</a>{{else if eq .Type "blob"}}<a href="blob?name={{$r.Repo.Name}}&ref={{$r.Ref}}&path={{.Path}}">{{.Name}}</a>{{else}}{{.Name}} <span class="tag">submodule</span>{{end}}</td>
  <td class="muted small" style="text-align:right">{{if eq .Type "blob"}}{{size .Size}}{{end}}</td></tr>{{end}}</table></section>

{{else if eq .Mode "blob"}}
{{template "repohead" .}}{{template "crumbs" .}}
<div class="actions"><a class="button quiet" href="raw?name={{.Repo.Name}}&ref={{.Ref}}&path={{.Path}}">Download</a><a class="button quiet" href="log?name={{.Repo.Name}}&ref={{.Ref}}&path={{.Path}}">History of this file</a><span class="muted small">{{size (itoa .Size)}}</span></div>
{{if .Lines}}<div class="code" style="margin-top:12px"><table>{{range $i, $l := .Lines}}<tr><td class="n">{{num $i}}</td><td>{{$l}}</td></tr>{{end}}</table></div>
{{else if .Binary}}<p class="muted">Binary file. Download it to open.</p>
{{else}}<p class="muted">This file is too large to show. Download it to open.</p>{{end}}

{{else if eq .Mode "log"}}
{{template "repohead" .}}
{{if .Path}}<p class="muted">History of <code>{{.Path}}</code></p>{{end}}
<section class="card">{{if not .Commits}}<p class="muted">No commits.</p>{{end}}{{template "commits" .}}</section>
<div class="actions">{{if gt .Page 0}}<a href="log?name={{.Repo.Name}}&ref={{.Ref}}&path={{.Path}}&page={{dec .Page}}">Newer</a>{{end}}{{if .More}}<a href="log?name={{.Repo.Name}}&ref={{.Ref}}&path={{.Path}}&page={{inc .Page}}">Older</a>{{end}}</div>

{{else if eq .Mode "commit"}}
{{template "repohead" .}}
{{with .Commit}}<section class="card"><h2>{{.Subject}}</h2>
<p class="muted small">{{.Author}} &lt;{{.Email}}&gt; · {{.When.Format "2006-01-02 15:04"}} · <code>{{.ID}}</code></p>{{end}}
{{if .Body}}<pre>{{.Body}}</pre>{{end}}
{{$name := .Repo.Name}}{{range .Parents}}<span class="small">parent <a href="commit?name={{$name}}&id={{.}}"><code>{{slice . 0 10}}</code></a></span> {{end}}
<p><a href="tree?name={{.Repo.Name}}&ref={{.Commit.ID}}">Browse files at this commit</a></p></section>
<div class="code diff">{{range .Diff}}<div class="{{.Class}}">{{.Text}}</div>{{end}}</div>
{{if .Truncated}}<p class="muted">The change is too large to show in full.</p>{{end}}

{{else if eq .Mode "settings"}}
{{template "repohead" .}}
<section class="card"><h2>Settings</h2>
<form method="post" action="settings"><input type="hidden" name="name" value="{{.Repo.Name}}">
  <label for="d">Description</label><input id="d" name="description" value="{{.Repo.Description}}">
  {{if .Branches}}<label for="h">Default branch</label><select id="h" name="head">{{$h := .Head}}{{range .Branches}}<option {{if eq . $h}}selected{{end}}>{{.}}</option>{{end}}</select>{{end}}
  <div class="actions"><button type="submit">Save</button></div>
</form></section>
<details class="card"><summary>Delete repository</summary>
<p>This removes the repository and its whole history from the UC-1. It cannot be undone.</p>
<form method="post" action="delete"><input type="hidden" name="name" value="{{.Repo.Name}}">
<label for="c">Type <b>{{.Repo.Name}}</b> to confirm</label><input id="c" name="confirm" autocomplete="off">
<div class="actions"><button class="danger" type="submit">Delete</button></div></form>
</details>
{{end}}
</main>
</body>
</html>
`))
