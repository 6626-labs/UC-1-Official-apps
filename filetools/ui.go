package main

import (
	_ "embed"
	"html/template"
	"log"
	"net/http"
	"strconv"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static/redact.js
var redactJS []byte

func serveJS(w http.ResponseWriter, _ *http.Request) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	_, _ = w.Write(redactJS)
}

type view struct {
	Mode          string
	Title         string
	Err           string
	Results       []fileResult
	Zip           string
	ZipName       string
	Hashes        []hashRow
	Expected      string
	ExpectedFound bool
	Download      string
	FileName      string
	Size          int
	SHA           string
	Session       *redactSession
	PageNums      []int
}

func (view) Style() template.CSS { return web.Style }

func (v view) Tab() string {
	switch v.Mode {
	case "edit":
		return "redact"
	case "done":
		return "pdf"
	}
	return v.Mode
}

func render(w http.ResponseWriter, v view) {
	csp := web.NoScript
	if v.Mode == "edit" {
		csp = web.SelfScript
	}
	web.Headers(w, csp)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.Execute(w, v); err != nil {
		log.Printf("render: %v", err)
	}
}

func humanSize(n int) string {
	switch {
	case n < 1024:
		return strconv.Itoa(n) + " B"
	case n < 1<<20:
		return strconv.Itoa(n/1024) + " KB"
	}
	return strconv.FormatFloat(float64(n)/(1<<20), 'f', 1, 64) + " MB"
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"size":   humanSize,
	"size64": func(n int64) string { return humanSize(int(n)) },
}).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>File Tools</title>
<style>{{.Style}}
.tools { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 12px; }
.tools a.card { display: block; text-decoration: none; color: var(--muted); margin: 0; font-size: 14px; transition: box-shadow 0.15s ease, transform 0.15s ease; }
.tools a.card:hover { box-shadow: var(--shadow-pop); transform: translateY(-1px); }
.tools h2 { color: var(--text); }
.risk { color: var(--bad); font-weight: 650; }
.hashes td { font-family: var(--mono); font-size: 12px; word-break: break-all; }
.hashes td.match { background: color-mix(in srgb, var(--good) 20%, transparent); }
.pages { display: flex; flex-direction: column; gap: 16px; align-items: center; }
.pg { position: relative; display: inline-block; box-shadow: 0 1px 6px rgba(0,0,0,.25); cursor: crosshair; user-select: none; max-width: 100%; }
.pg img { display: block; max-width: 100%; height: auto; -webkit-user-drag: none; }
.pg .n { position: absolute; top: -20px; left: 0; font-size: 12px; color: var(--muted); }
.box { position: absolute; background: #000; outline: 2px solid var(--bad); cursor: pointer; }
.box.found { background: rgba(0,0,0,.85); outline-color: var(--accent); }
.bar { position: sticky; top: 60px; z-index: 5; background: var(--surface); box-shadow: var(--shadow-pop); border-radius: var(--radius); padding: 10px 14px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 16px; }
.bar input { width: auto; flex: 1; min-width: 10rem; }
.bar select { width: auto; }
</style>
{{if eq .Mode "edit"}}<script src="../static/redact.js" defer></script>{{end}}
</head>
<body>
{{if eq .Mode "edit"}}{{bar "File Tools" "../"}}{{else}}{{bar "File Tools" "./"}}{{end}}{{barEnd}}
<main class="wrap{{if eq .Mode "edit"}} wide{{end}}">
{{if ne .Mode "edit"}}<nav class="tabs">
  <a href="inspect" {{if eq .Tab "inspect"}}class="on"{{end}}>Inspect</a>
  <a href="scrub" {{if eq .Tab "scrub"}}class="on"{{end}}>Remove metadata</a>
  <a href="redact" {{if eq .Tab "redact"}}class="on"{{end}}>Redact</a>
  <a href="hash" {{if eq .Tab "hash"}}class="on"{{end}}>Hash</a>
  <a href="pdf" {{if eq .Tab "pdf"}}class="on"{{end}}>PDF</a>
</nav>{{end}}
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}

{{define "upload"}}<label for="file">Files (up to 8 MB in total)</label><input id="file" type="file" name="file" multiple required>{{end}}
{{define "findings"}}{{if .}}<table><tr><th>What</th><th>Found</th></tr>{{range .}}<tr><td>{{if .Risk}}<span class="risk">{{.Key}}</span>{{else}}{{.Key}}{{end}}<div class="muted small">{{.Group}}</div></td><td>{{.Value}}</td></tr>{{end}}</table>{{end}}{{end}}

