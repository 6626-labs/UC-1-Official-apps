// Command journal is a private daily journal on the UC-1: encrypted entries
// with photos, layouts you choose, moods, habits, prompts and statistics.
// Everything is sealed with a passphrase on this device.
package main

import (
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// autoLock is how long an unlocked journal stays open without a request.
const autoLock = 10 * time.Minute

type app struct {
	dir   string
	store vault.Store
	base  string
	now   func() time.Time

	mu  sync.Mutex // serialises read-modify-write of the vault and photos
	kdf sync.Mutex // one Argon2 derivation at a time (32 MiB each)

	smu      sync.Mutex
	sessions *vault.Sessions
}

func main() {
	listen := flag.String("listen", web.EnvOr("JOURNAL_LISTEN", "127.0.0.1:8312"), "listen address")
	state := flag.String("state", web.EnvOr("JOURNAL_STATE", "journaldata"), "state directory")
	base := flag.String("base", web.EnvOr("JOURNAL_BASE", "/apps/journal/"), "public path of the app")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		// Collect garbage well before the container's 64 MiB limit; an
		// unlock needs 32 MiB for Argon2 and a photo upload up to 10 MiB.
		debug.SetMemoryLimit(48 << 20)
	}
	a, err := newApp(*state, *base, time.Now)
	if err != nil {
		log.Fatal(err)
	}
	go a.sweepLoop()
	log.Printf("journal listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(dir, base string, now func() time.Time) (*app, error) {
	if err := os.MkdirAll(filepath.Join(dir, photosDir), 0o700); err != nil {
		return nil, err
	}
	// A power cut during a write leaves a .tmp file; the vault itself is
	// either the old version or the new one.
	// A restore or a passphrase change cut short by a power loss leaves its
	// staging files behind; the vault itself is never half-written.
	_ = os.RemoveAll(filepath.Join(dir, restoreDir))
	_ = os.Remove(filepath.Join(dir, restoreZip))
	for _, pattern := range []string{"*.tmp", "*.new"} {
		if leftovers, _ := filepath.Glob(filepath.Join(dir, pattern)); len(leftovers) > 0 {
			for _, f := range leftovers {
				_ = os.RemoveAll(f)
			}
		}
	}
	if len(base) == 0 || base[len(base)-1] != '/' {
		base += "/"
	}
	a := &app{
		dir:   dir,
		store: vault.Store{Path: filepath.Join(dir, vaultFile)},
		base:  base,
		now:   now,
	}
	a.sessions = a.newSessions()
	return a, nil
}

const (
	vaultFile  = "journal.vault"
	photosDir  = "photos"
	restoreDir = "restore"
	restoreZip = "restore.zip"
)

func (a *app) newSessions() *vault.Sessions {
	return &vault.Sessions{Cookie: "uc1_journal", Path: a.base, Idle: autoLock}
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.home)
	mux.HandleFunc("POST /setup", a.setup)
	mux.HandleFunc("POST /unlock", a.unlock)
	mux.HandleFunc("POST /lock", a.lock)
	mux.HandleFunc("POST /erase", a.eraseForm)

	mux.HandleFunc("GET /day", a.authed(a.dayPage))
	mux.HandleFunc("POST /day", a.authed(a.daySave))
	mux.HandleFunc("GET /day/delete", a.authed(a.dayDeleteConfirm))
	mux.HandleFunc("POST /day/delete", a.authed(a.dayDelete))
	mux.HandleFunc("GET /entries", a.authed(a.entriesPage))
	mux.HandleFunc("GET /calendar", a.authed(a.calendarPage))
	mux.HandleFunc("GET /stats", a.authed(a.statsPage))

	mux.HandleFunc("GET /settings", a.authed(a.settingsPage))
	mux.HandleFunc("POST /settings/journal", a.authed(a.settingsJournal))
	mux.HandleFunc("POST /settings/layout", a.authed(a.settingsLayout))
	mux.HandleFunc("POST /settings/items", a.authed(a.settingsItems))
	mux.HandleFunc("POST /settings/passphrase", a.authed(a.changePassphrase))
	mux.HandleFunc("POST /settings/erase", a.authed(a.eraseSettings))
	mux.HandleFunc("POST /settings/restore", a.authed(a.restoreBackup))
	mux.HandleFunc("GET /export/markdown", a.authed(a.exportMarkdown))
	mux.HandleFunc("GET /export/zip", a.authed(a.exportZip))
	mux.HandleFunc("GET /export/backup", a.authed(a.exportBackup))

	mux.HandleFunc("GET /photo", a.authed(a.photoView))
	mux.HandleFunc("POST /photo", a.authed(a.photoAdd))
	mux.HandleFunc("POST /photo/delete", a.authed(a.photoDelete))
	return web.Guard(mux)
}

// authed runs h only for an unlocked journal; anything else goes to the
// front page, which shows the unlock form.
func (a *app) authed(h func(http.ResponseWriter, *http.Request, []byte)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key, ok := a.key(r)
		if !ok {
			redirect(w, r, "./")
			return
		}
		h(w, r, key)
	}
}

// ---- sessions ---------------------------------------------------------------

func (a *app) currentSessions() *vault.Sessions {
	a.smu.Lock()
	defer a.smu.Unlock()
	return a.sessions
}

// key returns the request's unlocked key and keeps the session alive.
func (a *app) key(r *http.Request) ([]byte, bool) {
	return a.currentSessions().Key(r)
}

// sweepLoop drops idle sessions so keys do not stay in memory once the
// browser has gone.
func (a *app) sweepLoop() {
	for range time.Tick(time.Minute) {
		a.currentSessions().Sweep()
	}
}

