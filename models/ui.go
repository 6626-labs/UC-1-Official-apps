package main

import (
	"html/template"
	"net/url"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// extra icons, drawn in the same 16-unit grid as the shared set.
var extraIcons = map[string]string{
	"model":   `<path d="M8 1.8 13.8 5v6L8 14.2 2.2 11V5z"/><path d="M2.2 5 8 8.2 13.8 5M8 8.2v6"/>`,
	"folder":  `<path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"/>`,
	"trash":   `<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"/>`,
	"restore": `<path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 2.5v2.5H6"/>`,
	"grid":    `<path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z"/>`,
	"list":    `<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>`,
	"export":  `<path d="M8 10.5v-8M4.5 6 8 2.5 11.5 6M3 13.5h10"/>`,
	"left":    `<path d="M10 3 5 8l5 5"/>`,
	"right":   `<path d="M6 3l5 5-5 5"/>`,
	"sort":    `<path d="M4.5 2.5v11M2.5 11.5l2 2 2-2M11.5 13.5v-11M9.5 4.5l2-2 2 2"/>`,
	"search":  `<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>`,
	"rotate":  `<path d="M13 8a5 5 0 1 1-1.5-3.5"/><path d="M13 2.5v3h-3"/>`,
	"ruler":   `<path d="M2 11 11 2l3 3-9 9z"/><path d="M5 8l1.5 1.5M7.5 5.5 9 7"/>`,
	"wire":    `<path d="M8 2 13.5 5v6L8 14 2.5 11V5z"/><path d="M8 2v12M2.5 5l11 6M13.5 5l-11 6"/>`,
	"reset":   `<path d="M3 8a5 5 0 1 0 1.5-3.5M3 2.5v3h3"/>`,
	"alert":   `<circle cx="8" cy="8" r="6"/><path d="M8 4.8v4M8 11.2v.2"/>`,
	"check":   `<path d="M3 8.5 6.5 12 13 4.5"/>`,
	"copy":    `<rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 10.5V3.5a1 1 0 0 1 1-1h7"/>`,
}

// ico draws a shared or app icon.
func ico(name string) template.HTML {
	if p, ok := extraIcons[name]; ok {
		return template.HTML(`<svg class="uc-i" viewBox="0 0 16 16" aria-hidden="true">` + p + `</svg>`)
	}
	return web.Icon(name)
}

// Link is the library's own address with one option changed, keeping the
// rest: the search, the folder and the view.
func (v view) Link(key, val string) string {
	q := url.Values{}
	if v.Q != "" {
		q.Set("q", v.Q)
	}
	if v.FolderID != "" {
		q.Set("folder", v.FolderID)
	}
	if v.Sort != "" {
		q.Set("sort", v.Sort)
	}
	if v.Layout == "list" {
		q.Set("view", "list")
	}
	if key != "" {
		if val == "" {
			q.Del(key)
		} else {
			q.Set(key, val)
		}
	}
	if len(q) == 0 {
		return "./"
	}
	return "./?" + q.Encode()
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"ico":      ico,
	"sizeText": sizeText,
}).Parse(pages))