{{if eq .Mode "home"}}
<p class="muted">Work on sensitive files without them touching this computer's disk. Files are processed on the UC-1 and never stored there.</p>
<div class="tools">
  <a class="card" href="inspect"><h2>Inspect</h2>See what a file gives away: names, places, devices, software, dates and hidden history.</a>
  <a class="card" href="scrub"><h2>Remove metadata</h2>Strip that information from photos, videos, PDFs and Office documents, then check the result.</a>
  <a class="card" href="redact"><h2>Redact</h2>Black out text and areas in PDFs and pictures for real: the result keeps nothing under the boxes.</a>
  <a class="card" href="hash"><h2>Hash</h2>Fingerprint files (SHA-256 and others) to prove later that they were not changed.</a>
  <a class="card" href="pdf"><h2>PDF</h2>Combine PDFs, take out pages, turn pictures into a PDF, or flatten a PDF.</a>
</div>
<p class="muted small">Supported: JPEG, PNG, WebP, GIF, PDF, Word, Excel, PowerPoint, OpenDocument, MP4 and MOV. Not yet: HEIC photos.</p>

{{else if eq .Mode "inspect"}}
<section class="card"><h2>Inspect files</h2>
<form method="post" action="inspect" enctype="multipart/form-data">{{template "upload"}}
<div class="actions"><button type="submit">Inspect</button></div></form></section>
{{range .Results}}<section class="card">
  <div class="row"><h2>{{.Name}}</h2><span class="muted small">{{.Kind}} · {{size .Size}}</span></div>
  {{if .Err}}<p class="err">{{.Err}}</p>{{else}}
  {{if .Risky}}<p><b class="risk">{{.Risky}} item(s) could identify a person, place or device.</b> <a href="scrub">Remove metadata</a></p>{{else}}<p class="ok">Nothing identifying was found in the metadata.</p>{{end}}
  {{template "findings" .Findings}}{{end}}
  {{range .Notes}}<p class="muted small">{{.}}</p>{{end}}
  <p class="muted small">SHA-256 <code>{{.SHA256}}</code></p>
</section>{{end}}

{{else if eq .Mode "scrub"}}
<section class="card"><h2>Remove metadata</h2>
<form method="post" action="scrub" enctype="multipart/form-data">{{template "upload"}}
<label class="inline"><input type="checkbox" name="rename" value="yes"> Also replace file names (names like IMG_20261202_093512 reveal dates)</label>
<div class="actions"><button type="submit">Clean files</button></div></form>
<p class="muted small">Pictures and videos are not re-encoded: quality is untouched. Each cleaned file is inspected again before it is offered.</p></section>
{{if .Zip}}<p><a class="button" href="download?id={{.Zip}}">Download all ({{.ZipName}})</a> <span class="muted small">The link works once, for ten minutes.</span></p>{{end}}
{{range .Results}}<section class="card">
  <div class="row"><h2>{{.Name}}</h2><span class="muted small">{{.Kind}}</span></div>
  {{if .Err}}<p class="err">{{.Err}}</p>{{else}}
  {{if .Findings}}<p class="ok">Removed {{len .Findings}} item(s):</p>{{template "findings" .Findings}}{{else}}<p class="muted">No identifying metadata was found to remove.</p>{{end}}
  {{if .Left}}<p class="risk">Still in the file:</p>{{template "findings" .Left}}{{end}}
  {{range .Notes}}<p class="muted small">{{.}}</p>{{end}}
  {{if .Download}}<div class="actions"><a class="button" href="download?id={{.Download}}">Download {{.OutName}}</a><span class="muted small">Works once, for ten minutes.</span></div>{{end}}
  <p class="muted small">Cleaned SHA-256 <code>{{.SHA256}}</code></p>{{end}}
</section>{{end}}

{{else if eq .Mode "redact"}}
<section class="card"><h2>Redact a PDF or picture</h2>
<form method="post" action="redact" enctype="multipart/form-data">
<label for="file">PDF, JPEG, PNG, WebP or GIF (up to 8 MB)</label><input id="file" type="file" name="file" accept=".pdf,image/*" required>
<div class="actions"><button type="submit">Open</button></div></form>
<p class="muted small">Boxes are burned into pictures of each page. The redacted PDF holds only those pictures, so hidden text, layers, comments and earlier versions are gone too. Text in the result cannot be selected or searched.</p>
</section>

