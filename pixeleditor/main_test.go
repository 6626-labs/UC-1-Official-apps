package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func call(t *testing.T, h http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var r *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(raw)
	} else {
		r = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, r)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder, v any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
		t.Fatalf("decode: %v (body %q)", err, rec.Body.String())
	}
}

func TestSpriteLifecycle(t *testing.T) {
	h := handler(t.TempDir())

	rec := call(t, h, "POST", "/sprites", map[string]any{"name": "Blob", "width": 16, "height": 16})
	if rec.Code != http.StatusOK {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var made sprite
	decode(t, rec, &made)
	if made.ID == "" || made.Revision != 0 || len(made.Frames) != 1 {
		t.Fatalf("unexpected new sprite: %+v", made)
	}

	rec = call(t, h, "GET", "/sprites", nil)
	var list []summary
	decode(t, rec, &list)
	if len(list) != 1 || list[0].Name != "Blob" || list[0].Frames != 1 {
		t.Fatalf("list: %+v", list)
	}

	rec = call(t, h, "GET", "/sprites/"+made.ID, nil)
	var doc sprite
	decode(t, rec, &doc)
	doc.Frames = append(doc.Frames, frame{Cels: []string{blank(16, 16)}})
	doc.Revision = 0
	rec = call(t, h, "PUT", "/sprites/"+made.ID, doc)
	if rec.Code != http.StatusOK {
		t.Fatalf("save: %d %s", rec.Code, rec.Body.String())
	}
	var saved sprite
	decode(t, rec, &saved)
	if saved.Revision != 1 || len(saved.Frames) != 2 {
		t.Fatalf("saved: rev %d frames %d", saved.Revision, len(saved.Frames))
	}

	// A second copy saved from the old revision is refused.
	rec = call(t, h, "PUT", "/sprites/"+made.ID, doc)
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale save: want 409, got %d", rec.Code)
	}

	rec = call(t, h, "POST", "/sprites", map[string]any{"from": made.ID, "name": "Blob copy"})
	if rec.Code != http.StatusOK {
		t.Fatalf("duplicate: %d %s", rec.Code, rec.Body.String())
	}

	rec = call(t, h, "DELETE", "/sprites/"+made.ID, nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete: %d", rec.Code)
	}
	rec = call(t, h, "GET", "/sprites/"+made.ID, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("get after delete: want 404, got %d", rec.Code)
	}
}

func TestRejectsBadPixelsAndSizes(t *testing.T) {
	h := handler(t.TempDir())
	rec := call(t, h, "POST", "/sprites", map[string]any{"name": "Big", "width": 65, "height": 16})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("size 65: want 422, got %d", rec.Code)
	}
	rec = call(t, h, "POST", "/sprites", map[string]any{"name": "Tiny", "width": 8, "height": 8})
	var made sprite
	decode(t, rec, &made)

	doc := made
	doc.Frames = []frame{{Cels: []string{"AAAA"}}} // not 8 x 8 x 4 bytes
	rec = call(t, h, "PUT", "/sprites/"+made.ID, doc)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("short cel: want 422, got %d", rec.Code)
	}

	doc = made
	doc.Palette = []string{"not a colour"}
	rec = call(t, h, "PUT", "/sprites/"+made.ID, doc)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bad palette: want 422, got %d", rec.Code)
	}

	doc = made
	doc.Width = 16
	rec = call(t, h, "PUT", "/sprites/"+made.ID, doc)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("resize: want 422, got %d", rec.Code)
	}
}

func TestBadIDsAreNotFound(t *testing.T) {
	h := handler(t.TempDir())
	for _, id := range []string{"x", "../../etc/passwd", strings.Repeat("a", 16) + "/../"} {
		rec := call(t, h, "GET", "/sprites/"+id, nil)
		// The mux may redirect a path with dots; what matters is that no
		// sprite is returned.
		if rec.Code == http.StatusOK {
			t.Fatalf("id %q: got a sprite", id)
		}
	}
}

func TestPageHasTheSharedBar(t *testing.T) {
	h := handler(t.TempDir())
	rec := call(t, h, "GET", "/", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `class="uc-bar"`) {
		t.Fatalf("page: %d, bar missing", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "<!--bar-->") {
		t.Fatal("bar placeholder not replaced")
	}
}
