package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// seed adds n photos for alice through the real upload path.
func seed(t *testing.T, h http.Handler, n int) []string {
	t.Helper()
	var ids []string
	for i := 0; i < n; i++ {
		data := sampleJPEG(t)
		data[len(data)-2-i] ^= byte(i + 1) // make each file different
		id := startUpload(t, h, "alice", "IMG_"+string(rune('A'+i))+".jpg", len(data), "2026-12-0"+string(rune('1'+i))+"T10:00")
		do(t, h, "PUT", "/api/uploads/"+id+"?offset=0", "alice", data, nil)
		var fin struct{ ID string }
		json.Unmarshal(do(t, h, "POST", "/api/uploads/"+id+"/finish", "alice", nil, nil).Body.Bytes(), &fin)
		ids = append(ids, fin.ID)
	}
	return ids
}

func form(vals url.Values) []byte { return []byte(vals.Encode()) }

func TestAlbumsAndSearch(t *testing.T) {
	h, _ := newTestApp(t)
	ids := seed(t, h, 3)
	formType := map[string]string{"Content-Type": "application/x-www-form-urlencoded"}

	rec := do(t, h, "POST", "/albums", "alice", form(url.Values{"name": {"Lake weekend"}}), formType)
	if rec.Code != http.StatusSeeOther || !strings.Contains(rec.Header().Get("Location"), "albums?id=") {
		t.Fatalf("create album: %d %s", rec.Code, rec.Header().Get("Location"))
	}
	albumID := rec.Header().Get("Location")[strings.Index(rec.Header().Get("Location"), "albums?id=")+len("albums?id="):]

	// Adding a photo to an album does not copy it: it stays one photo.
	do(t, h, "POST", "/album/add", "alice", form(url.Values{"album": {albumID}, "ids": {ids[0], ids[1]}, "back": {"./"}}), formType)
	page := do(t, h, "GET", "/albums?id="+albumID, "alice", nil, nil).Body.String()
	if strings.Count(page, `class="p-link"`) != 2 {
		t.Fatalf("album should hold 2 photos")
	}
	if strings.Count(do(t, h, "GET", "/", "alice", nil, nil).Body.String(), `class="p-link"`) != 3 {
		t.Fatal("album membership changed the timeline")
	}

	// Search finds an album name and a camera.
	if !strings.Contains(do(t, h, "GET", "/?q=lake", "alice", nil, nil).Body.String(), `class="p-link"`) {
		t.Fatal("search did not find the album")
	}
	if strings.Count(do(t, h, "GET", "/?q=canon", "alice", nil, nil).Body.String(), `class="p-link"`) != 3 {
		t.Fatal("search did not find the camera")
	}
	if !strings.Contains(do(t, h, "GET", "/?q=zzzz", "alice", nil, nil).Body.String(), "No photos match.") {
		t.Fatal("empty search result not explained")
	}

	// Removing from the album keeps the photo; deleting the album keeps photos too.
	do(t, h, "POST", "/album/remove", "alice", form(url.Values{"album": {albumID}, "ids": {ids[0]}, "back": {"albums?id=" + albumID}}), formType)
	if strings.Count(do(t, h, "GET", "/albums?id="+albumID, "alice", nil, nil).Body.String(), `class="p-link"`) != 1 {
		t.Fatal("remove from album failed")
	}
	do(t, h, "POST", "/album/delete", "alice", form(url.Values{"album": {albumID}}), formType)
	if strings.Count(do(t, h, "GET", "/", "alice", nil, nil).Body.String(), `class="p-link"`) != 3 {
		t.Fatal("deleting an album removed photos")
	}
}

func TestEveryPageRenders(t *testing.T) {
	h, _ := newTestApp(t)
	if rec := do(t, h, "GET", "/", "nobody-yet", nil, nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), "No photos here yet.") {
		t.Fatalf("empty library: %d", rec.Code)
	}
	ids := seed(t, h, 2)
	formType := map[string]string{"Content-Type": "application/x-www-form-urlencoded"}
	do(t, h, "POST", "/albums", "alice", form(url.Values{"name": {"Trip"}}), formType)
	do(t, h, "POST", "/delete", "alice", form(url.Values{"ids": {ids[1]}, "back": {"./"}}), formType)

	pages := []string{
		"/", "/favourites", "/trash", "/albums", "/newalbum",
		"/view?id=" + ids[0], "/details?id=" + ids[0],
		"/export?ids=" + ids[0] + "&ids=" + ids[1],
		"/api/status", "/api/uploads",
	}
	for _, p := range pages {
		rec := do(t, h, "GET", p, "alice", nil, nil)
		if rec.Code != 200 && rec.Code != 303 {
			t.Fatalf("%s: %d %s", p, rec.Code, rec.Body.String()[:min(200, rec.Body.Len())])
		}
		if strings.Contains(rec.Body.String(), "{{") || strings.Contains(rec.Body.String(), "<no value>") {
			t.Fatalf("%s: unrendered template output", p)
		}
	}
	if !strings.Contains(do(t, h, "GET", "/trash", "alice", nil, nil).Body.String(), "Restore") {
		t.Fatal("trash page lacks restore")
	}
	if !strings.Contains(do(t, h, "GET", "/albums", "alice", nil, nil).Body.String(), "Trip") {
		t.Fatal("album list lacks the album")
	}
}
