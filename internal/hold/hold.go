// Package hold keeps a processed file in memory for a single download, so a
// result page can show what happened and offer the file. Nothing touches
// disk. Entries expire after a few minutes and are dropped once fetched.
package hold

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Store holds at most MaxBytes across all entries.
type Store struct {
	MaxBytes int
	TTL      time.Duration

	mu    sync.Mutex
	items map[string]item
}

type item struct {
	name, ctype string
	data        []byte
	expires     time.Time
}

// Put stores data and returns its one-time id, or "" when it does not fit.
func (s *Store) Put(name, ctype string, data []byte) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items == nil {
		s.items = map[string]item{}
	}
	now := time.Now()
	total := 0
	for id, it := range s.items {
		if now.After(it.expires) {
			delete(s.items, id)
			continue
		}
		total += len(it.data)
	}
	// Drop the oldest entries until the new one fits.
	for total+len(data) > s.MaxBytes && len(s.items) > 0 {
		var oldest string
		for id, it := range s.items {
			if oldest == "" || it.expires.Before(s.items[oldest].expires) {
				oldest = id
			}
		}
		total -= len(s.items[oldest].data)
		delete(s.items, oldest)
	}
	if len(data) > s.MaxBytes {
		return ""
	}
	id := web.NewID()
	s.items[id] = item{name: name, ctype: ctype, data: data, expires: now.Add(s.TTL)}
	return id
}

// Serve writes the held file for ?id= as an attachment and forgets it.
func (s *Store) Serve(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	s.mu.Lock()
	it, ok := s.items[id]
	if ok {
		delete(s.items, id)
	}
	s.mu.Unlock()
	if !ok || time.Now().After(it.expires) {
		http.Error(w, "This download has expired or was already used. Run the action again.", http.StatusGone)
		return
	}
	web.Headers(w, web.NoScript)
	if it.ctype == "" {
		it.ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", it.ctype)
	w.Header().Set("Content-Length", strconv.Itoa(len(it.data)))
	w.Header().Set("Content-Disposition", Attachment(it.name))
	_, _ = w.Write(it.data)
}

// Attachment builds a Content-Disposition value with a safe file name.
func Attachment(name string) string {
	safe := make([]rune, 0, len(name))
	for _, r := range name {
		switch {
		case r < 0x20, r == '"', r == '\\', r == '/', r == 0x7f:
			safe = append(safe, '_')
		default:
			safe = append(safe, r)
		}
	}
	if len(safe) == 0 {
		safe = []rune("download")
	}
	s := string(safe)
	ascii := make([]byte, 0, len(s))
	for _, r := range s {
		if r < 0x80 {
			ascii = append(ascii, byte(r))
		} else {
			ascii = append(ascii, '_')
		}
	}
	return `attachment; filename="` + string(ascii) + `"; filename*=UTF-8''` + pathEscape(s)
}

func pathEscape(s string) string {
	const hex = "0123456789ABCDEF"
	var b []byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '-' || c == '_' {
			b = append(b, c)
		} else {
			b = append(b, '%', hex[c>>4], hex[c&15])
		}
	}
	return string(b)
}