{{else if eq .Mode "edit"}}{{with .Session}}
<div class="bar" id="bar" data-id="{{.ID}}" data-pages="{{.Pages}}" data-pdf="{{if .Path}}1{{end}}">
  <b>{{.Name}}</b>
  {{if .Path}}<form id="find"><input id="q" placeholder="Find and mark text, e.g. a name" aria-label="Text to find"> <button class="quiet" type="submit">Mark all</button></form>{{end}}
  <span id="count" class="muted small">0 boxes</span>
  <button class="quiet" type="button" id="undo">Undo</button>
  {{if .Path}}<select id="dpi" aria-label="Quality"><option value="150">Standard quality</option><option value="200">High quality</option></select>{{end}}
  <button type="button" id="apply">Redact and download</button>
</div>
<p class="muted small" id="hint">Drag over anything to black it out. Click a box to remove it.</p>
<p id="status" role="status"></p>
<div class="pages" id="pages">{{end}}{{range .PageNums}}<div class="pg" data-page="{{.}}"><span class="n">Page {{.}}</span><img src="page?id={{$.Session.ID}}&n={{.}}" alt="Page {{.}}" loading="lazy" draggable="false"></div>{{end}}</div>

{{else if eq .Mode "hash"}}
<section class="card"><h2>Hash files</h2>
<form method="post" action="hash" enctype="multipart/form-data">
<label for="expected">Expected hash (optional)</label><input id="expected" class="mono" name="expected" value="{{.Expected}}" spellcheck="false" placeholder="paste a hash to compare against">
{{template "upload"}}
<div class="actions"><button type="submit">Hash</button></div></form></section>
{{if .Hashes}}
{{if .Expected}}{{if .ExpectedFound}}<p class="ok"><b>Match.</b> The highlighted file has the expected hash.</p>{{else}}<p class="err"><b>No match.</b> None of the files has the expected hash.</p>{{end}}{{end}}
{{range .Hashes}}<section class="card"><div class="row"><h2>{{.Name}}</h2><span class="muted small">{{size64 .Size}}</span></div>
<table class="hashes">{{$m := .Match}}
<tr><th>SHA-256</th><td {{if and $m (eq $m .SHA256)}}class="match"{{end}}>{{.SHA256}}</td></tr>
<tr><th>SHA-512</th><td {{if and $m (eq $m .SHA512)}}class="match"{{end}}>{{.SHA512}}</td></tr>
<tr><th>SHA-1</th><td {{if and $m (eq $m .SHA1)}}class="match"{{end}}>{{.SHA1}}</td></tr>
<tr><th>MD5</th><td {{if and $m (eq $m .MD5)}}class="match"{{end}}>{{.MD5}}</td></tr>
</table></section>{{end}}
<p><a class="button quiet" href="download?id={{.Zip}}">Download {{.ZipName}}</a> <span class="muted small">Check later with <code>sha256sum -c SHA256SUMS.txt</code>.</span></p>
{{end}}

{{else if eq .Mode "pdf"}}
<div class="grid2">
<section class="card"><h2>Combine PDFs</h2>
<form method="post" action="pdf/merge" enctype="multipart/form-data"><label for="m">PDFs, in order</label><input id="m" type="file" name="file" accept=".pdf" multiple required>
<div class="actions"><button type="submit">Combine</button></div></form></section>
<section class="card"><h2>Take out pages</h2>
<form method="post" action="pdf/pages" enctype="multipart/form-data"><label for="p">PDF</label><input id="p" type="file" name="file" accept=".pdf" required>
<label for="sel">Pages to keep</label><input id="sel" name="pages" placeholder="1-3,7,10-" required>
<div class="actions"><button type="submit">Make PDF</button></div></form></section>
<section class="card"><h2>Pictures to PDF</h2>
<form method="post" action="pdf/images" enctype="multipart/form-data"><label for="i">Pictures, in order</label><input id="i" type="file" name="file" accept="image/*" multiple required>
<p class="muted small">Camera metadata is removed from the pictures first.</p>
<div class="actions"><button type="submit">Make PDF</button></div></form></section>
<section class="card"><h2>Flatten a PDF</h2>
<form method="post" action="pdf/flatten" enctype="multipart/form-data"><label for="f">PDF</label><input id="f" type="file" name="file" accept=".pdf" required>
<p class="muted small">Turns every page into a picture: removes hidden text, layers, form data, scripts and earlier versions.</p>
<div class="actions"><button type="submit">Flatten</button></div></form></section>
</div>

{{else if eq .Mode "done"}}
<section class="card"><h2>{{.Title}}</h2>
<p><a class="button" href="download?id={{.Download}}">Download {{.FileName}}</a> <span class="muted small">{{size .Size}} · works once, for ten minutes</span></p>
<p class="muted small">SHA-256 <code>{{.SHA}}</code></p>
<p><a href="pdf">Back to PDF tools</a></p></section>
{{end}}
</main>
</body>
</html>
`))
