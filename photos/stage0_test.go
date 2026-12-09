package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strconv"
	"testing"
	"time"
)

// TestStage0Scale measures a large library. It runs only when
// PHOTOS_STAGE0 holds the number of photos to create, for example 10000.
func TestStage0Scale(t *testing.T) {
	n, _ := strconv.Atoi(os.Getenv("PHOTOS_STAGE0"))
	if n == 0 {
		t.Skip("set PHOTOS_STAGE0=10000 to run")
	}
	root := t.TempDir()
	st, _ := openStore(root)
	l, _ := st.lib("alice")
	base := time.Date(2020, 1, 1, 9, 0, 0, 0, time.UTC)
	for i := 0; i < n; i++ {
		id := fmt.Sprintf("%016d", i)
		it := &item{
			ID: id, Name: fmt.Sprintf("IMG_%05d.JPG", i), Kind: "image", Mime: "image/jpeg",
			Size: 4_200_000, Taken: base.Add(time.Duration(i) * time.Minute).Format("2006-01-02T15:04"),
			Added: base.Format(time.RFC3339), SHA256: fmt.Sprintf("%064x", i), Camera: "Canon EOS R7",
			Thumb: true,
		}
		l.items[id] = it
		l.bySHA[it.SHA256] = id
		l.save(it)
	}

	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	start := time.Now()
	reopened, _ := openStore(root)
	l2, err := reopened.lib("alice")
	if err != nil {
		t.Fatal(err)
	}
	loadTime := time.Since(start)
	runtime.GC()
	runtime.ReadMemStats(&after)

	h := (&app{store: reopened}).handler()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("X-Platform-User-Id", "alice")
	rec := httptest.NewRecorder()
	t0 := time.Now()
	h.ServeHTTP(rec, req)
	pageTime := time.Since(t0)

	t.Logf("photos=%d load=%v heap_after_load=%.1f MB (before %.1f MB) timeline=%v page=%.1f MB",
		len(l2.items), loadTime,
		float64(after.HeapAlloc)/1e6, float64(before.HeapAlloc)/1e6,
		pageTime, float64(rec.Body.Len())/1e6)
}
