package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// dataFormat is written into every JSON file this app keeps, so a later
// version knows what it reads.
const dataFormat = 1

// Account is one mail account. Secrets never leave the device: the browser
// only ever sees Public().
type Account struct {
	Format    int       `json:"format"`
	ID        string    `json:"id"`
	Provider  string    `json:"provider"`
	Label     string    `json:"label"` // shown in the sidebar
	Name      string    `json:"name"`  // your name on outgoing mail
	Email     string    `json:"email"`
	Aliases   []string  `json:"aliases,omitempty"`
	Signature string    `json:"signature,omitempty"`
	Color     string    `json:"color"`
	IMAP      Server    `json:"imap"`
	SMTP      Server    `json:"smtp"`
	Auth      string    `json:"auth"`
	SentCopy  bool      `json:"sentCopy"` // the server files sent mail itself; do not append
	Created   time.Time `json:"created"`
	Secrets   Secrets   `json:"secrets"`
}

// Secrets are the account's credentials.
type Secrets struct {
	IMAPPassword string    `json:"imapPassword,omitempty"`
	SMTPPassword string    `json:"smtpPassword,omitempty"`
	RefreshToken string    `json:"refreshToken,omitempty"`
	AccessToken  string    `json:"accessToken,omitempty"`
	Expiry       time.Time `json:"expiry,omitempty"`
}

// PublicAccount is what the browser gets.
type PublicAccount struct {
	ID          string   `json:"id"`
	Provider    string   `json:"provider"`
	Label       string   `json:"label"`
	Name        string   `json:"name"`
	Email       string   `json:"email"`
	Aliases     []string `json:"aliases"`
	Signature   string   `json:"signature"`
	Color       string   `json:"color"`
	IMAP        Server   `json:"imap"`
	SMTP        Server   `json:"smtp"`
	Auth        string   `json:"auth"`
	SentCopy    bool     `json:"sentCopy"`
	HasPassword bool     `json:"hasPassword"`
	SignedIn    bool     `json:"signedIn"`
}

// Public strips the secrets.
func (a *Account) Public() PublicAccount {
	al := a.Aliases
	if al == nil {
		al = []string{}
	}
	return PublicAccount{ID: a.ID, Provider: a.Provider, Label: a.Label, Name: a.Name, Email: a.Email,
		Aliases: al, Signature: a.Signature, Color: a.Color, IMAP: a.IMAP, SMTP: a.SMTP, Auth: a.Auth,
		SentCopy: a.SentCopy, HasPassword: a.Secrets.IMAPPassword != "", SignedIn: a.Secrets.RefreshToken != ""}
}

func (a *Account) imapUser() string {
	if a.IMAP.Username != "" {
		return a.IMAP.Username
	}
	return a.Email
}

func (a *Account) smtpUser() string {
	if a.SMTP.Username != "" {
		return a.SMTP.Username
	}
	return a.imapUser()
}

func (a *Account) smtpPass() string {
	if a.Secrets.SMTPPassword != "" {
		return a.Secrets.SMTPPassword
	}
	return a.Secrets.IMAPPassword
}

// identities are the addresses this account may send from.
func (a *Account) identities() []string {
	out := []string{a.Email}
	for _, al := range a.Aliases {
		if !strings.EqualFold(al, a.Email) {
			out = append(out, al)
		}
	}
	return out
}

