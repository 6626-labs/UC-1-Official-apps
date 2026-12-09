package main

import (
	"html/template"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// extra icons, drawn in the same 16-unit grid as the shared set.
var extraIcons = map[string]string{
	"photo":   `<path d="M2.5 3.5h11v9h-11zM2.5 10.5l3.2-3 2.8 2.6 1.8-1.6 3.2 3"/><circle cx="5.5" cy="6.2" r="1"/>`,
	"heart":   `<path d="M8 13.2 2.9 8.2A2.8 2.8 0 0 1 8 4.6a2.8 2.8 0 0 1 5.1 3.6z"/>`,
	"info":    `<circle cx="8" cy="8" r="5.8"/><path d="M8 7.2v3.6"/><circle cx="8" cy="5.2" r=".5"/>`,
	"left":    `<path d="M10 3 5 8l5 5"/>`,
	"right":   `<path d="M6 3l5 5-5 5"/>`,
	"trash":   `<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"/>`,
	"restore": `<path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 2.5v2.5H6"/>`,
	"grid":    `<path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z"/>`,
	"list":    `<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>`,
	"export":  `<path d="M8 10.5v-8M4.5 6 8 2.5 11.5 6M3 13.5h10"/>`,
	"folder":  `<path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"/>`,
}

// ico draws a shared or app icon.
func ico(name string) template.HTML {
	if p, ok := extraIcons[name]; ok {
		return template.HTML(`<svg class="uc-i" viewBox="0 0 16 16" aria-hidden="true">` + p + `</svg>`)
	}
	return web.Icon(name)
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"ico": ico,
}).Parse(pages))

