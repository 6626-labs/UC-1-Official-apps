package main

import (
	"html/template"
	"log"
	"net/http"
	"sort"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type page struct {
	Mode   string // setup, unlock, app
	User   string
	Err    string
	Notice string
	JS     string
	CSS    string
}

func (page) Style() template.CSS { return web.Style }

func (a *app) render(w http.ResponseWriter, status int, p page) {
	p.JS, p.CSS = a.js.hash, a.css.hash
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

// Icons are drawn here as 20x20 line drawings (stroke only), so the page
// needs no icon font and nothing from the Internet.
var icons = map[string]string{
	"lock":     `<rect x="4.5" y="9" width="11" height="8" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>`,
	"key":      `<circle cx="7" cy="12.5" r="3.5"/><path d="M9.5 10 16 3.5M13.5 6l2 2M11.5 8l1.5 1.5"/>`,
	"terminal": `<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="m6 8 2.5 2L6 12M10.5 12.5h3.5"/>`,
	"all":      `<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="11" y="3" width="6" height="6" rx="1.5"/><rect x="3" y="11" width="6" height="6" rx="1.5"/><rect x="11" y="11" width="6" height="6" rx="1.5"/>`,
	"clock":    `<circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2"/>`,
	"star":     `<path d="m10 3 2.1 4.4 4.8.6-3.5 3.3.9 4.8L10 13.8l-4.3 2.3.9-4.8L3.1 8l4.8-.6z"/>`,
	"folder":   `<path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.8v6.7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/>`,
	"tag":      `<path d="M3.5 4v5.2l7.3 7.3 5.7-5.7-7.3-7.3H4a.5.5 0 0 0-.5.5z"/><circle cx="7" cy="7.5" r="1"/>`,
	"activity": `<path d="M2.5 10h3l2-5 3 10 2-5h5"/>`,
	"gear":     `<circle cx="10" cy="10" r="2.5"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>`,
	"search":   `<circle cx="8.5" cy="8.5" r="5"/><path d="m12.5 12.5 4 4"/>`,
	"plus":     `<path d="M10 4v12M4 10h12"/>`,
	"sidebar":  `<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="M7.5 4v12"/>`,
	"back":     `<path d="M12.5 4 6.5 10l6 6"/>`,
	"eye":      `<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.5"/>`,
	"eyeoff":   `<path d="M8 4.8A8 8 0 0 1 10 4.5c5 0 8 5.5 8 5.5a14 14 0 0 1-2.2 2.9M5.4 6.2C3.2 7.7 2 10 2 10s3 5.5 8 5.5a7.6 7.6 0 0 0 3.6-.9M3 3l14 14M8.2 8.3a2.5 2.5 0 0 0 3.5 3.5"/>`,
	"copy":     `<rect x="7" y="7" width="9.5" height="9.5" rx="2"/><path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5h-6A1.5 1.5 0 0 0 4 5v6.5A1.5 1.5 0 0 0 5.5 13H7"/>`,
	"edit":     `<path d="M13.5 3.5 16.5 6.5 7 16H4v-3z"/><path d="M11.5 5.5l3 3"/>`,
	"trash":    `<path d="M3.5 5.5h13M8 5.5V4h4v1.5M5 5.5l.8 10.5a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4l.8-10.5M8.5 8.5v6M11.5 8.5v6"/>`,
	"more":     `<circle cx="5" cy="10" r=".6"/><circle cx="10" cy="10" r=".6"/><circle cx="15" cy="10" r=".6"/>`,
	"download": `<path d="M10 3v9.5M6 9l4 4 4-4M4 16.5h12"/>`,
	"upload":   `<path d="M10 13.5V4M6 7.5l4-4 4 4M4 16.5h12"/>`,
	"warn":     `<path d="M10 3.5 2.5 16.5h15z"/><path d="M10 8.5v3.5M10 14.3v.2"/>`,
	"close":    `<path d="m5 5 10 10M15 5 5 15"/>`,
	"check":    `<path d="m4 10.5 4 4 8-9"/>`,
	"shield":   `<path d="M10 2.5 4 5v4.5c0 4 2.6 6.8 6 8 3.4-1.2 6-4 6-8V5z"/>`,
}

func icon(name string) template.HTML {
	return template.HTML(`<svg class="i" aria-hidden="true"><use href="#i-` + name + `"/></svg>`)
}

// sprite holds every icon once; the page and its script refer to them with
// <use href="#i-name">.
func sprite() template.HTML {
	var b strings.Builder
	b.WriteString(`<svg class="sprite" aria-hidden="true" focusable="false"><defs>`)
	names := make([]string, 0, len(icons))
	for n := range icons {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		b.WriteString(`<symbol id="i-` + n + `" viewBox="0 0 20 20">` + icons[n] + `</symbol>`)
	}
	b.WriteString(`</defs></svg>`)
	return template.HTML(b.String())
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Funcs(template.FuncMap{"icon": icon, "sprite": sprite}).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>{{if eq .Mode "app"}}Key Vault{{else if eq .Mode "setup"}}Set up · Key Vault{{else}}Locked · Key Vault{{end}}</title>
<style>{{.Style}}</style>
<link rel="stylesheet" href="app.css?v={{.CSS}}">
{{if eq .Mode "app"}}<script src="app.js?v={{.JS}}" defer></script>{{end}}
</head>
<body class="kv-{{.Mode}}"{{if .User}} data-user="{{.User}}"{{end}}>
{{sprite}}
{{bar "Key Vault" "./"}}{{barEnd}}
{{if eq .Mode "app"}}
<div class="app" id="app">
  <aside class="sidebar" id="sidebar" aria-label="Library">
    <div class="side-head">
      <span class="side-title">Key Vault</span>
      <button type="button" class="icon-btn" id="lock" data-tip="Lock" data-key="⇧L" aria-label="Lock">{{icon "lock"}}</button>
    </div>
    <nav class="side-scroll" id="nav">
      <button type="button" class="src" data-view="all">{{icon "all"}}<span>All items</span><span class="count" data-count="all"></span></button>
      <button type="button" class="src" data-view="ssh">{{icon "terminal"}}<span>SSH keys</span><span class="count" data-count="ssh"></span></button>
      <button type="button" class="src" data-view="secret">{{icon "key"}}<span>API keys</span><span class="count" data-count="secret"></span></button>
      <button type="button" class="src" data-view="expiring">{{icon "clock"}}<span>Expiring soon</span><span class="count" data-count="expiring"></span></button>
      <button type="button" class="src" data-view="favourites">{{icon "star"}}<span>Favourites</span><span class="count" data-count="favourites"></span></button>
      <h3 class="side-h">Projects</h3>
      <div id="projects"></div>
      <h3 class="side-h">Tags</h3>
      <div id="tags"></div>
    </nav>
    <div class="side-foot">
      <button type="button" class="src" data-view="activity">{{icon "activity"}}<span>Activity</span></button>
      <button type="button" class="src" data-view="settings">{{icon "gear"}}<span>Settings</span></button>
      <p class="where">{{icon "lock"}}Encrypted on this UC-1</p>
    </div>
  </aside>
  <section class="listpane" aria-label="Items">
    <div class="toolbar">
      <button type="button" class="icon-btn only-narrow" id="toggle-side" aria-label="Show sidebar" data-tip="Sidebar">{{icon "sidebar"}}</button>
      <label class="searchbox">{{icon "search"}}<input type="search" id="search" placeholder="Search" aria-label="Search items" autocomplete="off" spellcheck="false"><kbd class="kbd" data-mod="F"></kbd></label>
      <button type="button" class="icon-btn" id="new" aria-haspopup="menu" aria-expanded="false" aria-label="New item" data-tip="New" data-key="N">{{icon "plus"}}</button>
    </div>
    <div class="list-head"><h1 id="view-title">All items</h1><span class="muted small" id="view-sub"></span></div>
    <div id="summary"></div>
    <div class="list" id="list" role="listbox" tabindex="0" aria-label="Items"></div>
  </section>
  <section class="detail" id="detail" aria-label="Details" tabindex="-1"></section>
</div>
<div class="menu" id="menu" role="menu" hidden></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<div class="tip" id="tip" role="tooltip" hidden></div>
<dialog class="sheet" id="sheet" aria-labelledby="sheet-title"><form method="dialog" id="sheet-form" novalidate></form></dialog>
<noscript><main class="wrap"><p class="err" role="alert">Key Vault needs JavaScript to show your keys. Turn it on for this page.</p></main></noscript>
{{else}}
<main class="gate">
  <section class="gate-card">
    <div class="gate-icon">{{icon "lock"}}</div>
    {{if eq .Mode "setup"}}
    <h1>Set up Key Vault</h1>
    <p class="muted">Your SSH keys and API keys live on this UC-1, encrypted with a passphrase. It is separate from the dashboard login and cannot be recovered, so keep it somewhere safe.</p>
    {{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
    <form method="post" action="setup">
      <label for="p1">Passphrase</label><input id="p1" type="password" name="passphrase" minlength="8" autocomplete="new-password" required autofocus>
      <label for="p2">Repeat passphrase</label><input id="p2" type="password" name="confirm" minlength="8" autocomplete="new-password" required>
      <p class="muted small">At least 8 characters. A few random words are easy to type and hard to guess.</p>
      <div class="actions"><button type="submit">Create vault</button></div>
    </form>
    {{else}}
    <h1>Key Vault is locked</h1>
    <p class="muted">Type the vault passphrase to open your keys on this computer.</p>
    {{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
    {{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}
    <form method="post" action="unlock">
      <label for="p">Passphrase</label><input id="p" type="password" name="passphrase" autocomplete="current-password" required autofocus>
      <div class="actions"><button type="submit">Unlock</button></div>
    </form>
    <details class="forgot"><summary>Forgot the passphrase?</summary>
      <p class="muted small">Nothing in the vault can be read without it. You can erase the vault and start again, or restore a backup after setting up a new one.</p>
      <form method="post" action="erase">
        <label for="c">Type ERASE to delete every key in the vault</label><input id="c" name="confirm" autocomplete="off" pattern="ERASE" required>
        <div class="actions"><button class="danger" type="submit">Erase vault</button></div>
      </form>
    </details>
    {{end}}
  </section>
  <p class="muted small gate-foot">Saved on this UC-1. Nothing leaves it unless you copy or export it.</p>
</main>
{{end}}
</body>
</html>
`))
