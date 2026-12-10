// Package web holds the small pieces every official app shares: listen and
// state flags from the environment, the container health check, security
// headers, a same-origin guard for state-changing requests and the base
// stylesheet that matches the UC-1 dashboard.
package web

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

// EnvOr returns the environment value for key, or fallback when it is unset.
func EnvOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// HealthCheck asks the app's own /healthz on loopback and returns a process
// exit code: 0 healthy, 1 not. The container health command calls the
// binary with --health, because the images have no shell or curl.
func HealthCheck(listen string) int {
	_, port, err := net.SplitHostPort(listen)
	if err != nil {
		return 1
	}
	client := &http.Client{Timeout: 2 * time.Second}
	res, err := client.Get("http://" + net.JoinHostPort("127.0.0.1", port) + "/healthz")
	if err != nil {
		return 1
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

// Healthz answers the health probe.
func Healthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte("ok\n"))
}

// Serve runs handler on listen with the timeouts every app uses.
func Serve(listen string, handler http.Handler) error {
	srv := &http.Server{
		Addr:              listen,
		Handler:           Guard(handler),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	return srv.ListenAndServe()
}

// CSP values. Pages without scripts use NoScript; pages that load the app's
// own scripts use SelfScript. Inline scripts are never allowed.
const (
	NoScript   = "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"
	SelfScript = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"
)

// Headers sets the headers every response from an official app carries.
// Nothing an app serves may be cached by the host: the host is not trusted
// to keep a copy.
func Headers(w http.ResponseWriter, csp string) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", csp)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
}

// Guard rejects state-changing requests that a browser marks as coming from
// another site. The platform SSO cookie would otherwise ride along on a
// cross-site form post. Requests without Sec-Fetch-Site (command-line
// clients such as git) are let through: they carry no ambient browser
// credentials unless the user put them there.
func Guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Serve already guards every app; an app that wraps its own handler
		// too must not get the checks (and the page buffering) twice.
		if r.Context().Value(guardedKey{}) != nil {
			next.ServeHTTP(w, r)
			return
		}
		r = r.WithContext(context.WithValue(r.Context(), guardedKey{}, true))
		if serveFont(w, r) {
			return
		}
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
				http.Error(w, "cross-site request refused", http.StatusForbidden)
				return
			}
		}
		embed := r.Header.Get("Sec-Fetch-Dest") == "iframe" && (r.Method == http.MethodGet || r.Method == http.MethodPost)
		scheme := SchemeFromRequest(r)
		if embed || scheme != "" {
			ew := &embedWriter{ResponseWriter: w, embed: embed, scheme: scheme}
			next.ServeHTTP(ew, r)
			ew.finish()
			return
		}
		next.ServeHTTP(w, r)
	})
}

type guardedKey struct{}

// embedWriter marks HTML pages shown inside the dashboard (an iframe) with
// <body data-embed>, so the shared style hides the app's own way back to the
// dashboard: the dashboard's bar is already above it. It also puts the
// dashboard's colour scheme on <html data-scheme> (schemes.go). Other
// responses pass through untouched.
type embedWriter struct {
	http.ResponseWriter
	embed   bool
	scheme  string
	status  int
	html    bool
	decided bool
	buf     []byte
}

func (e *embedWriter) decide() {
	if e.decided {
		return
	}
	e.decided = true
	e.html = strings.HasPrefix(e.Header().Get("Content-Type"), "text/html") && e.Header().Get("Content-Encoding") == ""
	if e.html {
		e.Header().Del("Content-Length")
	} else if e.status != 0 {
		e.ResponseWriter.WriteHeader(e.status)
	}
}

func (e *embedWriter) WriteHeader(status int) {
	if e.decided {
		return
	}
	e.status = status
	if status < 200 || status >= 300 || e.Header().Get("Content-Type") == "" {
		// Redirects and errors go straight out.
		e.decided = true
		e.ResponseWriter.WriteHeader(status)
		return
	}
	e.decide()
}

func (e *embedWriter) Write(p []byte) (int, error) {
	if !e.decided {
		if e.Header().Get("Content-Type") == "" {
			e.Header().Set("Content-Type", http.DetectContentType(p))
		}
		e.decide()
	}
	if !e.html {
		return e.ResponseWriter.Write(p)
	}
	e.buf = append(e.buf, p...)
	return len(p), nil
}

func (e *embedWriter) finish() {
	if !e.html {
		return
	}
	out := e.buf
	if e.embed {
		out = bytes.Replace(out, []byte("<body"), []byte("<body data-embed"), 1)
	}
	if e.scheme != "" {
		out = bytes.Replace(out, []byte("<html"), []byte(`<html data-scheme="`+e.scheme+`"`), 1)
	}
	if e.status != 0 {
		e.ResponseWriter.WriteHeader(e.status)
	}
	_, _ = e.ResponseWriter.Write(out)
}

// NewID returns a random URL-safe identifier.
func NewID() string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(buf)
}

// AtomicWrite writes data to path through a temporary file and a rename, so
// an abrupt power loss leaves either the old file or the new one.
func AtomicWrite(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
