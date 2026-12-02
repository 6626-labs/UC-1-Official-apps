// Command authenticator keeps TOTP and HOTP two-factor secrets on the UC-1.
// Secrets never leave the device: the browser only ever receives the
// current code for each account.
package main

import (
	"embed"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

// clockFloor is a date the device clock cannot honestly be before. A Zero 2W
// has no battery-backed clock, so until it reaches the network its clock can
// be far behind and TOTP codes would be wrong.
var clockFloor = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

type store struct {
	Accounts []account `json:"accounts"`
}

type app struct {
	vault    vault.Store
	sessions *vault.Sessions
	mu       sync.Mutex
	now      func() time.Time
}

func main() {
	listen := flag.String("listen", web.EnvOr("AUTH_LISTEN", "127.0.0.1:8301"), "listen address")
	state := flag.String("state", web.EnvOr("AUTH_STATE", "authdata"), "state directory")
	base := flag.String("base", web.EnvOr("AUTH_BASE", "/apps/authenticator/"), "public path of the app")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if err := os.MkdirAll(*state, 0o700); err != nil {
		log.Fatal(err)
	}
	a := newApp(filepath.Join(*state, "vault.json"), *base)
	go func() {
		for range time.Tick(time.Minute) {
			a.sessions.Sweep()
		}
	}()
	log.Printf("authenticator listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(path, base string) *app {
	return &app{
		vault:    vault.Store{Path: path},
		sessions: &vault.Sessions{Cookie: "uc1_authenticator", Path: base, Idle: 10 * time.Minute},
		now:      time.Now,
	}
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.Handle("GET /static/", http.FileServerFS(static))
	mux.HandleFunc("GET /{$}", a.home)
	mux.HandleFunc("POST /setup", a.setup)
	mux.HandleFunc("POST /unlock", a.unlock)
	mux.HandleFunc("POST /lock", a.lock)
	mux.HandleFunc("GET /add", a.withKey(a.addForm))
	mux.HandleFunc("POST /add", a.withKey(a.add))
	mux.HandleFunc("GET /edit", a.withKey(a.editForm))
	mux.HandleFunc("POST /edit", a.withKey(a.edit))
	mux.HandleFunc("POST /delete", a.withKey(a.remove))
	mux.HandleFunc("POST /next", a.withKey(a.next))
	mux.HandleFunc("GET /codes", a.withKey(a.codes))
	mux.HandleFunc("GET /export", a.withKey(a.exportForm))
	mux.HandleFunc("POST /export", a.withKey(a.export))
	mux.HandleFunc("POST /erase", a.erase)
	return web.Guard(mux)
}

type keyHandler func(w http.ResponseWriter, r *http.Request, key []byte)

func (a *app) withKey(h keyHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key, ok := a.sessions.Key(r)
		if !ok {
			if r.URL.Path == "/codes" {
				http.Error(w, "locked", http.StatusUnauthorized)
				return
			}
			redirect(w, "./")
			return
		}
		h(w, r, key)
	}
}

func (a *app) home(w http.ResponseWriter, r *http.Request) {
	if !a.vault.Exists() {
		render(w, page{Mode: "setup"})
		return
	}
	key, ok := a.sessions.Key(r)
	if !ok {
		render(w, page{Mode: "unlock"})
		return
	}
	a.list(w, r, key, "", "")
}

func (a *app) list(w http.ResponseWriter, r *http.Request, key []byte, notice, problem string) {
	s, err := a.load(key)
	if err != nil {
		render(w, page{Mode: "unlock", Err: "The vault could not be read."})
		return
	}
	now, clock := a.clock(r)
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	var rows []row
	for _, acc := range s.Accounts {
		if q != "" && !strings.Contains(strings.ToLower(acc.Issuer+" "+acc.Label), q) {
			continue
		}
		rows = append(rows, toRow(acc, now))
	}
	render(w, page{Mode: "list", Rows: rows, Query: r.URL.Query().Get("q"), Notice: notice, Err: problem, Clock: clock})
}

type row struct {
	account
	Code      string
	Remaining int
}

func toRow(acc account, now time.Time) row {
	r := row{account: acc}
	if acc.Type == "totp" {
		r.Code, r.Remaining = acc.totp(now)
	}
	return r
}

// clock picks the time codes are computed at. The device clock wins once it
// is plausible. Before that, the host browser's clock (sent as t=<unix ms>)
// is used, so codes are right on a device that has not reached the network.
// A host can only shift the codes it is shown, and only while the device
// clock is clearly wrong.
func (a *app) clock(r *http.Request) (time.Time, string) {
	now := a.now()
	if !now.Before(clockFloor) {
		if ms, err := strconv.ParseInt(r.URL.Query().Get("t"), 10, 64); err == nil {
			if d := time.UnixMilli(ms).Sub(now); d > 30*time.Second || d < -30*time.Second {
				return now, "This computer's clock differs from the UC-1's by " + d.Round(time.Second).String() + ". Codes use the UC-1's clock."
			}
		}
		return now, ""
	}
	if ms, err := strconv.ParseInt(r.URL.Query().Get("t"), 10, 64); err == nil {
		host := time.UnixMilli(ms)
		if !host.Before(clockFloor) {
			return host, "The UC-1 has not set its clock from the network yet, so codes use this computer's clock."
		}
	}
	return now, "The UC-1's clock is not set yet, so codes may be wrong. Connect it to the Internet, or let this page run its script so it can use this computer's clock."
}

func (a *app) setup(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r, 1<<16) {
		return
	}
	if a.vault.Exists() {
		redirect(w, "./")
		return
	}
	pass := r.PostForm.Get("passphrase")
	if pass != r.PostForm.Get("confirm") {
		render(w, page{Mode: "setup", Err: "The two passphrases do not match."})
		return
	}
	a.mu.Lock()
	key, err := a.vault.Create(pass, store{Accounts: []account{}})
	a.mu.Unlock()
	if err != nil {
		render(w, page{Mode: "setup", Err: capital(err.Error()) + "."})
		return
	}
	a.sessions.Start(w, key)
	redirect(w, "./")
}