const pages = `
{{define "head"}}<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Model Library</title>
<link rel="icon" href="static/icon.svg" type="image/svg+xml">
<style>{{.Style}}</style>
<link rel="stylesheet" href="static/models.css">
</head>
<body{{if eq .Mode "viewer"}} class="m-app"{{end}}>
{{bar "Model Library" "./"}}{{barEnd}}
{{end}}

{{define "foot"}}
<script src="static/mesh.js" defer></script>
<script src="static/render.js" defer></script>
<script src="static/app.js" defer></script>
</body>
</html>
{{end}}

{{define "side"}}<nav class="uc-side" aria-label="Model Library">
<a href="./"{{if eq .Mode "all"}} class="on"{{end}}>All models<span class="m-count">{{.Live}}</span></a>
{{if .Folders}}<h2>Folders</h2>
{{range .Folders}}<a href="./?folder={{.ID}}"{{if and (eq $.Mode "folder") (eq $.FolderID .ID)}} class="on"{{end}}>{{.Name}}<span class="m-count">{{.Count}}</span></a>
{{end}}{{end}}
<a href="newfolder" class="m-accent">New folder</a>
<div class="end">
<a href="trash"{{if eq .Mode "trash"}} class="on"{{end}}>Recently deleted<span class="m-count">{{.Trash}}</span></a>
<div class="m-meter"><span class="m-bar"><i style="width:{{.UsedPct}}%"></i></span>{{.Used}} used · {{.Free}} free</div>
</div>
</nav>
{{end}}

{{define "toolbar"}}<div class="uc-tool">
<form method="get" action="./" role="search" class="m-search">
{{if .FolderID}}<input type="hidden" name="folder" value="{{.FolderID}}">{{end}}
{{if .Sort}}<input type="hidden" name="sort" value="{{.Sort}}">{{end}}
{{if eq .Layout "list"}}<input type="hidden" name="view" value="list">{{end}}
<input type="search" name="q" value="{{.Q}}" placeholder="Search models" aria-label="Search models">
</form>
<div class="r">
<details class="uc-pop">
<summary class="button quiet">{{ico "sort"}}Sort</summary>
<div class="m-menu-list">
<a href="{{.Link "sort" "name"}}">Name A to Z</a>
<a href="{{.Link "sort" "name-desc"}}">Name Z to A</a>
<a href="{{.Link "sort" "newest"}}">Newest first</a>
<a href="{{.Link "sort" "largest"}}">Largest first</a>
</div>
</details>
<nav class="m-seg" aria-label="View">
<a href="{{.Link "view" "grid"}}"{{if ne .Layout "list"}} class="on"{{end}} aria-label="Grid">{{ico "grid"}}</a>
<a href="{{.Link "view" "list"}}"{{if eq .Layout "list"}} class="on"{{end}} aria-label="List">{{ico "list"}}</a>
</nav>
<button type="button" class="quiet" data-import="{{.FolderID}}">{{ico "import"}}Import</button>
<a class="button" href="newfolder">{{ico "new"}}New folder</a>
</div>
</div>
<form id="sel" method="post" class="m-selbar" action="delete">
<input type="hidden" name="back" value="{{.Back}}">
<span class="m-muted">Select models to act on them.</span>
<div class="m-bar-actions">
<select name="folder" aria-label="Folder">
<option value="">No folder</option>
{{range .Folders}}<option value="{{.ID}}">{{.Name}}</option>{{end}}
</select>
<button class="quiet" formaction="move" type="submit">{{ico "folder"}}Move</button>
<button class="danger" formaction="delete" type="submit">{{ico "trash"}}Delete</button>
</div>
</form>
<p class="m-notice" role="status" data-notice>{{.Notice}}</p>
{{end}}

{{define "tile"}}<div class="m-tile">
<label class="m-pick"><input type="checkbox" form="sel" name="ids" value="{{.ID}}"><span class="m-sr">Select {{.Name}}</span></label>
<a class="m-link" href="view?id={{.ID}}">
{{if .Thumb}}<img class="m-thumb" src="thumb/{{.ID}}" alt="" loading="lazy" width="256" height="256">{{else}}<span class="m-thumb m-ph">{{ico "model"}}<span>{{.Kind}}</span></span>{{end}}
<span class="m-meta"><b>{{.Name}}</b><span>{{if .Dims}}{{.Dims}}{{else}}{{.Kind}} · {{.Size}}{{end}}</span></span>
</a>
</div>{{end}}

{{define "row"}}<div class="m-row">
<label class="m-pick m-pick-row"><input type="checkbox" form="sel" name="ids" value="{{.ID}}"><span class="m-sr">Select {{.Name}}</span></label>
<a class="m-row-link" href="view?id={{.ID}}">
{{if .Thumb}}<img class="m-thumb-s" src="thumb/{{.ID}}" alt="" loading="lazy" width="40" height="40">{{else}}<span class="m-thumb-s m-ph">{{ico "model"}}</span>{{end}}
<b>{{.Name}}</b><span>{{if .Dims}}{{.Dims}}{{else}}Not measured{{end}}</span><span>{{.Kind}} · {{.Size}}</span>
</a>
</div>{{end}}

{{define "empty"}}<div class="uc-blank">{{ico "model"}}<p>{{if eq .Mode "folder"}}No models in this folder yet.{{else if .Q}}No models match “{{.Q}}”.{{else}}No models here yet.{{end}}</p>
{{if and (eq .Mode "all") (not .Q)}}<div class="actions"><a class="button" href="newfolder">{{ico "new"}}New folder</a><button type="button" class="quiet" data-import="">{{ico "import"}}Import</button></div>
<p class="small">Drop .stl or .3mf files here, or choose Import. Files stay on this UC-1.</p>{{end}}
</div>{{end}}

{{define "list"}}{{if eq .Layout "list"}}<div class="m-list">{{range .Cards}}{{template "row" .}}{{end}}</div>{{else}}<div class="m-grid">{{range .Cards}}{{template "tile" .}}{{end}}</div>{{end}}{{end}}

{{define "page-library"}}{{template "head" .}}{{template "toolbar" .}}
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Cards}}{{template "list" .}}{{else}}{{template "empty" .}}{{end}}
</div></div>
<footer class="m-status"><span>{{.Live}} models</span><span class="m-sp"></span><span>Files stay on this UC-1</span></footer>
{{template "foot" .}}{{end}}

{{define "page-trash"}}{{template "head" .}}
<div class="uc-tool"><div class="r"><span class="m-muted small">Deleted models are removed for good after 30 days.</span></div></div>
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Cards}}{{range .Cards}}<div class="m-row">
{{if .Thumb}}<img class="m-thumb-s" src="thumb/{{.ID}}" alt="" loading="lazy" width="40" height="40">{{else}}<span class="m-thumb-s m-ph">{{ico "model"}}</span>{{end}}
<span class="m-row-text"><b>{{.Name}}</b><span>{{.Kind}} · {{.Size}} · {{.DaysLeft}} days left</span></span>
<div class="m-rowact">
<form method="post" action="restore" class="m-inline"><input type="hidden" name="ids" value="{{.ID}}"><button class="quiet" type="submit">{{ico "restore"}}Restore</button></form>
<form method="post" action="purge" class="m-inline" data-confirm="Delete this model for good? This cannot be undone."><input type="hidden" name="ids" value="{{.ID}}"><button class="danger" type="submit">{{ico "trash"}}Delete now</button></form>
</div></div>{{end}}
{{else}}<div class="uc-blank">{{ico "trash"}}<p>Nothing in Recently deleted.</p></div>{{end}}
</div></div>
<footer class="m-status"><span>{{.Trash}} in Recently deleted</span></footer>
{{template "foot" .}}{{end}}

{{define "page-newfolder"}}{{template "head" .}}
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
<section class="card uc-gate"><p class="m-muted">Folders group models without copying them. A model is in one folder at a time.</p>
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
<form method="post" action="folders"><label for="name">Folder name</label><input id="name" name="name" autofocus required maxlength="80">
<div class="actions"><button type="submit">{{ico "new"}}Create folder</button><a class="button quiet" href="./">Cancel</a></div></form>
{{if .Folders}}<form method="post" action="folders/delete" class="m-folder-delete"><label for="folder">Delete a folder</label>
<select id="folder" name="folder">{{range .Folders}}<option value="{{.ID}}">{{.Name}}</option>{{end}}</select>
<div class="actions"><button class="danger" type="submit">Delete folder</button><span class="m-muted small">Its models stay in the library.</span></div></form>{{end}}
</section>
</div></div>{{template "foot" .}}{{end}}

{{define "page-viewer"}}{{template "head" .}}
<div class="uc-tool m-edrow">
<a class="button quiet" href="./">{{ico "left"}}Library</a>
<form method="post" action="rename" class="m-name">
<input type="hidden" name="id" value="{{.ID}}">
<input name="name" value="{{.Name}}" maxlength="200" aria-label="Model name">
</form>
<details class="uc-pop m-menu">
<summary>View</summary>
<div class="m-menu-list">
<button type="button" class="m-item" data-action="reset">Reset view</button>
<button type="button" class="m-item" data-action="wire" aria-pressed="false">Wireframe</button>
</div>
</details>
<button type="button" class="m-menu" data-open-tab="measure" data-tool="measure">Measure</button>
<button type="button" class="m-menu" data-open-tab="check">Check</button>
<span class="uc-spacer"></span>
<span class="small m-muted" id="saved" role="status">Checking…</span>
<details class="uc-pop m-cmd">
<summary class="button quiet">Search commands</summary>
<div>
<input type="search" id="cmd-q" placeholder="Search commands" aria-label="Search commands">
<div class="m-menu-list" id="cmd-list">
<button type="button" class="m-item" data-run="[data-action=reset]">Reset view</button>
<button type="button" class="m-item" data-run="[data-action=wire]">Wireframe</button>
<button type="button" class="m-item" data-run="[data-tool=measure]">Measure two points</button>
<button type="button" class="m-item" data-run="[data-open-tab=check]">Check for printing</button>
<button type="button" class="m-item" data-run="[data-tab=info]">Show model info</button>
<button type="button" class="m-item" data-run="#export">Export report</button>
</div>
</div>
</details>
<button type="button" id="export">{{ico "export"}}Export</button>
</div>
<p class="m-notice" role="status">{{.Notice}}</p>
<div class="m-edwork" id="model" data-id="{{.ID}}" data-name="{{.Name}}" data-kind="{{.Kind}}" data-info="{{.InfoJSON}}">
<nav class="m-rail" aria-label="Tools">
<button type="button" class="on" data-action="rotate" title="Rotate: drag to turn">{{ico "rotate"}}</button>
<button type="button" data-tool="measure" title="Measure: click two points">{{ico "ruler"}}</button>
<span class="m-sep"></span>
<button type="button" data-action="wire" title="Wireframe">{{ico "wire"}}</button>
<button type="button" data-action="reset" title="Reset view">{{ico "reset"}}</button>
</nav>
<div class="m-stage" id="stage">
<canvas id="view" aria-label="3D view of {{.Name}}"></canvas>
<svg class="m-overlay" id="overlay" aria-hidden="true"></svg>
<div class="m-hud"><span id="hint">Drag to turn. Scroll to zoom.</span><span>Units: mm</span></div>
<p class="m-fail" id="fail" role="alert" hidden></p>
</div>
<aside class="m-right">
<nav class="tabs" aria-label="Panels">
<a href="#info" class="on" data-tab="info">Info</a>
<a href="#check" data-tab="check">Check</a>
<a href="#measure" data-tab="measure">Measure</a>
</nav>
<section class="m-panel" data-panel="info">
<h3>Size</h3>
<div class="m-row-kv"><span>Bounding box</span><b id="i-size">{{if .Info}}{{sizeText .Info.Size}}{{else}}—{{end}}</b></div>
<h3>Material use</h3>
<div class="m-row-kv"><span>Volume</span><b id="i-volume">{{if .Info}}{{.VolumeTxt}}{{else}}—{{end}}</b></div>
<div class="m-row-kv"><span>Surface area</span><b id="i-area">{{if .Info}}{{.AreaTxt}}{{else}}—{{end}}</b></div>
<h3>Mesh</h3>
<div class="m-row-kv"><span>Triangles</span><b id="i-tri">{{if .Info}}{{.Info.Triangles}}{{else}}—{{end}}</b></div>
<div class="m-row-kv"><span>Vertices</span><b id="i-vert">{{if .Info}}{{.Info.Vertices}}{{else}}—{{end}}</b></div>
<div class="m-row-kv"><span>Format</span><b id="i-format">{{if .Info}}{{.Info.Format}}{{else}}{{.Kind}}{{end}}</b></div>
<div class="m-row-kv"><span>Units</span><b id="i-units">{{if and .Info .Info.UnitsFromFile}}mm (from file){{else}}mm (assumed){{end}}</b></div>
<div class="m-row-kv"><span>File size</span><b>{{.FileSize}}</b></div>
{{if .Folder}}<div class="m-row-kv"><span>Folder</span><b>{{.Folder}}</b></div>{{end}}
</section>
<section class="m-panel" data-panel="check" hidden>
<h3>Printing</h3>
<label for="bed">Printer bed</label>
<select id="bed" name="bed">
<option value="mk4">Prusa MK4 (250 × 210 × 220 mm)</option>
<option value="ender3">Creality Ender 3 (220 × 220 × 250 mm)</option>
<option value="a1">Bambu Lab A1 (256 × 256 × 256 mm)</option>
</select>
<ul class="m-checks" id="checks"><li class="m-check">Checking the model…</li></ul>
</section>
<section class="m-panel" data-panel="measure" hidden>
<h3>Last measurement</h3>
<div class="m-row-kv"><span>Distance</span><b id="last">—</b></div>
<div class="m-row-kv"><span>Along X · Y · Z</span><b id="last-axes">—</b></div>
<h3>All measurements</h3>
<ol class="m-measures" id="measures"></ol>
<div class="actions">
<button type="button" class="quiet" id="copy">{{ico "copy"}}Copy values</button>
<button type="button" class="quiet" id="clear">Clear measurements</button>
</div>
<p class="small m-muted">Measurements are not saved with the model. Export the report to keep them.</p>
</section>
</aside>
</div>
<footer class="m-status"><span id="st-format">{{.Kind}}</span><span id="st-size">{{if .Info}}{{sizeText .Info.Size}}{{end}}</span><span class="m-sp"></span><span>Checked on this computer</span></footer>
{{template "foot" .}}{{end}}
`
