package vault

import (
	"net/http"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Sessions maps a browser cookie to an unlocked key. A session ends after
// Idle without a request, on Lock, or when the app restarts.
type Sessions struct {
	Cookie string        // cookie name, unique per app
	Path   string        // the app's public path, e.g. /apps/authenticator/
	Idle   time.Duration // idle timeout

	mu       sync.Mutex
	open     map[string]*session
	lastFail time.Time
}

type session struct {
	key  []byte
	seen time.Time
}

// Start stores key under a new session cookie.
func (s *Sessions) Start(w http.ResponseWriter, key []byte) {
	id := web.NewID()
	s.mu.Lock()
	if s.open == nil {
		s.open = map[string]*session{}
	}
	s.open[id] = &session{key: key, seen: time.Now()}
	s.mu.Unlock()
	http.SetCookie(w, &http.Cookie{Name: s.Cookie, Value: id, Path: s.Path, HttpOnly: true, SameSite: http.SameSiteStrictMode})
}

// Key returns the key for the request's session and refreshes its idle timer.
func (s *Sessions) Key(r *http.Request) ([]byte, bool) {
	c, err := r.Cookie(s.Cookie)
	if err != nil {
		return nil, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ses, ok := s.open[c.Value]
	if !ok {
		return nil, false
	}
	if time.Since(ses.seen) > s.Idle {
		Zero(ses.key)
		delete(s.open, c.Value)
		return nil, false
	}
	ses.seen = time.Now()
	return ses.key, true
}

// End closes the request's session and clears its cookie.
func (s *Sessions) End(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(s.Cookie); err == nil {
		s.mu.Lock()
		if ses, ok := s.open[c.Value]; ok {
			Zero(ses.key)
			delete(s.open, c.Value)
		}
		s.mu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{Name: s.Cookie, Value: "", Path: s.Path, MaxAge: -1, HttpOnly: true, SameSite: http.SameSiteStrictMode})
}

// EndAll closes every session, for example after the vault is erased.
func (s *Sessions) EndAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, ses := range s.open {
		Zero(ses.key)
		delete(s.open, id)
	}
}

// Sweep drops idle sessions. Apps call it from a ticker so keys do not
// linger in memory after the browser goes away.
func (s *Sessions) Sweep() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, ses := range s.open {
		if time.Since(ses.seen) > s.Idle {
			Zero(ses.key)
			delete(s.open, id)
		}
	}
}

// Throttled reports whether an unlock attempt should be refused because the
// previous one failed less than two seconds ago.
func (s *Sessions) Throttled() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return time.Since(s.lastFail) < 2*time.Second
}

// Failed records a failed unlock attempt.
func (s *Sessions) Failed() {
	s.mu.Lock()
	s.lastFail = time.Now()
	s.mu.Unlock()
}
