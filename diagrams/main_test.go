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

func TestDiagrams(t *testing.T) {
	h := handler(t.TempDir())
	do := func(method, path, body string) (*httptest.ResponseRecorder, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		out, _ := io.ReadAll(rec.Body)
		return rec, string(out)
	}
	rec, out := do(http.MethodPost, "/docs", `{"name":"a","kind":"text","content":"v1"}`)
	var d diagram
	if rec.Code != 200 || json.Unmarshal([]byte(out), &d) != nil {
		t.Fatal(out)
	}
	for i := 1; i <= 25; i++ {
		rec, out = do(http.MethodPatch, "/docs/"+d.ID, fmt.Sprintf(`{"content":"v%d","revision":%d}`, i+1, i))
		if rec.Code != 200 {
			t.Fatal(i, out)
		}
	}
	if rec, _ = do(http.MethodPatch, "/docs/"+d.ID, `{"content":"stale","revision":1}`); rec.Code != http.StatusConflict {
		t.Fatal("stale save accepted", rec.Code)
	}
	_, out = do(http.MethodGet, "/docs/"+d.ID+"/versions", "")
	var versions []diagram
	if json.Unmarshal([]byte(out), &versions) != nil || len(versions) != keepVersions || versions[0].Content != "v25" {
		t.Fatal(len(versions), out[:100])
	}
	if _, out = do(http.MethodGet, "/docs", ""); strings.Contains(out, "v26") {
		t.Fatal("the list carries contents")
	}
	if rec, _ = do(http.MethodPost, "/docs", `{"name":"b","kind":"exe"}`); rec.Code != 422 {
		t.Fatal(rec.Code)
	}
	if rec, _ = do(http.MethodDelete, "/docs/"+d.ID, ""); rec.Code != 422 {
		t.Fatal("deleted without trashing")
	}

	rec, out = do(http.MethodGet, "/renderer", "")
	policy := rec.Header().Get("Content-Security-Policy")
	for _, want := range []string{"sandbox allow-scripts", "default-src 'none'", "'sha256-"} {
		if !strings.Contains(policy, want) {
			t.Error("renderer policy lacks", want)
		}
	}
	if strings.Contains(policy, "allow-same-origin") || strings.Contains(policy, "connect-src") || !strings.Contains(out, "securityLevel") {
		t.Error("renderer is not sealed:", policy)
	}
}