func (a *app) endAll() { a.currentSessions().EndAll() }

// ---- gate: setup, unlock, lock, erase ---------------------------------------

func (a *app) home(w http.ResponseWriter, r *http.Request) {
	if !a.store.Exists() {
		a.render(w, http.StatusOK, &page{Mode: "setup"})
		return
	}
	if _, ok := a.key(r); !ok {
		a.render(w, http.StatusOK, &page{Mode: "unlock", Notice: notices[r.URL.Query().Get("m")]})
		return
	}
	redirect(w, r, "day")
}

var notices = map[string]string{
	"locked":   "Locked. Your journal is encrypted on this UC-1.",
	"erased":   "The journal was erased.",
	"restored": "The backup was restored. Unlock it with the backup's passphrase.",
	"changed":  "The passphrase was changed. Unlock with the new one.",
}

func (a *app) setup(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	if a.store.Exists() {
		redirect(w, r, "./")
		return
	}
	pass := r.PostForm.Get("passphrase")
	if pass != r.PostForm.Get("confirm") {
		a.render(w, http.StatusUnprocessableEntity, &page{Mode: "setup", Err: "The two passphrases do not match. Type them again."})
		return
	}
	if len(pass) < 8 {
		a.render(w, http.StatusUnprocessableEntity, &page{Mode: "setup", Err: "Use a passphrase of at least 8 characters."})
		return
	}
	a.kdf.Lock()
	a.mu.Lock()
	key, err := a.store.Create(pass, defaultData())
	a.mu.Unlock()
	a.kdf.Unlock()
	debugFree()
	if err != nil {
		log.Printf("setup: %v", err)
		a.render(w, http.StatusInternalServerError, &page{Mode: "setup", Err: "The journal could not be created. Try again."})
		return
	}
	a.currentSessions().Start(w, key)
	redirect(w, r, "./")
}

func (a *app) unlock(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	key, err := a.open(r.PostForm.Get("passphrase"))
	if err != nil {
		a.render(w, http.StatusUnprocessableEntity, &page{Mode: "unlock", Err: err.Error()})
		return
	}
	a.currentSessions().Start(w, key)
	redirect(w, r, "./")
}

// open checks a passphrase and returns the key. The error is a sentence for
// the person.
func (a *app) open(pass string) ([]byte, error) {
	s := a.currentSessions()
	if s.Throttled() {
		return nil, errors.New("Wait a moment and try again.")
	}
	a.kdf.Lock()
	key, err := a.store.Unlock(pass)
	a.kdf.Unlock()
	debugFree()
	if err != nil {
		if errors.Is(err, vault.ErrWrongPassphrase) {
			s.Failed()
			return nil, errors.New("That passphrase does not open the journal. Check Caps Lock and try again.")
		}
		log.Printf("unlock: %v", err)
		return nil, errors.New("The journal file could not be read. Restore a backup, or erase the journal and start again.")
	}
	return key, nil
}

func (a *app) lock(w http.ResponseWriter, r *http.Request) {
	a.currentSessions().End(w, r)
	redirect(w, r, "./?m=locked")
}

// eraseForm erases the journal from the unlock page, for a forgotten
// passphrase.
func (a *app) eraseForm(w http.ResponseWriter, r *http.Request) {
	if !parseForm(w, r) {
		return
	}
	if r.PostForm.Get("confirm") != "ERASE" {
		a.render(w, http.StatusUnprocessableEntity, &page{Mode: "unlock", Err: "Type ERASE in capitals to erase the journal."})
		return
	}
	if err := a.erase(); err != nil {
		a.render(w, http.StatusInternalServerError, &page{Mode: "unlock", Err: "The journal could not be erased. Try again."})
		return
	}
	redirect(w, r, "./?m=erased")
}

// erase deletes the vault and every photo.
func (a *app) erase() error {
	a.mu.Lock()
	err := a.store.Erase()
	if rmErr := os.RemoveAll(filepath.Join(a.dir, photosDir)); rmErr != nil && err == nil {
		err = rmErr
	}
	a.mu.Unlock()
	a.endAll()
	if err != nil {
		log.Printf("erase: %v", err)
	}
	return err
}

// ---- encrypted data helpers --------------------------------------------------

// read returns a copy of the journal, decrypted with key.
func (a *app) read(key []byte) (*Data, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return loadData(a.store, key)
}

// edit applies fn to the journal and saves it. When fn returns an error
// nothing is saved.
func (a *app) edit(key []byte, fn func(d *Data) error) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	d, err := loadData(a.store, key)
	if err != nil {
		return err
	}
	if err := fn(d); err != nil {
		return err
	}
	return a.store.Save(key, d)
}

func loadData(s vault.Store, key []byte) (*Data, error) {
	var d Data
	if err := s.Load(key, &d); err != nil {
		return nil, err
	}
	if d.Entries == nil {
		d.Entries = map[string]*Entry{}
	}
	return &d, nil
}

// today is the device's date at midnight.
func (a *app) today() time.Time {
	t := a.now().In(time.Local)
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.Local)
}

// redirect sends the person to target, relative to the app's page.
func redirect(w http.ResponseWriter, r *http.Request, target string) {
	http.Redirect(w, r, target, http.StatusSeeOther)
}

// parseForm reads a url-encoded form and answers 400 when it cannot.
func parseForm(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "the form could not be read", http.StatusBadRequest)
		return false
	}
	return true
}

// debugFree hands Argon2's memory back to the system at once.
func debugFree() { debug.FreeOSMemory() }