func (a *app) unlock(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r, 1<<16) {
		return
	}
	if a.sessions.Throttled() {
		render(w, page{Mode: "unlock", Err: "Wait a moment and try again."})
		return
	}
	key, err := a.vault.Unlock(r.PostForm.Get("passphrase"))
	if err != nil {
		a.sessions.Failed()
		render(w, page{Mode: "unlock", Err: "That passphrase does not open the vault."})
		return
	}
	a.sessions.Start(w, key)
	redirect(w, "./")
}

func (a *app) lock(w http.ResponseWriter, r *http.Request) {
	a.sessions.End(w, r)
	redirect(w, "./")
}

func (a *app) erase(w http.ResponseWriter, r *http.Request) {
	if !parse(w, r, 1<<16) {
		return
	}
	if r.PostForm.Get("confirm") != "ERASE" {
		render(w, page{Mode: "unlock", Err: "Type ERASE to delete every account."})
		return
	}
	a.mu.Lock()
	err := a.vault.Erase()
	a.mu.Unlock()
	a.sessions.EndAll()
	if err != nil {
		render(w, page{Mode: "unlock", Err: "The vault could not be deleted."})
		return
	}
	redirect(w, "./")
}

func (a *app) addForm(w http.ResponseWriter, r *http.Request, _ []byte) {
	tab := r.URL.Query().Get("tab")
	if tab != "qr" && tab != "manual" {
		tab = "uri"
	}
	render(w, page{Mode: "add", Tab: tab, Open: &account{Digits: 6, Period: 30, Algorithm: "SHA1", Type: "totp"}})
}

