// Command email is the UC-1 Mail app: several mail accounts (IMAP and SMTP)
// in an Apple Mail-like page, with messages saved on the device to read
// offline. Credentials stay on the UC-1; the browser never gets them back.
//
// The server only connects to mail servers while someone uses the app and
// closes idle connections after a few minutes. Rendering and editing run in
// the browser.
package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"strconv"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// pageCSP is the main page's policy: the app's own script and styles, and
// the reading frame from the app itself.
const pageCSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"

type app struct {
	store  *store
	pool   *pool
	flows  oauthFlows
	roles  roleCache
	bodies bodyCache
	js     asset
	css    asset
}

type asset struct {
	raw, gz []byte
	hash    string
}

func main() {
	listen := flag.String("listen", web.EnvOr("EMAIL_LISTEN", "127.0.0.1:8311"), "listen address")
	state := flag.String("state", web.EnvOr("EMAIL_STATE", "emaildata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's 96 MiB limit.
		debug.SetMemoryLimit(64 << 20)
	}
	a, err := newApp(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("mail listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir string) (*app, error) {
	s, err := openStore(dir)
	if err != nil {
		return nil, err
	}
	a := &app{store: s}
	a.pool = newPool(a.dialIMAP)
	if a.js, err = loadAsset("static/app.js"); err != nil {
		return nil, err
	}
	if a.css, err = loadAsset("static/app.css"); err != nil {
		return nil, err
	}
	return a, nil
}

func logf(format string, args ...any) { log.Printf(format, args...) }

func loadAsset(name string) (asset, error) {
	raw, err := static.ReadFile(name)
	if err != nil {
		return asset{}, err
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	_, _ = zw.Write(raw)
	_ = zw.Close()
	sum := sha256.Sum256(raw)
	return asset{raw: raw, gz: gz.Bytes(), hash: hex.EncodeToString(sum[:8])}, nil
}

// serve sends a bundle file. It is the same public code for everyone, so it
// may be cached; its URL carries its hash.
func (s asset) serve(w http.ResponseWriter, r *http.Request, typ string) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Vary", "Accept-Encoding")
	body := s.raw
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		body = s.gz
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	_, _ = w.Write(body)
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.index)
	mux.HandleFunc("GET /static/app.js", func(w http.ResponseWriter, r *http.Request) { a.js.serve(w, r, "text/javascript; charset=utf-8") })
	mux.HandleFunc("GET /static/app.css", func(w http.ResponseWriter, r *http.Request) { a.css.serve(w, r, "text/css; charset=utf-8") })
	mux.HandleFunc("GET /LICENSES.txt", func(w http.ResponseWriter, _ *http.Request) {
		data, _ := static.ReadFile("static/LICENSES.txt")
		web.Headers(w, web.NoScript)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write(data)
	})
	a.routes(mux)
	return web.Guard(mux)
}

// ---- JSON helpers ----------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	var u *uerr
	if errors.As(err, &u) {
		writeJSON(w, u.status, map[string]string{"error": u.msg})
		return
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		writeJSON(w, 504, map[string]string{"error": "That took too long. Check the connection and try again."})
		return
	}
	log.Printf("error: %v", err)
	writeJSON(w, 500, map[string]string{"error": "The UC-1 could not do that. Try again; if it keeps failing, restart the app."})
}

const maxJSON = 2*maxBodyHTML + (1 << 20)

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "JSON expected."})
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxJSON))
	if err := dec.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeJSON(w, 413, map[string]string{"error": "The request is too large."})
			return false
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request could not be read."})
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(r.Body, 1<<10))
	return true
}
