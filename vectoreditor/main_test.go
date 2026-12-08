package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

func TestVectorEditor(t *testing.T) {
	dir := t.TempDir()
	h := handler(dir)
	do := func(method, path, body string) (int, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		out, _ := io.ReadAll(rec.Body)
		return rec.Code, string(out)
	}
	var p project
	code, out := do(http.MethodPost, "/docs", `{"name":"shot"}`)
	if code != 200 || json.Unmarshal([]byte(out), &p) != nil {
		t.Fatal(out)
	}
	put := func(data string) string {
		var b struct{ Hash string }
		code, out := do(http.MethodPost, "/docs/"+p.ID+"/blobs", data)
		if code != 200 || json.Unmarshal([]byte(out), &b) != nil {
			t.Fatal(out)
		}
		return b.Hash
	}
	if code, _ = do(http.MethodPost, "/docs/"+p.ID+"/blobs", strings.Repeat("x", maxPart+1)); code == 200 {
		t.Fatal("oversized part accepted")
	}
	save := func(rev int, hash, extra string) (int, string) {
		return do(http.MethodPatch, "/docs/"+p.ID, fmt.Sprintf(`{"content":"{}","revision":%d,"blobs":[%q]%s}`, rev, hash, extra))
	}
	if code, _ = save(1, strings.Repeat("0", 64), ""); code != 422 {
		t.Fatal("saved with a missing part", code)
	}
	first := put("first")
	if code, out = save(1, first, `,"version":"one"`); code != 200 {
		t.Fatal(out)
	}
	if code, _ = save(1, first, ""); code != http.StatusConflict {
		t.Fatal("stale save accepted", code)
	}

	// A part only a version uses is kept; an unused one is collected once old.
	unused := put("unused")
	old := time.Now().Add(-time.Hour)
	s := &store{dir: dir + "/projects"}
	for _, hash := range []string{first, unused} {
		if err := os.Chtimes(s.path(p.ID, "blobs", hash), old, old); err != nil {
			t.Fatal(err)
		}
	}
	if code, out = save(2, put("second"), ""); code != 200 {
		t.Fatal(out)
	}
	if code, out = do(http.MethodGet, "/docs/"+p.ID+"/blobs/"+first, ""); code != 200 || out != "first" {
		t.Fatal("versioned part lost")
	}
	if code, _ = do(http.MethodGet, "/docs/"+p.ID+"/blobs/"+unused, ""); code != 404 {
		t.Fatal("unused part kept")
	}
	if code, out = do(http.MethodGet, "/docs/"+p.ID+"/versions/1", ""); code != 200 || !strings.Contains(out, first) {
		t.Fatal(out)
	}

	for i := range 25 {
		do(http.MethodPatch, "/docs/"+p.ID, fmt.Sprintf(`{"version":"v%d"}`, i))
	}
	if n := len(s.numbers(p.ID)); n != keepVersions {
		t.Fatal(n, "versions kept")
	}
	if code, _ = do(http.MethodGet, "/docs/"+p.ID+"/blobs/..%2Fcurrent.json", ""); code == 200 {
		t.Fatal("path escape")
	}
	if code, _ = do(http.MethodDelete, "/docs/"+p.ID, ""); code != 422 {
		t.Fatal("deleted without trashing")
	}
	if code, out = do(http.MethodGet, "/settings", ""); code != 200 || out != "{}" {
		t.Fatal(code, out)
	}
	if code, out = do(http.MethodPut, "/settings", `{"swatches":["#000000"]}`); code != 204 {
		t.Fatal(code, out)
	}
	if _, out = do(http.MethodGet, "/settings", ""); !strings.Contains(out, "#000000") {
		t.Fatal(out)
	}
	if _, out = do(http.MethodPatch, "/docs/"+p.ID, `{"folder":" Work "}`); !strings.Contains(out, `"folder":"Work"`) {
		t.Fatal(out)
	}
	do(http.MethodPatch, "/docs/"+p.ID, `{"trashed":true}`)
	if code, _ = do(http.MethodDelete, "/docs/"+p.ID, ""); code != 204 {
		t.Fatal(code)
	}
}

func TestManifest(t *testing.T) {
	manifestcheck.Load(t, "vectoreditor")
}

func TestFonts(t *testing.T) {
	h := handler(t.TempDir())
	do := func(method, path, body string) (int, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec.Code, rec.Body.String()
	}
	if code, _ := do(http.MethodPost, "/fonts?family=Mine", "<html>"); code != 422 {
		t.Fatal("a file that is not a font was accepted", code)
	}
	if code, _ := do(http.MethodPost, "/fonts?family=", "OTTOdata"); code != 422 {
		t.Fatal("a font without a name was accepted", code)
	}
	code, out := do(http.MethodPost, "/fonts?family=Mine", "OTTOdata")
	var f font
	if code != 200 || json.Unmarshal([]byte(out), &f) != nil || f.Family != "Mine" {
		t.Fatal(code, out)
	}
	if _, out = do(http.MethodGet, "/fonts", ""); !strings.Contains(out, f.ID) {
		t.Fatal(out)
	}
	if code, out = do(http.MethodGet, "/fonts/"+f.ID, ""); code != 200 || out != "OTTOdata" {
		t.Fatal(code, out)
	}
	if code, _ = do(http.MethodDelete, "/fonts/"+f.ID, ""); code != 204 {
		t.Fatal(code)
	}
	if code, _ = do(http.MethodGet, "/fonts/"+f.ID, ""); code != 404 {
		t.Fatal(code)
	}
}
