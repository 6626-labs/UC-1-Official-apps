package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGuardMarksEmbeddedPages(t *testing.T) {
	h := Guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/page":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Length", "40")
			_, _ = w.Write([]byte("<html><body class=\"x\">hi</body></html>"))
		case "/json":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"body":"<body"}`))
		case "/redirect":
			http.Redirect(w, r, "./", http.StatusSeeOther)
		}
	}))
	get := func(path, dest string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", path, nil)
		if dest != "" {
			req.Header.Set("Sec-Fetch-Dest", dest)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	if b := get("/page", "iframe").Body.String(); !strings.Contains(b, `<body data-embed class="x">`) {
		t.Errorf("embedded page = %q", b)
	}
	if rec := get("/page", "iframe"); rec.Header().Get("Content-Length") != "" {
		t.Error("stale Content-Length kept")
	}
	if b := get("/page", "document").Body.String(); strings.Contains(b, "data-embed") {
		t.Errorf("top-level page marked: %q", b)
	}
	if rec := get("/json", "iframe"); rec.Code != http.StatusCreated || rec.Body.String() != `{"body":"<body"}` {
		t.Errorf("json changed: %d %q", rec.Code, rec.Body)
	}
	if rec := get("/redirect", "iframe"); rec.Code != http.StatusSeeOther {
		t.Errorf("redirect = %d", rec.Code)
	}
}
