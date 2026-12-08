package main

import (
	"html/template"
	"log"
	"net/http"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type page struct {
	Mode     string
	Title    string
	Err      string
	Notice   string
	Keys     []keyInfo
	Open     *keyInfo
	Output   string
	Download string
	FileName string
	Sig      *signature
	Pick     string
	Values   map[string]string
}

func (page) Style() template.CSS { return web.Style }

func (p page) Own() []keyInfo {
	var out []keyInfo
	for _, k := range p.Keys {
		if k.Private && !k.Expired && !k.Revoked {
			out = append(out, k)
		}
	}
	return out
}

func (p page) Recipients() []keyInfo {
	var out []keyInfo
	for _, k := range p.Keys {
		if k.CanEncrypt {
			out = append(out, k)
		}
	}
	return out
}

func (p page) Tab() string {
	switch p.Mode {
	case "key", "generate", "import":
		return "keys"
	case "result":
		return ""
	}
	return p.Mode
}

func render(w http.ResponseWriter, p page) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"date": func(t interface {
		IsZero() bool
		Format(string) string
	}) string {
		if t.IsZero() {
			return "never"
		}
		return t.Format("2006-01-02")
	},
}).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PGP</title>
<style>{{.Style}}
.fp { font-family: var(--mono); font-size: 13px; letter-spacing: .5px; }
.sig { padding: 12px 14px; border-radius: var(--radius-sm); background: var(--fill); margin: 8px 0; border-left: 4px solid var(--muted); }
.sig.good { border-left-color: var(--good-dot); }
.sig.bad { border-left-color: var(--bad-dot); }
.pick { max-height: 14rem; overflow: auto; border-radius: var(--radius-sm); padding: 4px 12px; background: var(--fill); }
.pick label { font-weight: 400; display: flex; gap: 8px; align-items: baseline; margin: 6px 0; }
.or { text-align: center; color: var(--muted); margin: 8px 0 0; }
</style>
</head>
<body>
{{bar "PGP" "./"}}{{barEnd}}
{{if eq .Mode "keys"}}<div class="uc-tool"><div class="r">
  <a class="button quiet" href="import">{{ico "import"}}Import keys</a>
  <a class="button" href="generate">{{ico "new"}}New key</a>
</div></div>{{end}}
<main class="wrap">
<nav class="tabs">
  <a href="./" {{if eq .Tab "keys"}}class="on"{{end}}>Keys</a>
  <a href="encrypt" {{if eq .Tab "encrypt"}}class="on"{{end}}>Encrypt</a>
  <a href="decrypt" {{if eq .Tab "decrypt"}}class="on"{{end}}>Decrypt</a>
  <a href="sign" {{if eq .Tab "sign"}}class="on"{{end}}>Sign</a>
  <a href="verify" {{if eq .Tab "verify"}}class="on"{{end}}>Verify</a>
</nav>
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
{{if and .Notice (ne .Mode "result")}}<p class="ok" role="status">{{.Notice}}</p>{{end}}

{{define "textOrFile"}}
<label for="text">Text</label><textarea id="text" class="mono" name="text" rows="8" spellcheck="false"></textarea>
<p class="or">or</p>
<label for="file">File (up to 8 MB)</label><input id="file" type="file" name="file">
{{end}}
{{define "sigline"}}
{{if eq .State "good"}}<div class="sig good"><b class="ok">Good signature</b> from {{.Signer}}, made {{.When.Format "2006-01-02 15:04 MST"}}.</div>
{{else if eq .State "bad"}}<div class="sig bad"><b class="err">Bad signature.</b> The content was changed after signing, or the signature is not from {{.Signer}}. Do not trust it.</div>
{{else if eq .State "unknown"}}<div class="sig"><b>Signed by a key that is not in your keyring</b> ({{.Signer}}). Import the sender's public key to check it.</div>
{{else}}<div class="sig muted">Not signed.</div>{{end}}
{{end}}

{{if eq .Mode "keys"}}
{{if .Keys}}
<section class="card">
  <table>
  <tr><th>Name</th><th>Fingerprint</th><th>Expires</th><th></th></tr>
  {{range .Keys}}<tr>
    <td><a href="key?fp={{.Fingerprint}}">{{.Name}}</a></td>
    <td class="fp">{{.KeyID}}</td>
    <td>{{date .Expires}}</td>
    <td>{{if .Private}}<span class="tag">yours</span>{{end}} {{if .Expired}}<span class="tag err">expired</span>{{end}} {{if .Revoked}}<span class="tag err">revoked</span>{{end}}</td>
  </tr>{{end}}
  </table>