func (a *app) add(w http.ResponseWriter, r *http.Request, key []byte) {
	if err := r.ParseMultipartForm(1 << 20); err != nil && err != http.ErrNotMultipart {
		http.Error(w, "form", http.StatusBadRequest)
		return
	}
	tab := r.FormValue("tab")
	fail := func(msg string, acc *account) {
		if acc == nil {
			acc = &account{Digits: 6, Period: 30, Algorithm: "SHA1", Type: "totp"}
		}
		render(w, page{Mode: "add", Tab: tab, Open: acc, Err: msg})
	}
	var found []account
	switch tab {
	case "manual":
		acc := account{
			Issuer: r.FormValue("issuer"), Label: r.FormValue("label"), Secret: r.FormValue("secret"),
			Algorithm: r.FormValue("algorithm"), Type: r.FormValue("type"),
		}
		acc.Digits, _ = strconv.Atoi(r.FormValue("digits"))
		acc.Period, _ = strconv.Atoi(r.FormValue("period"))
		if err := acc.validate(); err != nil {
			fail(capital(err.Error())+".", &acc)
			return
		}
		found = []account{acc}
	case "qr":
		f, _, err := r.FormFile("image")
		if err != nil {
			fail("Choose an image of the QR code.", nil)
			return
		}
		text, err := readQR(f)
		f.Close()
		if err != nil {
			fail(capital(err.Error())+".", nil)
			return
		}
		if found, err = parseAny(text); err != nil {
			fail(capital(err.Error())+".", nil)
			return
		}
	default:
		var all []account
		for _, line := range strings.Split(r.FormValue("uri"), "\n") {
			if strings.TrimSpace(line) == "" {
				continue
			}
			accs, err := parseAny(line)
			if err != nil {
				fail(capital(err.Error())+".", nil)
				return
			}
			all = append(all, accs...)
		}
		if len(all) == 0 {
			fail("Paste an otpauth:// link.", nil)
			return
		}
		found = all
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	s, err := a.load(key)
	if err != nil {
		fail("The vault could not be read.", nil)
		return
	}
	added := 0
	for _, acc := range found {
		if hasSecret(s.Accounts, acc.Secret) {
			continue
		}
		acc.ID = web.NewID()
		acc.Added = time.Now().UTC().Format(time.RFC3339)
		s.Accounts = append(s.Accounts, acc)
		added++
	}
	sortAccounts(s.Accounts)
	if err := a.vault.Save(key, s); err != nil {
		fail("The account could not be saved.", nil)
		return
	}
	notice := strconv.Itoa(added) + " account(s) added."
	if skipped := len(found) - added; skipped > 0 {
		notice += " " + strconv.Itoa(skipped) + " already here."
	}
	a.list(w, r, key, notice, "")
}

func parseAny(text string) ([]account, error) {
	text = strings.TrimSpace(text)
	if strings.HasPrefix(text, "otpauth-migration:") {
		return parseMigration(text)
	}
	acc, err := parseURI(text)
	if err != nil {
		return nil, err
	}
	return []account{acc}, nil
}

func hasSecret(list []account, secret string) bool {
	for _, a := range list {
		if a.Secret == secret {
			return true
		}
	}
	return false
}

func sortAccounts(list []account) {
	sort.SliceStable(list, func(i, j int) bool {
		return strings.ToLower(list[i].Title()+list[i].Label) < strings.ToLower(list[j].Title()+list[j].Label)
	})
}

func (a *app) editForm(w http.ResponseWriter, r *http.Request, key []byte) {
	s, err := a.load(key)
	if err != nil {
		a.list(w, r, key, "", "The vault could not be read.")
		return
	}
	for _, acc := range s.Accounts {
		if acc.ID == r.URL.Query().Get("id") {
			acc.Secret = ""
			render(w, page{Mode: "edit", Open: &acc})
			return
		}
	}
	http.NotFound(w, r)
}

func (a *app) edit(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parse(w, r, 1<<16) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	s, err := a.load(key)
	if err != nil {
		a.list(w, r, key, "", "The vault could not be read.")
		return
	}
	for i := range s.Accounts {
		if s.Accounts[i].ID != r.PostForm.Get("id") {
			continue
		}
		s.Accounts[i].Issuer = clip(r.PostForm.Get("issuer"), 100)
		s.Accounts[i].Label = clip(r.PostForm.Get("label"), 200)
		if s.Accounts[i].Issuer == "" && s.Accounts[i].Label == "" {
			acc := s.Accounts[i]
			acc.Secret = ""
			render(w, page{Mode: "edit", Open: &acc, Err: "Give the account a name."})
			return
		}
		sortAccounts(s.Accounts)
		if err := a.vault.Save(key, s); err != nil {
			a.list(w, r, key, "", "The change could not be saved.")
			return
		}
		redirect(w, "./")
		return
	}
	http.NotFound(w, r)
}

func (a *app) remove(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parse(w, r, 1<<16) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	s, err := a.load(key)
	if err != nil {
		a.list(w, r, key, "", "The vault could not be read.")
		return
	}
	kept := s.Accounts[:0]
	for _, acc := range s.Accounts {
		if acc.ID != r.PostForm.Get("id") {
			kept = append(kept, acc)
		}
	}
	s.Accounts = kept
	if err := a.vault.Save(key, s); err != nil {
		a.list(w, r, key, "", "The account could not be deleted.")
		return
	}
	redirect(w, "./")
}

// next advances an HOTP counter and shows the new code once.
func (a *app) next(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parse(w, r, 1<<16) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	s, err := a.load(key)
	if err != nil {
		a.list(w, r, key, "", "The vault could not be read.")
		return
	}
	for i := range s.Accounts {
		acc := &s.Accounts[i]
		if acc.ID != r.PostForm.Get("id") || acc.Type != "hotp" {
			continue
		}
		code := acc.code(acc.Counter)
		acc.Counter++
		if err := a.vault.Save(key, s); err != nil {
			a.list(w, r, key, "", "The counter could not be saved.")
			return
		}
		a.list(w, r, key, acc.Title()+": "+code, "")
		return
	}
	http.NotFound(w, r)
}

type codeJSON struct {
	ID        string `json:"id"`
	Code      string `json:"code"`
	Remaining int    `json:"remaining"`
	Period    int    `json:"period"`
}

func (a *app) codes(w http.ResponseWriter, r *http.Request, key []byte) {
	s, err := a.load(key)
	if err != nil {
		http.Error(w, "vault", http.StatusInternalServerError)
		return
	}
	now, clock := a.clock(r)
	out := struct {
		Codes []codeJSON `json:"codes"`
		Clock string     `json:"clock"`
	}{Codes: []codeJSON{}, Clock: clock}
	for _, acc := range s.Accounts {
		if acc.Type != "totp" {
			continue
		}
		code, left := acc.totp(now)
		out.Codes = append(out.Codes, codeJSON{ID: acc.ID, Code: code, Remaining: left, Period: acc.Period})
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (a *app) exportForm(w http.ResponseWriter, _ *http.Request, _ []byte) {
	render(w, page{Mode: "export"})
}

// export writes every secret as otpauth:// links, after asking for the
// passphrase again: this is the one path where secrets reach the host.
func (a *app) export(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parse(w, r, 1<<16) {
		return
	}
	if a.sessions.Throttled() {
		render(w, page{Mode: "export", Err: "Wait a moment and try again."})
		return
	}
	check, err := a.vault.Unlock(r.PostForm.Get("passphrase"))
	if err != nil {
		a.sessions.Failed()
		render(w, page{Mode: "export", Err: "That passphrase does not open the vault."})
		return
	}
	vault.Zero(check)
	s, err := a.load(key)
	if err != nil {
		render(w, page{Mode: "export", Err: "The vault could not be read."})
		return
	}
	var b strings.Builder
	for _, acc := range s.Accounts {
		b.WriteString(acc.uri())
		b.WriteByte('\n')
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="authenticator-export.txt"`)
	_, _ = w.Write([]byte(b.String()))
}

func (a *app) load(key []byte) (store, error) {
	var s store
	err := a.vault.Load(key, &s)
	return s, err
}

func parse(w http.ResponseWriter, r *http.Request, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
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

func capital(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
