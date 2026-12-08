package web

import (
	"embed"
	"html/template"
	"net/http"
	"path"
	"strings"
)

//go:embed fonts
var fonts embed.FS

// serveFont answers the shared typefaces. The style refers to them with a
// relative address, so any path that ends in /uc-fonts/<name> is one.
func serveFont(w http.ResponseWriter, r *http.Request) bool {
	dir, name := path.Split(r.URL.Path)
	if r.Method != http.MethodGet && r.Method != http.MethodHead || !strings.HasSuffix(dir, "/uc-fonts/") || !strings.HasSuffix(name, ".woff2") {
		return false
	}
	data, err := fonts.ReadFile("fonts/" + name)
	if err != nil {
		return false
	}
	Headers(w, NoScript)
	w.Header().Set("Content-Type", "font/woff2")
	_, _ = w.Write(data)
	return true
}

var icons = map[string]string{
	"new":    `<path d="M8 3v10M3 8h10"/>`,
	"import": `<path d="M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>`,
	"box":    `<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M2.5 6.5h11M6.5 6.5v7"/>`,
}

// Icon is one of the shared button and empty-state icons: new, import, box.
func Icon(name string) template.HTML {
	return template.HTML(`<svg class="uc-i" viewBox="0 0 16 16" aria-hidden="true">` + icons[name] + `</svg>`)
}