</section>
{{else}}
<div class="uc-blank">{{ico "box"}}<p>No keys here yet.</p><div class="actions"><a class="button" href="generate">New key</a><a class="button quiet" href="import">Import keys</a></div></div>
{{end}}
<p class="muted small">Private keys stay on the UC-1, locked with their own passphrase. Encryption, decryption and signing happen on the device.</p>

{{else if eq .Mode "key"}}{{with .Open}}
<section class="card">
  <h2>{{.Name}}</h2>
  {{range .Identities}}<div>{{.}}</div>{{end}}
  <p class="fp">{{.Short}}</p>
  <p class="muted small">{{.Algorithm}} · created {{date .Created}} · expires {{date .Expires}}{{if .Private}} · <b>private key on this device</b>{{end}}</p>
  <div class="actions"><a class="button" href="key/public?fp={{.Fingerprint}}">Download public key</a><a class="button quiet" href="encrypt?fp={{.Fingerprint}}">Encrypt to this key</a></div>
</section>{{end}}
<section class="card"><h2>Public key</h2><textarea class="mono" rows="10" readonly>{{.Output}}</textarea></section>
{{with .Open}}{{if .Private}}
<details class="card"><summary>Export private key</summary>
  <p>The exported key stays locked with its passphrase, but it will be a file on <b>this computer</b>. Only export to a computer you trust, for example to make a backup.</p>
  <form method="post" action="key/private"><input type="hidden" name="fp" value="{{.Fingerprint}}">
  <label for="ep">Passphrase</label><input id="ep" type="password" name="passphrase" required>
  <label class="inline"><input type="checkbox" name="understand" value="yes"> I understand</label>
  <div class="actions"><button type="submit">Download private key</button></div></form>
</details>{{end}}
<details class="card"><summary>Delete key</summary>
  <form method="post" action="key/delete"><input type="hidden" name="fp" value="{{.Fingerprint}}">
  {{if .Private}}<p>Deleting your private key means messages encrypted to it can never be read again. Export a backup first.</p>
  <label for="dc">Type DELETE</label><input id="dc" name="confirm" autocomplete="off">{{end}}
  <div class="actions"><button class="danger" type="submit">Delete</button></div></form>
</details>{{end}}

{{else if eq .Mode "generate"}}
<section class="card"><h2>New key pair</h2>
<form method="post" action="generate">
  <div class="grid2"><div><label for="n">Name</label><input id="n" name="name" value="{{index .Values "name"}}"></div>
  <div><label for="e">Email</label><input id="e" name="email" type="email" value="{{index .Values "email"}}"></div></div>
  <div class="grid2"><div><label for="p1">Passphrase</label><input id="p1" type="password" name="passphrase" minlength="8" autocomplete="new-password" required></div>
  <div><label for="p2">Repeat passphrase</label><input id="p2" type="password" name="confirm" minlength="8" autocomplete="new-password" required></div></div>
  <div class="grid2"><div><label for="al">Algorithm</label><select id="al" name="algo"><option value="c25519">Curve25519 (recommended)</option><option value="rsa4096" {{if eq (index .Values "algo") "rsa4096"}}selected{{end}}>RSA 4096 (for old software; slow to create)</option></select></div>
  <div><label for="y">Expires</label><select id="y" name="years"><option value="2">in 2 years</option><option value="1">in 1 year</option><option value="5">in 5 years</option><option value="0">never</option></select></div></div>
  <p class="muted small">The passphrase protects the key on the device and in any backup. It cannot be recovered.</p>
  <div class="actions"><button type="submit">Create key</button><a href="./">Cancel</a></div>
</form></section>

{{else if eq .Mode "import"}}
<section class="card"><h2>Import keys</h2>
<form method="post" action="import" enctype="multipart/form-data">
  <label for="k">Armored keys</label><textarea id="k" class="mono" name="keys" rows="10" spellcheck="false" placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----"></textarea>
  <p class="or">or</p>
  <label for="f">Key file (.asc, .gpg, .pub)</label><input id="f" type="file" name="file">
  <p class="muted small">Private keys must already have a passphrase. Check each fingerprint with its owner before trusting it.</p>
  <div class="actions"><button type="submit">Import</button><a href="./">Cancel</a></div>
