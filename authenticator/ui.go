package main

import (
	"html/template"
	"log"
	"net/http"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type page struct {
	Mode   string
	Tab    string
	Query  string
	Notice string
	Err    string
	Clock  string
	Rows   []row
	Open   *account
}

func (page) Style() template.CSS { return web.Style }

func render(w http.ResponseWriter, p page) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

var tmpl = template.Must(template.New("page").Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authenticator</title>
<style>{{.Style}}
.codes { list-style: none; padding: 0; margin: 0; }
.codes li { display: grid; grid-template-columns: 1fr auto auto; gap: 12px; align-items: center; padding: 12px 0; border-top: 1px solid var(--border); }
.codes li:first-child { border-top: 0; }
.code { font-family: ui-monospace, monospace; font-size: 26px; letter-spacing: 2px; background: none; color: var(--text); padding: 0 4px; border: 0; cursor: copy; }
.ring { width: 28px; height: 28px; }
.ring circle { fill: none; stroke-width: 4; }
.ring .track { stroke: var(--border); }
.ring .left { stroke: var(--accent); transition: stroke-dashoffset 1s linear; }
.ring.low .left { stroke: var(--bad); }
.who b { display: block; }
.copied { color: var(--good); font-size: 13px; }
</style>
<script src="static/codes.js" defer></script>
</head>
<body>
<div class="wrap" style="max-width:40rem">
<header class="top"><h1><a href="./">Authenticator</a></h1>
<div class="actions" style="margin:0">{{if eq .Mode "list" "add" "edit" "export"}}<form method="post" action="lock"><button class="quiet" type="submit">Lock</button></form>{{end}}<a href="/">Dashboard</a></div></header>
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
{{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}

{{if eq .Mode "setup"}}
<section class="card">
  <h2>Create your authenticator</h2>
  <p class="muted">Two-factor secrets are encrypted on the UC-1 with this passphrase. It is separate from the dashboard login and cannot be recovered.</p>
  <form method="post" action="setup">
    <label for="p1">Passphrase</label><input id="p1" type="password" name="passphrase" minlength="8" autocomplete="new-password" required autofocus>
    <label for="p2">Repeat passphrase</label><input id="p2" type="password" name="confirm" minlength="8" autocomplete="new-password" required>
    <div class="actions"><button type="submit">Create</button></div>
  </form>
</section>

{{else if eq .Mode "unlock"}}
<section class="card">
  <h2>Unlock</h2>
  <form method="post" action="unlock">
    <label for="p">Passphrase</label><input id="p" type="password" name="passphrase" autocomplete="current-password" required autofocus>
    <div class="actions"><button type="submit">Unlock</button></div>
  </form>
</section>
<details class="card"><summary>Forgot the passphrase?</summary>
  <p class="muted">The secrets cannot be recovered without it. You can erase the vault and add your accounts again.</p>
  <form method="post" action="erase"><label for="e">Type ERASE</label><input id="e" name="confirm" autocomplete="off">
  <div class="actions"><button class="danger" type="submit">Erase every account</button></div></form>
</details>

{{else if eq .Mode "list"}}
{{if .Clock}}<p class="muted small" id="clock">{{.Clock}}</p>{{else}}<p class="muted small" id="clock" hidden></p>{{end}}
<div class="row"><a class="button" href="add">Add account</a>
<form method="get" action="./"><input name="q" value="{{.Query}}" placeholder="Search" aria-label="Search accounts"></form></div>
<section class="card">
  {{if not .Rows}}<p class="muted">{{if .Query}}No account matches.{{else}}No accounts yet. Add one from a QR code or an otpauth:// link.{{end}}</p>{{end}}
  <ul class="codes">
  {{range .Rows}}<li data-id="{{.ID}}">
    <div class="who"><b>{{.Title}}</b><span class="muted small">{{if .Issuer}}{{.Label}}{{end}}</span> <a class="small" href="edit?id={{.ID}}">Edit</a></div>
    {{if eq .Type "totp"}}
    <button class="code" type="button" title="Copy" data-code="{{.Code}}">{{.Code}}</button>
    <svg class="ring" viewBox="0 0 32 32" data-period="{{.Period}}" data-left="{{.Remaining}}" aria-label="{{.Remaining}} seconds left"><circle class="track" cx="16" cy="16" r="12"/><circle class="left" cx="16" cy="16" r="12" stroke-dasharray="75.4" stroke-dashoffset="0" transform="rotate(-90 16 16)"/></svg>
    {{else}}
    <span class="muted small">counter {{.Counter}}</span>
    <form method="post" action="next"><input type="hidden" name="id" value="{{.ID}}"><button class="quiet" type="submit">Next code</button></form>
    {{end}}
  </li>{{end}}
  </ul>
</section>
<p class="small"><a href="export">Export accounts</a></p>

{{else if eq .Mode "add"}}
<nav class="tabs"><a href="add?tab=uri" {{if eq .Tab "uri"}}class="on"{{end}}>Link</a><a href="add?tab=qr" {{if eq .Tab "qr"}}class="on"{{end}}>QR image</a><a href="add?tab=manual" {{if eq .Tab "manual"}}class="on"{{end}}>Manual</a></nav>
<section class="card">
{{if eq .Tab "qr"}}
  <form method="post" action="add" enctype="multipart/form-data"><input type="hidden" name="tab" value="qr">
    <label for="img">Screenshot or photo of the QR code</label><input id="img" type="file" name="image" accept="image/png,image/jpeg,image/gif,image/webp" required>
    <p class="muted small">Google Authenticator "Transfer accounts" codes work too. The image is read on the UC-1 and not kept.</p>
    <div class="actions"><button type="submit">Add</button><a href="./">Cancel</a></div></form>
{{else if eq .Tab "manual"}}
  <form method="post" action="add"><input type="hidden" name="tab" value="manual">
    <div class="grid2"><div><label for="i">Service</label><input id="i" name="issuer" value="{{.Open.Issuer}}" placeholder="GitHub"></div>
    <div><label for="l">Account</label><input id="l" name="label" value="{{.Open.Label}}" placeholder="you@example.com"></div></div>
    <label for="s">Secret key</label><input id="s" class="mono" name="secret" autocomplete="off" spellcheck="false" required>
    <details><summary class="small">Advanced</summary>
    <div class="grid2">
      <div><label for="t">Type</label><select id="t" name="type"><option value="totp" {{if eq .Open.Type "totp"}}selected{{end}}>Time-based (TOTP)</option><option value="hotp" {{if eq .Open.Type "hotp"}}selected{{end}}>Counter-based (HOTP)</option></select></div>
      <div><label for="a">Algorithm</label><select id="a" name="algorithm"><option {{if eq .Open.Algorithm "SHA1"}}selected{{end}}>SHA1</option><option {{if eq .Open.Algorithm "SHA256"}}selected{{end}}>SHA256</option><option {{if eq .Open.Algorithm "SHA512"}}selected{{end}}>SHA512</option></select></div>
      <div><label for="d">Digits</label><input id="d" name="digits" type="number" min="6" max="8" value="{{.Open.Digits}}"></div>
      <div><label for="pe">Period (seconds)</label><input id="pe" name="period" type="number" min="10" max="300" value="{{.Open.Period}}"></div>
    </div></details>
    <div class="actions"><button type="submit">Add</button><a href="./">Cancel</a></div></form>
{{else}}
  <form method="post" action="add"><input type="hidden" name="tab" value="uri">
    <label for="u">otpauth:// link</label><textarea id="u" class="mono" name="uri" rows="4" spellcheck="false" placeholder="otpauth://totp/Example:you@example.com?secret=...&issuer=Example" required></textarea>
    <p class="muted small">One link per line. otpauth-migration:// links from Google Authenticator are accepted.</p>
    <div class="actions"><button type="submit">Add</button><a href="./">Cancel</a></div></form>
{{end}}
</section>

{{else if eq .Mode "edit"}}
<section class="card">
  <h2>Edit account</h2>
  <form method="post" action="edit"><input type="hidden" name="id" value="{{.Open.ID}}">
    <div class="grid2"><div><label for="i">Service</label><input id="i" name="issuer" value="{{.Open.Issuer}}"></div>
    <div><label for="l">Account</label><input id="l" name="label" value="{{.Open.Label}}"></div></div>
    <p class="muted small">{{.Open.Type}} · {{.Open.Algorithm}} · {{.Open.Digits}} digits{{if eq .Open.Type "totp"}} · {{.Open.Period}} s{{end}}. The secret cannot be shown or changed.</p>
    <div class="actions"><button type="submit">Save</button><a href="./">Cancel</a></div>
  </form>
</section>
<details class="card"><summary>Delete this account</summary>
  <p class="muted">Turn off two-factor sign-in on the service first, or you may be locked out.</p>
  <form method="post" action="delete"><input type="hidden" name="id" value="{{.Open.ID}}"><button class="danger" type="submit">Delete</button></form>
</details>

{{else if eq .Mode "export"}}
<section class="card">
  <h2>Export accounts</h2>
  <p>This downloads every secret as plain otpauth:// links onto <b>this computer</b>. Anyone with the file can produce your codes. Only do this on a computer you trust, and delete the file after importing it elsewhere.</p>
  <form method="post" action="export">
    <label for="p">Passphrase</label><input id="p" type="password" name="passphrase" autocomplete="current-password" required>
    <div class="actions"><button type="submit">Download</button><a href="./">Cancel</a></div>
  </form>
</section>
{{end}}
</div>
</body>
</html>
`))