var palette = []string{"#0a84ff", "#ff9f0a", "#30d158", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a", "#ac8e68"}

var hostRe = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$`)

// validate checks an account's fields and fills defaults.
func (a *Account) validate() error {
	a.Label = clip(strings.TrimSpace(a.Label), 64)
	a.Name = clip(strings.TrimSpace(a.Name), 128)
	a.Email = strings.TrimSpace(a.Email)
	a.Signature = clip(strings.ReplaceAll(a.Signature, "\r\n", "\n"), 4000)
	if !validAddress(a.Email) {
		return userErr(400, "Enter a valid email address, like name@example.com.")
	}
	if a.Label == "" {
		a.Label = a.Email
	}
	var aliases []string
	for _, al := range a.Aliases {
		al = strings.TrimSpace(al)
		if al == "" {
			continue
		}
		if !validAddress(al) {
			return userErr(400, fmt.Sprintf("%q is not a valid address to send from.", al))
		}
		if len(aliases) < 20 {
			aliases = append(aliases, al)
		}
	}
	a.Aliases = aliases
	for _, s := range []*Server{&a.IMAP, &a.SMTP} {
		s.Host = strings.TrimSpace(strings.ToLower(s.Host))
		s.Username = clip(strings.TrimSpace(s.Username), 256)
		if !hostRe.MatchString(s.Host) || len(s.Host) > 253 {
			return userErr(400, "Enter the server names, like imap.example.com and smtp.example.com.")
		}
		if s.Port < 1 || s.Port > 65535 {
			return userErr(400, "Server ports are numbers between 1 and 65535 (usually 993 for IMAP and 465 or 587 for SMTP).")
		}
		switch s.Security {
		case "tls", "starttls", "none":
		default:
			return userErr(400, "Choose the connection security: SSL/TLS, STARTTLS or none.")
		}
	}
	switch a.Auth {
	case authPassword, authGoogle, authMicrosoft:
	default:
		return userErr(400, "Choose how to sign in.")
	}
	if _, ok := providerByID(a.Provider); !ok {
		a.Provider = "custom"
	}
	return nil
}

func validAddress(s string) bool {
	if len(s) > 254 || strings.ContainsAny(s, " <>,;\"\r\n") {
		return false
	}
	addr, err := mail.ParseAddress(s)
	return err == nil && addr.Address == s && strings.Contains(s[strings.LastIndexByte(s, '@'):], ".")
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	// Cut on a rune boundary.
	for n > 0 && n < len(s) && s[n]&0xc0 == 0x80 {
		n--
	}
	return s[:n]
}

// Settings are app-wide options.
type Settings struct {
	Format        int      `json:"format"`
	Order         []string `json:"order"`
	GoogleClient  string   `json:"googleClientId,omitempty"`
	GoogleSecret  string   `json:"googleClientSecret,omitempty"`
	MSClient      string   `json:"msClientId,omitempty"`
	MarkRead      *bool    `json:"markRead,omitempty"`
	RemoteImages  bool     `json:"remoteImages"` // load remote images without asking
	CollapsedAcct []string `json:"collapsed,omitempty"`
}

func (s Settings) markRead() bool { return s.MarkRead == nil || *s.MarkRead }

// store keeps accounts and settings on the data volume.
type store struct {
	dir string

	mu       sync.Mutex
	accounts map[string]*Account
	settings Settings
}

func openStore(dir string) (*store, error) {
	for _, d := range []string{dir, filepath.Join(dir, "accounts"), filepath.Join(dir, "tmp")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	s := &store{dir: dir, accounts: map[string]*Account{}}
	if raw, err := os.ReadFile(filepath.Join(dir, "settings.json")); err == nil {
		if err := json.Unmarshal(raw, &s.settings); err != nil {
			return nil, fmt.Errorf("settings.json: %w", err)
		}
		if s.settings.Format > dataFormat {
			return nil, fmt.Errorf("settings.json was written by a newer version of Mail (format %d)", s.settings.Format)
		}
	}
	entries, err := os.ReadDir(filepath.Join(dir, "accounts"))
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if !e.IsDir() || !validID(e.Name()) {
			continue
		}
		path := filepath.Join(dir, "accounts", e.Name(), "account.json")
		raw, err := os.ReadFile(path)
		if err != nil {
			continue // half-created account: no file yet
		}
		var a Account
		if err := json.Unmarshal(raw, &a); err != nil || a.ID != e.Name() {
			return nil, fmt.Errorf("%s is damaged", path)
		}
		if a.Format > dataFormat {
			return nil, fmt.Errorf("%s was written by a newer version of Mail", path)
		}
		s.accounts[a.ID] = &a
	}
	cleanTemp(dir)
	return s, nil
}

// cleanTemp removes leftovers of interrupted writes and old uploads.
func cleanTemp(dir string) {
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && strings.HasSuffix(d.Name(), ".tmp") {
			_ = os.Remove(path)
		}
		return nil
	})
	tmp := filepath.Join(dir, "tmp")
	entries, _ := os.ReadDir(tmp)
	for _, e := range entries {
		_ = os.RemoveAll(filepath.Join(tmp, e.Name()))
	}
}

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{4,40}$`)

func validID(id string) bool { return idRe.MatchString(id) }

