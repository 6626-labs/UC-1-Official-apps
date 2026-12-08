package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestItems(t *testing.T) {
	h := handler(t.TempDir())
	do := func(method, path, body string) (int, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec.Code, rec.Body.String()
	}
	code, body := do(http.MethodPost, "/items", `{"tool":"carry","name":"n","data":{"in":"hello"}}`)
	var made struct{ ID string }
	if code != http.StatusOK || json.Unmarshal([]byte(body), &made) != nil {
		t.Fatal(code, body)
	}
	if _, body = do(http.MethodGet, "/items", ""); strings.Contains(body, "hello") || !strings.Contains(body, made.ID) {
		t.Fatal(body)
	}
	if _, body = do(http.MethodGet, "/items/"+made.ID, ""); !strings.Contains(body, "hello") {
		t.Fatal(body)
	}
	if code, _ = do(http.MethodPost, "/items", `{"tool":"carry","name":"k","data":{"in":"-----BEGIN RSA PRIVATE KEY-----"}}`); code != http.StatusUnprocessableEntity {
		t.Fatal("private key saved", code)
	}
	if code, _ = do(http.MethodGet, "/items/..%2f..%2fetc", ""); code != http.StatusNotFound {
		t.Fatal(code)
	}
	if code, _ = do(http.MethodDelete, "/items", ""); code != http.StatusNoContent {
		t.Fatal(code)
	}
	if _, body = do(http.MethodGet, "/items", ""); strings.TrimSpace(body) != "[]" {
		t.Fatal(body)
	}
}