const pages = `
{{define "head"}}<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Photos</title>
<link rel="icon" href="static/icon.svg" type="image/svg+xml">
<style>{{.Style}}</style>
<link rel="stylesheet" href="static/photos.css">
</head>
<body>
{{bar "Photos" "./"}}{{barEnd}}
{{end}}

{{define "foot"}}
<script src="static/photos.js" defer></script>
</body>
</html>
{{end}}

{{define "side"}}<nav class="uc-side" aria-label="Photos">
<a href="./"{{if eq .Mode "timeline"}} class="on"{{end}}>Timeline<span class="p-count">{{.Items}}</span></a>
<a href="albums"{{if or (eq .Mode "albums") (eq .Mode "album") (eq .Mode "newalbum")}} class="on"{{end}}>Albums<span class="p-count">{{len .Albums}}</span></a>
<a href="favourites"{{if eq .Mode "favourites"}} class="on"{{end}}>Favourites<span class="p-count">{{.Favs}}</span></a>
{{if .Albums}}<h2>Albums</h2>
{{range .Albums}}<a href="albums?id={{.ID}}"{{if and (eq $.Mode "album") (eq $.AlbumID .ID)}} class="on"{{end}}>{{.Name}}<span class="p-count">{{.Count}}</span></a>
{{end}}{{end}}
<a href="newalbum" class="p-accent">New album</a>
<div class="end">
<a href="trash"{{if eq .Mode "trash"}} class="on"{{end}}>Recently deleted<span class="p-count">{{.Trash}}</span></a>
<div class="p-meter"><span class="p-bar"><i style="width:{{.UsedPct}}%"></i></span>{{.Used}} of photos · {{.Free}} free</div>
</div>
</nav>
{{end}}

{{define "toolbar"}}<div class="uc-tool">
<form method="get" action="./" role="search" class="p-search"><input type="search" name="q" value="{{.Q}}" placeholder="Search photos" aria-label="Search photos"></form>
<div class="r">
<button type="button" class="quiet" data-import="folder">{{ico "folder"}}Import</button>
<button type="button" data-import="files">{{ico "new"}}Add photos</button>
</div>
</div>
<form id="sel" method="post" class="p-selbar" action="delete">
<input type="hidden" name="back" value="{{.Back}}">
<span class="p-muted">Select photos to act on them.</span>
<div class="p-bar-actions">
<button class="quiet" formaction="export" formmethod="get" type="submit">{{ico "export"}}Export</button>
{{if .Albums}}<select name="album" aria-label="Album">{{range .Albums}}<option value="{{.ID}}">{{.Name}}</option>{{end}}</select>
<button class="quiet" formaction="album/add" type="submit">Add to album</button>{{end}}
{{if eq .Mode "album"}}<button class="quiet" formaction="album/remove" type="submit">Remove from album</button>{{end}}
{{if eq .Mode "favourites"}}<button class="quiet" formaction="favourite" type="submit">{{ico "heart"}}Unfavourite</button>{{else}}<button class="quiet" formaction="favourite" type="submit">{{ico "heart"}}Favourite</button>{{end}}
<button class="danger" formaction="delete" type="submit">{{ico "trash"}}Delete</button>
</div>
</form>
<p class="p-notice" role="status" data-notice>{{.Notice}}</p>
{{end}}

{{define "tile"}}<div class="p-tile">
<label class="p-pick"><input type="checkbox" form="sel" name="ids" value="{{.ID}}"><span class="p-sr">Select</span></label>
<a class="p-link" href="view?id={{.ID}}" aria-label="{{.Name}}">{{if .Thumb}}<img class="p-t" src="thumb/{{.ID}}" alt="" loading="lazy" width="256" height="256">{{else}}<span class="p-t p-ph">{{ico "photo"}}<span class="p-phname">{{.Name}}</span></span>{{end}}</a>
{{if .Fav}}<span class="p-fav" title="Favourite">{{ico "heart"}}</span>{{end}}
</div>{{end}}

{{define "grid"}}<div class="p-grid">{{range .Cards}}{{template "tile" .}}{{end}}</div>{{end}}

{{define "empty"}}<div class="uc-blank">{{ico "photo"}}<p>{{.Empty}}</p>
{{if eq .Mode "empty"}}<div class="actions"><button type="button" data-import="files">{{ico "new"}}Add photos</button><button type="button" class="quiet" data-import="folder">{{ico "folder"}}Import</button></div>
<p class="small">Drop photos, videos or folders here. Files stay on this UC-1 and are never changed.<br>This UC-1 is not a backup. Keep another copy of anything you cannot lose.</p>{{end}}
</div>{{end}}

{{define "page-empty"}}{{template "head" .}}<div class="uc-shell">{{template "side" .}}<div class="uc-main">{{template "empty" .}}</div></div>
{{template "foot" .}}{{end}}

{{define "page-timeline"}}{{template "head" .}}{{template "toolbar" .}}
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Hint}}<p class="p-muted p-pad">{{.Hint}}</p>{{end}}
{{range .Groups}}<h3 class="p-label p-day">{{.Label}}</h3>
<div class="p-grid">{{range .Cards}}{{template "tile" .}}{{end}}</div>
{{end}}
</div></div>
<div class="p-dropped" hidden></div>
{{template "foot" .}}{{end}}

{{define "page-favourites"}}{{template "head" .}}{{template "toolbar" .}}
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Cards}}{{template "grid" .}}{{else}}{{template "empty" .}}{{end}}
</div></div>{{template "foot" .}}{{end}}

{{define "page-album"}}{{template "head" .}}{{template "toolbar" .}}
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Cards}}{{template "grid" .}}{{else}}{{template "empty" .}}{{end}}
<form method="post" action="album/delete" class="p-album-delete"><input type="hidden" name="album" value="{{.AlbumID}}"><button class="danger" type="submit">Delete album</button><span class="p-muted small">The photos stay in the library.</span></form>
</div></div>{{template "foot" .}}{{end}}

{{define "page-albums"}}{{template "head" .}}
<div class="uc-tool"><div class="r"><a class="button" href="newalbum">{{ico "new"}}New album</a></div></div>
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Albums}}<div class="p-grid p-albums">{{range .Albums}}<a class="p-card" href="albums?id={{.ID}}"><span class="p-t p-ph">{{ico "folder"}}</span><b>{{.Name}}</b><span>{{.Count}} photos</span></a>{{end}}</div>
{{else}}<div class="uc-blank">{{ico "folder"}}<p>{{.Empty}}</p><div class="actions"><a class="button" href="newalbum">{{ico "new"}}New album</a></div><p class="small">An album holds photos without copying them.</p></div>{{end}}
</div></div>{{template "foot" .}}{{end}}

{{define "page-newalbum"}}{{template "head" .}}
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
<section class="card uc-gate"><p class="p-muted">Albums hold photos without copying them. A photo can be in several.</p>
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
<form method="post" action="albums"><label for="name">Album name</label><input id="name" name="name" autofocus required maxlength="200">
<div class="actions"><button type="submit">Create album</button><a class="button quiet" href="./albums">Cancel</a></div></form></section>
</div></div>{{template "foot" .}}{{end}}

{{define "page-trash"}}{{template "head" .}}
<div class="uc-tool"><div class="r"><span class="p-muted small">Deleted photos are removed for good after 30 days.</span></div></div>
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
{{if .Cards}}{{range .Cards}}<div class="p-row">
<div class="p-thumb">{{if .Thumb}}<img class="p-t" src="thumb/{{.ID}}" alt="" loading="lazy" width="72" height="72">{{else}}<span class="p-t p-ph">{{ico "photo"}}</span>{{end}}</div>
<div><b>{{.Name}}</b><span>{{.Meta}} · {{.DaysLeft}} days left</span></div>
<div class="p-rowact">
<form method="post" action="restore" class="p-inline"><input type="hidden" name="ids" value="{{.ID}}"><button class="quiet" type="submit">{{ico "restore"}}Restore</button></form>
<form method="post" action="purge" class="p-inline" data-confirm="Delete this photo for good? This cannot be undone."><input type="hidden" name="ids" value="{{.ID}}"><button class="danger" type="submit">{{ico "trash"}}Delete now</button></form>
</div></div>{{end}}
{{else}}<div class="uc-blank">{{ico "trash"}}<p>{{.Empty}}</p></div>{{end}}
</div></div>{{template "foot" .}}{{end}}

{{define "page-viewer"}}{{template "head" .}}
<div class="uc-tool p-viewtool">
<a class="quiet button" href="./">{{ico "left"}}Timeline</a>
<span class="p-vname">{{.Item.Name}}</span>
<span class="uc-spacer"></span>
<span class="p-muted small">{{.Item.Taken}}</span>
<form method="post" action="favourite" class="p-inline"><input type="hidden" name="id" value="{{.Item.ID}}"><input type="hidden" name="back" value="view?id={{.Item.ID}}"><button class="p-ib" type="submit" aria-label="{{if .Item.Favourite}}Remove from favourites{{else}}Add to favourites{{end}}" title="Favourite">{{ico "heart"}}</button></form>
<a class="p-ib button" href="details?id={{.Item.ID}}" aria-label="Details" title="Details">{{ico "info"}}</a>
<a class="button" href="export?ids={{.Item.ID}}">{{ico "export"}}Export</a>
</div>
<div class="uc-main p-viewmain">
<div class="p-stage">
{{if .Prev}}<a class="p-nav l" href="{{.Prev}}" aria-label="Previous photo" title="Previous">{{ico "left"}}</a>{{end}}
{{if and .Item.Playable .Item.Video}}<video class="p-big" controls preload="metadata" src="media/{{.Item.ID}}"></video>
{{else if and .Item.Playable (not .Item.Video)}}<img class="p-big" src="media/{{.Item.ID}}" alt="{{.Item.Name}}">
{{else}}<div class="p-big p-placeholder">{{ico "photo"}}<p>This photo cannot be shown on this computer yet.</p><p class="small">It is kept unchanged. Export it to open it in another app.</p></div>{{end}}
{{if .Next}}<a class="p-nav r" href="{{.Next}}" aria-label="Next photo" title="Next">{{ico "right"}}</a>{{end}}
</div>
<div class="p-status"><span>{{.Pos}} of {{.Total}}</span>{{if .Item.Camera}}<span>{{.Item.Camera}}</span>{{end}}<span>{{.Item.Size}}</span>{{if .Item.Albums}}<span>{{.Item.Albums}}</span>{{end}}{{if .Item.Tags}}<span>{{.Item.Tags}}</span>{{end}}</div>
</div>
{{template "foot" .}}{{end}}

{{define "page-details"}}{{template "head" .}}
<div class="uc-tool"><a class="quiet button" href="view?id={{.Item.ID}}">{{ico "left"}}Photo</a></div>
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
<section class="card uc-gate" style="max-width:560px">
<form method="post" action="details">
<input type="hidden" name="id" value="{{.Item.ID}}">
<label for="caption">Caption</label><input id="caption" name="caption" value="{{.Item.Caption}}" maxlength="500">
<label for="tags">Tags</label><input id="tags" name="tags" value="{{.Item.Tags}}" placeholder="Separate tags with commas">
<dl class="p-kv"><dt>File name</dt><dd>{{.Item.Name}}</dd><dt>Date taken</dt><dd>{{.Item.Taken}}</dd>
<dt>Camera</dt><dd>{{if .Item.Camera}}{{.Item.Camera}}{{else}}Not recorded{{end}}</dd><dt>Size</dt><dd>{{.Item.Size}}</dd>
<dt>Albums</dt><dd>{{if .Item.Albums}}{{.Item.Albums}}{{else}}None{{end}}</dd></dl>
<p class="small p-muted">Captions and tags are kept in this UC-1's library. The file itself is not changed.</p>
<div class="actions"><button type="submit">Save</button><a class="button quiet" href="view?id={{.Item.ID}}">Cancel</a></div>
</form></section>
</div></div>{{template "foot" .}}{{end}}

{{define "page-export"}}{{template "head" .}}
<div class="uc-tool"><a class="quiet button" href="./">{{ico "left"}}Timeline</a></div>
<div class="uc-shell">{{template "side" .}}<div class="uc-main">
<section class="card uc-gate" style="max-width:560px">
<h2>Export {{.Count}} {{if eq .Count 1}}photo{{else}}photos{{end}}</h2>
<p class="small p-muted">Exported copies are new files. Your originals are not changed.</p>
<form method="post" action="export">
{{range .Ids}}<input type="hidden" name="ids" value="{{.}}">{{end}}
<p class="small">The copies are one ZIP file.</p>
{{if .Strippable}}<label class="p-check"><input type="checkbox" name="strip"><span>Remove location and other details from the copies. JPEG and PNG only; other types are copied as they are.</span></label>{{end}}
<div class="actions"><button type="submit">{{ico "export"}}Export</button><a class="button quiet" href="./">Cancel</a>{{if .Item}}<a class="button quiet" href="download/{{.Item.ID}}">Download original</a>{{end}}</div>
</form></section>
</div></div>{{template "foot" .}}{{end}}
`