func (s *store) acctDir(id string) string { return filepath.Join(s.dir, "accounts", id) }

func (s *store) tmpDir() string { return filepath.Join(s.dir, "tmp") }

func writeJSONFile(path string, v any) error {
	raw, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return atomicWrite(path, raw)
}

// atomicWrite writes with mode 0600 and syncs the folder.
func atomicWrite(path string, data []byte) error {
	if err := web.AtomicWrite(path, data, 0o600); err != nil {
		return err
	}
	syncDir(filepath.Dir(path))
	return nil
}

func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
}

// list returns the accounts in the owner's order.
func (s *store) list() []*Account {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*Account, 0, len(s.accounts))
	for _, a := range s.accounts {
		out = append(out, a)
	}
	pos := map[string]int{}
	for i, id := range s.settings.Order {
		pos[id] = i + 1
	}
	sort.SliceStable(out, func(i, j int) bool {
		pi, pj := pos[out[i].ID], pos[out[j].ID]
		if pi == 0 {
			pi = 1 << 30
		}
		if pj == 0 {
			pj = 1 << 30
		}
		if pi != pj {
			return pi < pj
		}
		return out[i].Created.Before(out[j].Created)
	})
	return out
}

var errNoAccount = userErr(404, "That account is not on this UC-1 any more. Reload the page.")

// get returns a copy of the account, so callers can use it without the lock.
func (s *store) get(id string) (*Account, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.accounts[id]
	if !ok {
		return nil, errNoAccount
	}
	c := *a
	return &c, nil
}

func (s *store) save(a *Account) error {
	a.Format = dataFormat
	if err := writeJSONFile(filepath.Join(s.acctDir(a.ID), "account.json"), a); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c := *a
	s.accounts[a.ID] = &c
	return nil
}

// update applies f to the stored account and saves it.
func (s *store) update(id string, f func(a *Account) error) (*Account, error) {
	a, err := s.get(id)
	if err != nil {
		return nil, err
	}
	if err := f(a); err != nil {
		return nil, err
	}
	return a, s.save(a)
}

func (s *store) add(a *Account) error {
	a.ID = web.NewID()
	a.Created = time.Now().UTC()
	s.mu.Lock()
	used := map[string]bool{}
	for _, o := range s.accounts {
		used[o.Color] = true
	}
	s.mu.Unlock()
	if a.Color == "" {
		a.Color = palette[0]
		for _, c := range palette {
			if !used[c] {
				a.Color = c
				break
			}
		}
	}
	if err := s.save(a); err != nil {
		return err
	}
	return s.updateSettings(func(st *Settings) { st.Order = append(st.Order, a.ID) })
}

func (s *store) remove(id string) error {
	s.mu.Lock()
	_, ok := s.accounts[id]
	delete(s.accounts, id)
	s.mu.Unlock()
	if !ok {
		return errNoAccount
	}
	// Remove the account file first so a power cut leaves no half account.
	_ = os.Remove(filepath.Join(s.acctDir(id), "account.json"))
	syncDir(s.acctDir(id))
	if err := os.RemoveAll(s.acctDir(id)); err != nil {
		return err
	}
	return s.updateSettings(func(st *Settings) {
		st.Order = without(st.Order, id)
		st.CollapsedAcct = without(st.CollapsedAcct, id)
	})
}

func without(list []string, id string) []string {
	out := list[:0:0]
	for _, v := range list {
		if v != id {
			out = append(out, v)
		}
	}
	return out
}

func (s *store) getSettings() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings
}

func (s *store) updateSettings(f func(*Settings)) error {
	s.mu.Lock()
	st := s.settings
	st.Order = append([]string(nil), st.Order...)
	f(&st)
	st.Format = dataFormat
	s.settings = st
	s.mu.Unlock()
	return writeJSONFile(filepath.Join(s.dir, "settings.json"), st)
}

// ---- contacts: recent correspondents, per account ---------------------------

const maxContacts = 500

// Contact is a recent correspondent, for address completion.
type Contact struct {
	Name string    `json:"n,omitempty"`
	Addr string    `json:"a"`
	Seen time.Time `json:"t"`
	N    int       `json:"c"`
}

type contactFile struct {
	Format   int       `json:"format"`
	Contacts []Contact `json:"contacts"`
}