</form></section>

{{else if eq .Mode "encrypt"}}
<section class="card"><h2>Encrypt</h2>
{{if not .Recipients}}<p class="muted">Import the recipient's public key first.</p>{{else}}
<form method="post" action="encrypt" enctype="multipart/form-data">
  <label>Recipients</label>
  <div class="pick">{{$pick := .Pick}}{{range .Recipients}}<label><input type="checkbox" name="to" value="{{.Fingerprint}}" {{if or (eq .Fingerprint $pick) .Private}}checked{{end}}> {{.Name}} <span class="fp muted">{{.KeyID}}</span></label>{{end}}</div>
  <p class="muted small">Your own keys are ticked so you can read what you sent.</p>
  {{template "textOrFile"}}
  <label class="inline"><input type="checkbox" name="armor" value="yes"> Armored output for files (.asc instead of .gpg)</label>
  <div class="grid2"><div><label for="sg">Sign with</label><select id="sg" name="signer"><option value="">Do not sign</option>{{range .Own}}<option value="{{.Fingerprint}}">{{.Name}}</option>{{end}}</select></div>
  <div><label for="pp">Passphrase (to sign)</label><input id="pp" type="password" name="passphrase" autocomplete="current-password"></div></div>
  <div class="actions"><button type="submit">Encrypt</button></div>
</form>{{end}}</section>

{{else if eq .Mode "decrypt"}}
<section class="card"><h2>Decrypt</h2>
{{if not .Own}}<p class="muted">Create or import your private key first.</p>{{else}}
<form method="post" action="decrypt" enctype="multipart/form-data">
  {{template "textOrFile"}}
  <label for="pp">Passphrase of your key</label><input id="pp" type="password" name="passphrase" autocomplete="current-password" required>
  <div class="actions"><button type="submit">Decrypt</button></div>
</form>{{end}}</section>

{{else if eq .Mode "sign"}}
<section class="card"><h2>Sign</h2>
{{if not .Own}}<p class="muted">Create or import your private key first.</p>{{else}}
<form method="post" action="sign" enctype="multipart/form-data">
  <p class="muted small">Text gets a readable signed message. A file gets a separate signature file.</p>
  {{template "textOrFile"}}
  <div class="grid2"><div><label for="sg">Key</label><select id="sg" name="signer">{{range .Own}}<option value="{{.Fingerprint}}">{{.Name}}</option>{{end}}</select></div>
  <div><label for="pp">Passphrase</label><input id="pp" type="password" name="passphrase" autocomplete="current-password" required></div></div>
  <div class="actions"><button type="submit">Sign</button></div>
</form>{{end}}</section>

{{else if eq .Mode "verify"}}
<section class="card"><h2>Verify</h2>
<form method="post" action="verify" enctype="multipart/form-data">
  <label for="text">Signed message</label><textarea id="text" class="mono" name="text" rows="8" spellcheck="false" placeholder="-----BEGIN PGP SIGNED MESSAGE-----"></textarea>
  <p class="or">or a file and its signature</p>
  <div class="grid2"><div><label for="file">File</label><input id="file" type="file" name="file"></div>
  <div><label for="sf">Signature file</label><input id="sf" type="file" name="sigfile"></div></div>
  <label for="sig">or paste the signature</label><textarea id="sig" class="mono" name="signature" rows="4" spellcheck="false" placeholder="-----BEGIN PGP SIGNATURE-----"></textarea>
  <div class="actions"><button type="submit">Verify</button></div>
</form></section>

{{else if eq .Mode "result"}}
<section class="card"><h2>{{.Title}}</h2>
  {{with .Sig}}{{template "sigline" .}}{{end}}
  {{if .Notice}}<p>{{.Notice}}</p>{{end}}
  {{if .Download}}<p><a class="button" href="download?id={{.Download}}">Download {{.FileName}}</a></p><p class="muted small">The link works once, for five minutes. The file was not stored on the UC-1.</p>{{end}}
  {{if .Output}}<textarea class="mono" rows="14" readonly>{{.Output}}</textarea>{{end}}
  <div class="actions"><a href="./">Back to keys</a></div>
</section>
{{end}}
</main>
</body>
</html>
`))
