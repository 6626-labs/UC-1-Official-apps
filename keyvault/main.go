// Command keyvault keeps a developer's SSH keys and API keys on the UC-1,
// in one vault encrypted with a passphrase. The host browser receives a
// secret only when the person reveals, copies or exports it.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

type app struct {
	store vault.Store
	dir   string
	base  string
	now   func() time.Time

	mu  sync.Mutex // serialises read-modify-write of the vault file
	kdf sync.Mutex // one Argon2 derivation at a time (32 MiB each)

	smu      sync.Mutex // guards sessions and sweep
	sessions *vault.Sessions
	sweep    *time.Timer

	js, css asset
}

type asset struct {
	raw, gz []byte
	hash    string
}

func main() {
	listen := flag.String("listen", web.EnvOr("KEYVAULT_LISTEN", "127.0.0.1:8310"), "listen address")
	state := flag.String("state", web.EnvOr("KEYVAULT_STATE", "keyvaultdata"), "state directory")
	base := flag.String("base", web.EnvOr("KEYVAULT_BASE", "/apps/keyvault/"), "public path of the app")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's 64 MiB limit; an
		// unlock alone needs 32 MiB for Argon2.
		debug.SetMemoryLimit(50 << 20)
	}
	a, err := newApp(*state, *base)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("keyvault listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir, base string) (*app, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	// A power cut during a write leaves a .tmp file next to the vault; the
	// vault itself is either the old or the new version.
	if leftovers, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(leftovers) > 0 {
		for _, f := range leftovers {
			_ = os.Remove(f)
		}
	}
	js, err := loadAssets("static/detect.js", "static/app.js")
	if err != nil {
		return nil, err
	}
	css, err := loadAssets("static/app.css")
	if err != nil {
		return nil, err
	}
	if !strings.HasSuffix(base, "/") {
		base += "/"
	}
	a := &app{
		store: vault.Store{Path: filepath.Join(dir, "vault.json")},
		dir:   dir,
		base:  base,
		now:   time.Now,
		js:    js,
		css:   css,
	}
	a.sessions = a.newSessions(defaultAutoLock * time.Minute)
	return a, nil
}

func (a *app) newSessions(idle time.Duration) *vault.Sessions {
	return &vault.Sessions{Cookie: "uc1_keyvault", Path: a.base, Idle: idle}
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /app.js", func(w http.ResponseWriter, r *http.Request) { a.js.serve(w, r, "text/javascript; charset=utf-8") })
	mux.HandleFunc("GET /app.css", func(w http.ResponseWriter, r *http.Request) { a.css.serve(w, r, "text/css; charset=utf-8") })
	mux.HandleFunc("GET /{$}", a.home)
	mux.HandleFunc("POST /setup", a.setup)
	mux.HandleFunc("POST /unlock", a.unlock)
	mux.HandleFunc("POST /lock", a.lock)
	mux.HandleFunc("POST /erase", a.eraseForm)

	mux.HandleFunc("GET /api/state", a.api(a.apiState))
	mux.HandleFunc("POST /api/ping", a.api(a.apiPing))
	mux.HandleFunc("POST /api/lock", a.apiLock)
	mux.HandleFunc("POST /api/items", a.api(a.apiCreate))
	mux.HandleFunc("PUT /api/items/{id}", a.api(a.apiUpdate))
	mux.HandleFunc("DELETE /api/items/{id}", a.api(a.apiDelete))
	mux.HandleFunc("POST /api/items/{id}/favourite", a.api(a.apiFavourite))
	mux.HandleFunc("POST /api/items/{id}/value", a.api(a.apiValue))
	mux.HandleFunc("POST /api/items/{id}/private", a.api(a.apiPrivate))
	mux.HandleFunc("POST /api/ssh/generate", a.api(a.apiGenerate))
	mux.HandleFunc("POST /api/ssh/import", a.api(a.apiImportKey))
	mux.HandleFunc("POST /api/export", a.api(a.apiExport))
	mux.HandleFunc("POST /api/import", a.api(a.apiImport))
	mux.HandleFunc("GET /api/activity", a.api(a.apiActivity))
	mux.HandleFunc("POST /api/activity/clear", a.api(a.apiClearActivity))
	mux.HandleFunc("PUT /api/settings", a.api(a.apiSettings))
	mux.HandleFunc("POST /api/passphrase", a.api(a.apiPassphrase))
	mux.HandleFunc("POST /api/backup", a.api(a.apiBackup))
	mux.HandleFunc("POST /api/restore", a.api(a.apiRestore))
	mux.HandleFunc("POST /api/erase", a.api(a.apiErase))
	return web.Guard(mux)
}

// ---- sessions -------------------------------------------------------------

func (a *app) currentSessions() *vault.Sessions {
	a.smu.Lock()
	defer a.smu.Unlock()
	return a.sessions
}

// key returns the request's unlocked key and keeps the session alive.
func (a *app) key(r *http.Request) ([]byte, bool) {
	s := a.currentSessions()
	key, ok := s.Key(r)
	if ok {
		a.armSweep(s.Idle)
	}
	return key, ok
}

// armSweep schedules one sweep of idle sessions just after the auto-lock
// time, so keys do not stay in memory once the browser has gone. Nothing
// runs while the vault is locked.
func (a *app) armSweep(idle time.Duration) {
	a.smu.Lock()
	defer a.smu.Unlock()
	if a.sweep != nil {
		a.sweep.Stop()
	}
	a.sweep = time.AfterFunc(idle+5*time.Second, func() { a.currentSessions().Sweep() })
}