func (s *store) contacts(acct string) []Contact {
	raw, err := os.ReadFile(filepath.Join(s.acctDir(acct), "contacts.json"))
	if err != nil {
		return nil
	}
	var f contactFile
	if json.Unmarshal(raw, &f) != nil {
		return nil
	}
	return f.Contacts
}

// addContacts remembers addresses (from mail read or sent). It writes at
// most once per call and keeps the newest maxContacts.
func (s *store) addContacts(acct string, addrs []*mail.Address) {
	if len(addrs) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.accounts[acct]; !ok {
		return
	}
	list := s.contacts(acct)
	idx := map[string]int{}
	for i, c := range list {
		idx[strings.ToLower(c.Addr)] = i
	}
	now := time.Now().UTC().Truncate(time.Second)
	changed := false
	for _, a := range addrs {
		if a == nil || !validAddress(a.Address) || strings.Contains(strings.ToLower(a.Address), "noreply") || strings.Contains(strings.ToLower(a.Address), "no-reply") {
			continue
		}
		key := strings.ToLower(a.Address)
		if i, ok := idx[key]; ok {
			c := &list[i]
			if a.Name != "" {
				c.Name = clip(a.Name, 128)
			}
			if now.Sub(c.Seen) > time.Hour || c.N == 0 {
				changed = true
			}
			c.Seen, c.N = now, c.N+1
			continue
		}
		idx[key] = len(list)
		list = append(list, Contact{Name: clip(a.Name, 128), Addr: a.Address, Seen: now, N: 1})
		changed = true
	}
	if !changed {
		return
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Seen.After(list[j].Seen) })
	if len(list) > maxContacts {
		list = list[:maxContacts]
	}
	_ = writeJSONFile(filepath.Join(s.acctDir(acct), "contacts.json"), contactFile{Format: dataFormat, Contacts: list})
}

// ---- errors ----------------------------------------------------------------

// uerr is an error with a message meant for people and an HTTP status.
type uerr struct {
	status int
	msg    string
}

func (e *uerr) Error() string { return e.msg }

func userErr(status int, msg string) error { return &uerr{status: status, msg: msg} }

// friendly turns network and protocol errors into words people can act on.
func friendly(host string, err error) error {
	var u *uerr
	if errors.As(err, &u) {
		return err
	}
	msg := err.Error()
	var dnsErr *net.DNSError
	var opErr *net.OpError
	switch {
	case errors.As(err, &dnsErr):
		return userErr(502, fmt.Sprintf("Could not find the server %s. Check the server name and that the UC-1 is online (through the computer's connection or Wi-Fi).", host))
	case strings.Contains(msg, "certificate"):
		return userErr(502, fmt.Sprintf("The secure connection to %s failed: its certificate is not valid for this name. Check the server name.", host))
	case strings.Contains(msg, "first record does not look like a TLS handshake"), strings.Contains(msg, "tls: "):
		return userErr(502, fmt.Sprintf("The secure connection to %s failed. Check the port and the security setting (SSL/TLS usually uses port 993 or 465, STARTTLS port 143 or 587).", host))
	case errors.As(err, &opErr) && opErr.Timeout(), strings.Contains(msg, "i/o timeout"), strings.Contains(msg, "deadline exceeded"):
		return userErr(504, fmt.Sprintf("%s did not answer in time. Check the port, and that the UC-1 is online.", host))
	case strings.Contains(msg, "connection refused"):
		return userErr(502, fmt.Sprintf("%s refused the connection. Check the port number.", host))
	case strings.Contains(msg, "network is unreachable"), strings.Contains(msg, "no route to host"):
		return userErr(503, "The UC-1 is offline. Connect it to the Internet (through the computer's connection or Wi-Fi) and try again.")
	case isAuthError(msg):
		return userErr(401, fmt.Sprintf("%s refused the user name or password. %s", host, authHint))
	}
	return userErr(502, fmt.Sprintf("%s: %s", host, clip(msg, 300)))
}

const authHint = "Check them; many services need an app password instead of your normal password."

func isAuthError(msg string) bool {
	m := strings.ToLower(msg)
	for _, k := range []string{"authenticationfailed", "authentication failed", "invalid credentials", "login failed", "auth failed", "535", "534", "username and password not accepted", "invalid login", "logondenied", "authenticate failed", "[auth]"} {
		if strings.Contains(m, k) {
			return true
		}
	}
	return false
}
