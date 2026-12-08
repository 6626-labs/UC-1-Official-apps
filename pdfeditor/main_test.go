package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLibrary(t *testing.T) {
	h := handler(t.TempDir())
	do := func(method, path, body string) (int, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		out, _ := io.ReadAll(rec.Body)
		return rec.Code, string(out)
	}
	code, out := do(http.MethodPost, "/docs", `{"name":"../a‮.pdf"}`)
	var d document
	if code != 200 || json.Unmarshal([]byte(out), &d) != nil || d.Name != "..a.pdf" {
		t.Fatal(code, out)
	}
	base := "/docs/" + d.ID
	save := func(content string, from int) (int, string) {
		half := len(content) / 2
		do(http.MethodPut, base+"/upload?offset=0", content[:half])
		do(http.MethodPut, fmt.Sprintf("%s/upload?offset=%d", base, half), content[half:])
		return do(http.MethodPost, base+"/commit", fmt.Sprintf(`{"size":%d,"base":%d}`, len(content), from))
	}
	if code, out = save("not a pdf at all", 0); code != 422 {
		t.Fatal("accepted a non-PDF", out)
	}
	if code, out = save("%PDF-1.7 one", 0); code != 200 {
		t.Fatal(out)
	}
	if code, _ = save("%PDF-1.7 stale", 0); code != 422 {
		t.Fatal("a stale base overwrote a newer version")
	}
	for i := 1; i <= 14; i++ {
		if code, out = save(fmt.Sprintf("%%PDF-1.7 v%d", i+1), i); code != 200 {
			t.Fatal(i, out)
		}
	}
	_ = json.Unmarshal([]byte(out), &d)
	if len(d.Versions) != keepVersions+1 || d.Versions[0].N != 1 || d.Versions[len(d.Versions)-1].N != 15 {
		t.Fatalf("versions: %+v", d.Versions)
	}
	if _, out = do(http.MethodGet, base+"/file", ""); out != "%PDF-1.7 v15" {
		t.Fatal(out)
	}
	if _, out = do(http.MethodGet, base+"/file?v=1", ""); out != "%PDF-1.7 one" {
		t.Fatal(out)
	}
	if code, _ = do(http.MethodPut, base+"/upload?offset=5", "x"); code != 422 {
		t.Fatal("out of order upload accepted")
	}
	if code, _ = do(http.MethodDelete, base, ""); code != 422 {
		t.Fatal("deleted without trashing")
	}
	do(http.MethodPatch, base, `{"trashed":true}`)
	if code, _ = do(http.MethodDelete, base, ""); code != http.StatusNoContent {
		t.Fatal(code)
	}
	if code, _ = do(http.MethodGet, "/docs/..%2f..%2fx/file", ""); code != 404 {
		t.Fatal(code)
	}
}
