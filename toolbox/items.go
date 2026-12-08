// Saved items: what the owner explicitly chose to keep, one file each.
package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	maxItem  = 256 << 10
	maxItems = 500
	maxTotal = 20 << 20
)

type item struct {
	ID    string            `json:"id"`
	Tool  string            `json:"tool"`
	Name  string            `json:"name"`
	Case  string            `json:"case,omitempty"`
	Saved string            `json:"saved"`
	Data  map[string]string `json:"data,omitempty"`
}

type items struct {
	mu  sync.Mutex
	dir string
}

var itemID = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)

// Refused even if the page failed to notice: secrets belong in Key Vault.
var secretText = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY`)

func (s *items) all() (list []item, total int64, err error) {
	entries, err := os.ReadDir(s.dir)
	if os.IsNotExist(err) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(s.dir, e.Name()))
		var it item
		// A damaged file is skipped, not allowed to hide the others.
		if err != nil || json.Unmarshal(raw, &it) != nil {
			continue
		}
		total += int64(len(raw))
		list = append(list, it)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Saved > list[j].Saved })
	return list, total, nil
}

func (s *items) routes(mux *http.ServeMux) {
	handle := func(pattern string, fn http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			web.Headers(w, web.NoScript)
			s.mu.Lock()
			defer s.mu.Unlock()
			fn(w, r)
		})
	}
	reply := func(w http.ResponseWriter, v any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	handle("GET /items", func(w http.ResponseWriter, _ *http.Request) {
		list, _, err := s.all()
		if err != nil {
			http.Error(w, "cannot read saved items", http.StatusInternalServerError)
			return
		}
		// The list carries no contents.
		for i := range list {
			list[i].Data = nil
		}
		reply(w, append([]item{}, list...))
	})
	handle("GET /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !itemID.MatchString(r.PathValue("id")) {
			http.NotFound(w, r)
			return
		}
		raw, err := os.ReadFile(filepath.Join(s.dir, r.PathValue("id")+".json"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(raw)
	})
	handle("POST /items", func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxItem))
		var it item
		if err != nil || json.Unmarshal(body, &it) != nil {
			http.Error(w, "an item is limited to 256 KB", http.StatusBadRequest)
			return
		}
		if !toolID.MatchString(it.Tool) || it.Name == "" || len(it.Name) > 120 || len(it.Case) > 120 {
			http.Error(w, "give the item a name of up to 120 characters", http.StatusBadRequest)
			return
		}
		for _, v := range it.Data {
			if secretText.MatchString(v) {
				http.Error(w, "private keys are not saved here; use Key Vault", http.StatusUnprocessableEntity)
				return
			}
		}
		list, total, err := s.all()
		if err != nil || len(list) >= maxItems || total+int64(len(body)) > maxTotal {
			http.Error(w, "saved items are full; delete some first", http.StatusInsufficientStorage)
			return
		}
		it.ID, it.Saved = web.NewID(), time.Now().UTC().Format(time.RFC3339Nano)
		raw, _ := json.Marshal(it)
		if os.MkdirAll(s.dir, 0o700) != nil || web.AtomicWrite(filepath.Join(s.dir, it.ID+".json"), raw, 0o600) != nil {
			http.Error(w, "cannot save", http.StatusInternalServerError)
			return
		}
		reply(w, map[string]string{"id": it.ID})
	})
	handle("DELETE /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !itemID.MatchString(r.PathValue("id")) || os.Remove(filepath.Join(s.dir, r.PathValue("id")+".json")) != nil {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handle("DELETE /items", func(w http.ResponseWriter, _ *http.Request) {
		if err := os.RemoveAll(s.dir); err != nil {
			http.Error(w, "cannot delete", http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
