package main

import (
	"bytes"
	"encoding/json"
	"html/template"
	"log"
	"net/http"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// The page is one server-rendered shell; static/app.js (built from ui/)
// draws the three panes from the boot data and the JSON API.
var pageTmpl = template.Must(template.New("page").Funcs(web.Funcs()).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mail</title>
<style>{{.Style}}</style>
<link rel="stylesheet" href="static/app.css?v={{.CSS}}">
<script src="static/app.js?v={{.JS}}" defer></script>
</head>
<body class="mail" data-boot="{{.Boot}}">
{{bar "Mail" "./"}}{{barEnd}}
<div id="app" class="app" aria-busy="true">
  <noscript><p class="wrap">Mail needs JavaScript in this browser. Your mail and passwords stay on this UC-1.</p></noscript>
</div>
</body>
</html>
`))

func (a *app) index(w http.ResponseWriter, _ *http.Request) {
	boot, err := json.Marshal(a.state())
	if err != nil {
		writeErr(w, err)
		return
	}
	var buf bytes.Buffer
	if err := pageTmpl.Execute(&buf, map[string]any{"Style": web.Style, "CSS": a.css.hash, "JS": a.js.hash, "Boot": string(boot)}); err != nil {
		log.Printf("render: %v", err)
		writeErr(w, err)
		return
	}
	web.Headers(w, pageCSP)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(buf.Bytes())
}