// startSession opens a session for key, first applying the vault's
// auto-lock setting: a changed setting replaces the session table, which
// locks other browsers.
func (a *app) startSession(w http.ResponseWriter, key []byte, idle time.Duration) {
	a.smu.Lock()
	if a.sessions.Idle != idle {
		old := a.sessions
		a.sessions = a.newSessions(idle)
		old.EndAll()
	}
	s := a.sessions
	a.smu.Unlock()
	s.Start(w, key)
	a.armSweep(idle)
}

// kdfDone ends an Argon2 derivation and hands its 32 MiB back to the
// system at once, so the app idles small between unlocks.
func (a *app) kdfDone() {
	a.kdf.Unlock()
	debug.FreeOSMemory()
}

func (a *app) endAll() {
	a.currentSessions().EndAll()
}

// ---- pages ----------------------------------------------------------------

func (a *app) home(w http.ResponseWriter, r *http.Request) {
	if !a.store.Exists() {
		a.render(w, http.StatusOK, page{Mode: "setup"})
		return
	}
	if _, ok := a.key(r); !ok {
		a.render(w, http.StatusOK, page{Mode: "unlock", Notice: notices[r.URL.Query().Get("m")]})
		return
	}
	a.render(w, http.StatusOK, page{Mode: "app", User: userName(r)})
}

var notices = map[string]string{
	"locked": "Locked. Your keys are encrypted on this UC-1.",
	"erased": "The vault was erased.",
}

func (a *app) setup(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	if a.store.Exists() {
		redirect(w, "./")
		return
	}
	pass := r.PostForm.Get("passphrase")
	if pass != r.PostForm.Get("confirm") {
		a.render(w, http.StatusUnprocessableEntity, page{Mode: "setup", Err: "The two passphrases do not match. Type them again."})
		return
	}
	if len(pass) < 8 {
		a.render(w, http.StatusUnprocessableEntity, page{Mode: "setup", Err: "Use a passphrase of at least 8 characters."})
		return
	}
	a.kdf.Lock()
	a.mu.Lock()
	d := newData()
	d.log(a.now(), "created vault", nil, "")
	key, err := a.store.Create(pass, d)
	a.mu.Unlock()
	a.kdfDone()
	if err != nil {
		log.Printf("setup: %v", err)
		a.render(w, http.StatusInternalServerError, page{Mode: "setup", Err: "The vault could not be created. Try again."})
		return
	}
	a.startSession(w, key, d.Settings.autoLock())
	redirect(w, "./")
}

func (a *app) unlock(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	key, d, err := a.open(r.PostForm.Get("passphrase"))
	if err != nil {
		a.render(w, http.StatusUnprocessableEntity, page{Mode: "unlock", Err: err.Error()})
		return
	}
	a.startSession(w, key, d.Settings.autoLock())
	redirect(w, "./")
}

// open checks a passphrase against the vault and returns its key and data.
// The error is a sentence for the person.
func (a *app) open(pass string) ([]byte, data, error) {
	var d data
	if a.currentSessions().Throttled() {
		return nil, d, inputError("Wait a moment and try again.")
	}
	a.kdf.Lock()
	key, err := a.store.Unlock(pass)
	a.kdfDone()
	if err != nil {
		if err == vault.ErrWrongPassphrase {
			a.currentSessions().Failed()
			return nil, d, inputError("That passphrase does not open the vault. Check Caps Lock and try again.")
		}
		log.Printf("unlock: %v", err)
		return nil, d, inputError("The vault file could not be read. Restore a backup, or erase the vault and start again.")
	}
	if err := a.store.Load(key, &d); err != nil || d.check() != nil {
		vault.Zero(key)
		return nil, d, inputError("The vault file could not be read. Restore a backup, or erase the vault and start again.")
	}
	return key, d, nil
}

func (a *app) lock(w http.ResponseWriter, r *http.Request) {
	a.currentSessions().End(w, r)
	redirect(w, "./?m=locked")
}

// eraseForm erases the vault from the unlock page, for a forgotten
// passphrase.
func (a *app) eraseForm(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	if r.PostForm.Get("confirm") != "ERASE" {
		a.render(w, http.StatusUnprocessableEntity, page{Mode: "unlock", Err: "Type ERASE in capitals to erase the vault."})
		return
	}
	if err := a.erase(); err != nil {
		a.render(w, http.StatusInternalServerError, page{Mode: "unlock", Err: "The vault could not be erased. Try again."})
		return
	}
	redirect(w, "./?m=erased")
}

func (a *app) erase() error {
	a.mu.Lock()
	err := a.store.Erase()
	a.mu.Unlock()
	a.endAll()
	if err != nil {
		log.Printf("erase: %v", err)
	}
	return err
}

// ---- static assets --------------------------------------------------------

// loadAssets joins embedded files into one asset with a gzipped copy and a
// content hash for its cache-busting URL.
func loadAssets(names ...string) (asset, error) {
	var raw []byte
	for _, n := range names {
		b, err := static.ReadFile(n)
		if err != nil {
			return asset{}, err
		}
		raw = append(raw, b...)
		raw = append(raw, '\n')
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	_, _ = zw.Write(raw)
	_ = zw.Close()
	sum := sha256.Sum256(raw)
	return asset{raw: raw, gz: gz.Bytes(), hash: hex.EncodeToString(sum[:8])}, nil
}

// serve sends a bundle file. It is the same public code for everyone, so
// unlike vault data it may be cached; the URL carries its hash.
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

// userName is the signed-in person's name for the suggested key comment.
func userName(r *http.Request) string {
	u := r.Header.Get("X-Platform-Username")
	if u == "" || len(u) > 64 {
		return ""
	}
	for _, c := range u {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.') {
			return ""
		}
	}
	return u
}

// ---- helpers --------------------------------------------------------------

func parseForm(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "form", http.StatusBadRequest)
		return false
	}
	return true
}

func redirect(w http.ResponseWriter, to string) {
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusSeeOther)
}
