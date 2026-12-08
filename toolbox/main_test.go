package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoutes(t *testing.T) {
	h := handler(t.TempDir())
	for path, want := range map[string]string{
		"/":               "uc-bar",
		"/style.css":      ":root",
		"/static/app.js":  "import",
		"/static/core.js": "export",
		"/healthz":        "ok",
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), want) {
			t.Errorf("%s: status %d, missing %q", path, rec.Code, want)
		}
		if path != "/healthz" && rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: may be cached by the host", path)
		}
	}
}
