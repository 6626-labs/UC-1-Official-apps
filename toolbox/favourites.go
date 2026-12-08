// Favourite tools are kept on the device, so they follow it to any computer.
// Only tool names are stored, never anything typed into a tool.
package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

var toolID = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

type favourites struct {
	mu   sync.Mutex
	path string
}

func (f *favourites) get(w http.ResponseWriter, _ *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	data, err := os.ReadFile(f.path)
	if os.IsNotExist(err) {
		data = []byte("[]")
	} else if err != nil {
		http.Error(w, "cannot read favourites", http.StatusInternalServerError)
		return
	}
	_, _ = w.Write(data)
}

func (f *favourites) put(w http.ResponseWriter, r *http.Request) {
	web.Headers(w, web.NoScript)
	var ids []string
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&ids); err != nil || len(ids) > 200 {
		http.Error(w, "bad list", http.StatusBadRequest)
		return
	}
	for _, id := range ids {
		if !toolID.MatchString(id) {
			http.Error(w, "bad tool name", http.StatusBadRequest)
			return
		}
	}
	data, _ := json.Marshal(ids)
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(f.path), 0o700); err != nil || web.AtomicWrite(f.path, data, 0o600) != nil {
		http.Error(w, "cannot save favourites", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
