package main

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Server connections keep their passwords, certificates and SSH keys in one
// encrypted vault per person (internal/vault). Nothing a response sends back
// carries a secret: the page only learns whether one is stored.

const (
	vaultIdle      = 10 * time.Minute
	maxConnections = 100
	maxSecret      = 16 << 10
)

var hostPattern = regexp.MustCompile(`^[A-Za-z0-9.:_\-\[\]%]{1,253}$`)

// connection is what the vault holds for one server.
type connection struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Engine     string     `json:"engine"` // postgres or mysql
	Host       string     `json:"host"`
	Port       int        `json:"port"`
	Database   string     `json:"database"`
	User       string     `json:"user"`
	Password   string     `json:"password,omitempty"`
	TLS        string     `json:"tls"` // verify-full, verify-ca, require or off
	CA         string     `json:"ca,omitempty"`
	Production bool       `json:"production"`
	SSH        *sshTunnel `json:"ssh,omitempty"`
}

// sshTunnel reaches the server through an SSH host. HostKey is the pinned
// fingerprint; an empty one means the host has not been trusted yet.
type sshTunnel struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Key      string `json:"key,omitempty"`
	Password string `json:"password,omitempty"`
	HostKey  string `json:"hostKey,omitempty"`
}

type vaultData struct {
	Connections []connection `json:"connections"`
}

// connView is what the page may see of a connection.
type connView struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Engine      string   `json:"engine"`
	Host        string   `json:"host"`
	Port        int      `json:"port"`
	Database    string   `json:"database"`
	User        string   `json:"user"`
	TLS         string   `json:"tls"`
	Production  bool     `json:"production"`
	HasPassword bool     `json:"hasPassword"`
	HasCA       bool     `json:"hasCA"`
	SSH         *sshView `json:"ssh,omitempty"`
}

type sshView struct {
	Host        string `json:"host"`
	Port        int    `json:"port"`
	User        string `json:"user"`
	HasKey      bool   `json:"hasKey"`
	HasPassword bool   `json:"hasPassword"`
	HostKey     string `json:"hostKey"` // pinned fingerprint, public
}

func viewOf(c connection) connView {
	v := connView{ID: c.ID, Name: c.Name, Engine: c.Engine, Host: c.Host, Port: c.Port, Database: c.Database, User: c.User, TLS: c.TLS, Production: c.Production, HasPassword: c.Password != "", HasCA: c.CA != ""}
	if c.SSH != nil {
		v.SSH = &sshView{Host: c.SSH.Host, Port: c.SSH.Port, User: c.SSH.User, HasKey: c.SSH.Key != "", HasPassword: c.SSH.Password != "", HostKey: c.SSH.HostKey}
	}
	return v
}

func (a *app) vaultStore(user string) vault.Store {
	return vault.Store{Path: filepath.Join(a.store.userDir(user), "vault.json")}
}

// unlocked reports whether this browser holds a key. The key is checked
// against the person's vault only when it is used.
func (a *app) unlocked(r *http.Request) ([]byte, bool) {
	a.vaults.Sweep()
	return a.vaults.Key(r)
}

func (a *app) vaultStatus(w http.ResponseWriter, r *http.Request, user string) {
	_, ok := a.unlocked(r)
	reply(w, map[string]any{"exists": a.vaultStore(user).Exists(), "unlocked": ok, "idleMinutes": int(vaultIdle.Minutes())}, nil)
}

func (a *app) vaultCreate(w http.ResponseWriter, r *http.Request, user string) {
	var req struct {
		Passphrase string `json:"passphrase"`
	}
	if !decode(w, r, &req) {
		return
	}
	a.vmu.Lock()
	defer a.vmu.Unlock()
	st := a.vaultStore(user)
	if st.Exists() {
		http.Error(w, "The vault already exists.", http.StatusConflict)
		return
	}
	if err := os.MkdirAll(a.store.userDir(user), 0o700); err != nil {
		fail(w, err)
		return
	}
	key, err := st.Create(req.Passphrase, &vaultData{Connections: []connection{}})
	if err != nil {
		fail(w, fmt.Errorf("%w: %s", errBadInput, err.Error()))
		return
	}
	a.startVault(w, key)
	reply(w, map[string]any{"exists": true, "unlocked": true}, nil)
}

// startVault opens the session and arms one timer that drops it when it has
// been idle. Nothing runs while the vault is closed.
func (a *app) startVault(w http.ResponseWriter, key []byte) {
	a.vaults.Start(w, key)
	time.AfterFunc(vaultIdle+time.Second, func() { a.vaults.Sweep() })
}

func (a *app) vaultUnlock(w http.ResponseWriter, r *http.Request, user string) {
	var req struct {
		Passphrase string `json:"passphrase"`
	}
	if !decode(w, r, &req) {
		return
	}
	if a.vaults.Throttled() {
		http.Error(w, "Wait a moment and try again.", http.StatusTooManyRequests)
		return
	}
	st := a.vaultStore(user)
	if !st.Exists() {
		http.Error(w, "There is no vault yet.", http.StatusNotFound)
		return
	}
	key, err := st.Unlock(req.Passphrase)
	if errors.Is(err, vault.ErrWrongPassphrase) {
		a.vaults.Failed()
		http.Error(w, "That passphrase does not open the vault.", http.StatusForbidden)
		return
	}
	if err != nil {
		fail(w, fmt.Errorf("%w: the vault file cannot be read", errBadInput))
		return
	}
	a.startVault(w, key)
	reply(w, map[string]any{"exists": true, "unlocked": true}, nil)
}

func (a *app) vaultLock(w http.ResponseWriter, r *http.Request, _ string) {
	a.vaults.End(w, r)
	a.closeRemotes()
	reply(w, map[string]any{"unlocked": false}, nil)
}

// openVault loads the connections with the key of this browser's session.
// The caller holds a.vmu.
func (a *app) openVault(w http.ResponseWriter, r *http.Request, user string) (*vaultData, []byte, bool) {
	key, ok := a.unlocked(r)
	if !ok {
		http.Error(w, "Unlock the vault first.", http.StatusLocked)
		return nil, nil, false
	}
	var data vaultData
	if err := a.vaultStore(user).Load(key, &data); err != nil {
		http.Error(w, "Unlock the vault first.", http.StatusLocked)
		return nil, nil, false
	}
	return &data, key, true
}

func (a *app) saveVault(user string, key []byte, data *vaultData) error {
	return a.vaultStore(user).Save(key, data)
}

// ---- connections ------------------------------------------------------------

type sshReq struct {
	Host     string  `json:"host"`
	Port     int     `json:"port"`
	User     string  `json:"user"`
	Key      *string `json:"key"`      // nil keeps the stored key
	Password *string `json:"password"` // nil keeps the stored password
	HostKey  *string `json:"hostKey"`  // a fingerprint the person has checked
}

type connReq struct {
	Name       string  `json:"name"`
	Engine     string  `json:"engine"`
	Host       string  `json:"host"`
	Port       int     `json:"port"`
	Database   string  `json:"database"`
	User       string  `json:"user"`
	TLS        string  `json:"tls"`
	Production bool    `json:"production"`
	Password   *string `json:"password"` // nil keeps the stored password
	CA         *string `json:"ca"`
	SSH        *sshReq `json:"ssh"` // nil: no tunnel
}

var defaultPorts = map[string]int{"postgres": 5432, "mysql": 3306}

// apply checks a request and merges it into c. Secrets that are nil in the
// request keep what the vault holds.
func (req connReq) apply(c *connection) error {
	name, err := cleanName(req.Name)
	if err != nil {
		return err
	}
	c.Name = name
	if _, ok := defaultPorts[req.Engine]; !ok {
		return fmt.Errorf("%w: choose PostgreSQL or MySQL", errBadInput)
	}
	c.Engine = req.Engine
	host := strings.TrimSpace(req.Host)
	if !hostPattern.MatchString(host) {
		return fmt.Errorf("%w: the host name or address is not valid", errBadInput)
	}
	c.Host = host
	if req.Port == 0 {
		req.Port = defaultPorts[req.Engine]
	}
	if req.Port < 1 || req.Port > 65535 {
		return fmt.Errorf("%w: the port must be between 1 and 65535", errBadInput)
	}
	c.Port = req.Port
	c.Database = strings.TrimSpace(req.Database)
	c.User = strings.TrimSpace(req.User)
	if c.Database == "" || len(c.Database) > 128 || c.User == "" || len(c.User) > 128 {
		return fmt.Errorf("%w: the database and the user are needed", errBadInput)
	}
	switch req.TLS {
	case "", "verify-full", "verify-ca", "require", "off":
	default:
		return fmt.Errorf("%w: the TLS setting is not one of the choices", errBadInput)
	}
	if req.TLS == "" {
		req.TLS = "verify-full"
	}
	c.TLS = req.TLS
	c.Production = req.Production
	if req.Password != nil {
		if len(*req.Password) > maxSecret {
			return fmt.Errorf("%w: the password is too long", errBadInput)
		}
		c.Password = *req.Password
	}
	if req.CA != nil {
		if *req.CA != "" {
			if err := checkCA(*req.CA); err != nil {
				return err
			}
		}
		c.CA = *req.CA
	}
	if req.SSH == nil {
		c.SSH = nil
		return nil
	}
	if c.SSH == nil {
		c.SSH = &sshTunnel{}
	}
	s := req.SSH
	host = strings.TrimSpace(s.Host)
	if !hostPattern.MatchString(host) || strings.TrimSpace(s.User) == "" {
		return fmt.Errorf("%w: the SSH host and user are needed", errBadInput)
	}
	if s.Port == 0 {
		s.Port = 22
	}
	if s.Port < 1 || s.Port > 65535 {
		return fmt.Errorf("%w: the SSH port must be between 1 and 65535", errBadInput)
	}
	c.SSH.Host, c.SSH.Port, c.SSH.User = host, s.Port, strings.TrimSpace(s.User)
	if s.Key != nil {
		if *s.Key != "" {
			if len(*s.Key) > maxSecret {
				return fmt.Errorf("%w: the key is too long", errBadInput)
			}
			if _, err := ssh.ParsePrivateKey([]byte(*s.Key)); err != nil {
				return fmt.Errorf("%w: the SSH key cannot be read. Use an OpenSSH or PEM key without a passphrase", errBadInput)
			}
		}
		c.SSH.Key = *s.Key
	}
	if s.Password != nil {
		if len(*s.Password) > maxSecret {
			return fmt.Errorf("%w: the password is too long", errBadInput)
		}
		c.SSH.Password = *s.Password
	}
	if s.HostKey != nil {
		if *s.HostKey != "" && !strings.HasPrefix(*s.HostKey, "SHA256:") {
			return fmt.Errorf("%w: the host key fingerprint is not in the right form", errBadInput)
		}
		c.SSH.HostKey = *s.HostKey
	}
	return nil
}

func checkCA(pemText string) error {
	rest := []byte(pemText)
	found := false
	for {
		var block *pem.Block
		block, rest = pem.Decode(rest)
		if block == nil {
			break
		}
		if block.Type == "CERTIFICATE" {
			if _, err := x509.ParseCertificate(block.Bytes); err != nil {
				return fmt.Errorf("%w: the certificate authority file cannot be read", errBadInput)
			}
			found = true
		}
	}
	if !found || len(pemText) > maxSecret {
		return fmt.Errorf("%w: the certificate authority file needs at least one PEM certificate", errBadInput)
	}
	return nil
}

func (a *app) listConnections(w http.ResponseWriter, r *http.Request, user string) {
	a.vmu.Lock()
	defer a.vmu.Unlock()
	data, _, ok := a.openVault(w, r, user)
	if !ok {
		return
	}
	out := make([]connView, 0, len(data.Connections))
	for _, c := range data.Connections {
		out = append(out, viewOf(c))
	}
	reply(w, map[string]any{"connections": out}, nil)
}

func (a *app) createConnection(w http.ResponseWriter, r *http.Request, user string) {
	var req connReq
	if !decode(w, r, &req) {
		return
	}
	a.vmu.Lock()
	defer a.vmu.Unlock()
	data, key, ok := a.openVault(w, r, user)
	if !ok {
		return
	}
	if len(data.Connections) >= maxConnections {
		fail(w, fmt.Errorf("%w: there are already %d connections", errFull, maxConnections))
		return
	}
	c := connection{ID: web.NewID()}
	if err := req.apply(&c); err != nil {
		fail(w, err)
		return
	}
	// The library lists the connection next to the files.
	if _, err := a.store.addServer(user, c.ID, c.Name); err != nil {
		fail(w, err)
		return
	}
	data.Connections = append(data.Connections, c)
	if err := a.saveVault(user, key, data); err != nil {
		_ = a.store.removeItem(user, c.ID)
		fail(w, err)
		return
	}
	reply(w, viewOf(c), nil)
}

func (a *app) updateConnection(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req connReq
	if !decode(w, r, &req) {
		return
	}
	a.vmu.Lock()
	defer a.vmu.Unlock()
	data, key, ok := a.openVault(w, r, user)
	if !ok {
		return
	}
	i := slices.IndexFunc(data.Connections, func(c connection) bool { return c.ID == id })
	if i < 0 {
		fail(w, errNotFound)
		return
	}
	c := data.Connections[i]
	if req.SSH != nil && c.SSH != nil && req.SSH.HostKey == nil && req.SSH.Host != c.SSH.Host {
		// A different SSH host has a different key: the old pin does not apply.
		c.SSH.HostKey = ""
	}
	if err := req.apply(&c); err != nil {
		fail(w, err)
		return
	}
	if _, err := a.store.change(user, id, itemChange{Name: &c.Name}); err != nil {
		fail(w, err)
		return
	}
	data.Connections[i] = c
	if err := a.saveVault(user, key, data); err != nil {
		fail(w, err)
		return
	}
	a.forgetRemote(id)
	reply(w, viewOf(c), nil)
}

func (a *app) deleteConnection(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	a.vmu.Lock()
	defer a.vmu.Unlock()
	data, key, ok := a.openVault(w, r, user)
	if !ok {
		return
	}
	i := slices.IndexFunc(data.Connections, func(c connection) bool { return c.ID == id })
	if i < 0 {
		fail(w, errNotFound)
		return
	}
	data.Connections = slices.Delete(data.Connections, i, i+1)
	if err := a.saveVault(user, key, data); err != nil {
		fail(w, err)
		return
	}
	a.forgetRemote(id)
	_ = a.store.removeItem(user, id)
	w.WriteHeader(http.StatusNoContent)
}

// storedConnection returns the connection for an item, using the key of
// this browser's session. The secrets it returns are for this request only.
func (a *app) storedConnection(w http.ResponseWriter, r *http.Request, user, id string) (connection, bool) {
	a.vmu.Lock()
	defer a.vmu.Unlock()
	data, _, ok := a.openVault(w, r, user)
	if !ok {
		return connection{}, false
	}
	i := slices.IndexFunc(data.Connections, func(c connection) bool { return c.ID == id })
	if i < 0 {
		fail(w, errNotFound)
		return connection{}, false
	}
	return data.Connections[i], true
}

// refusedAddress reports the addresses a server must never be reached at
// from the device: this computer, the unspecified address and link-local.
func refusedAddress(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast()
}

// testConnection tries a connection without keeping it. The answer names the
// step that failed; for an SSH host key it gives the fingerprint, so the
// person can trust it and save the connection with it. A stored connection
// may be tested with its secrets left out.
func (a *app) testConnection(w http.ResponseWriter, r *http.Request, user string) {
	var req struct {
		ID string `json:"id"`
		connReq
	}
	if !decode(w, r, &req) {
		return
	}
	c := connection{ID: req.ID}
	if req.ID != "" {
		stored, ok := a.storedConnection(w, r, user, req.ID)
		if !ok {
			return
		}
		c = stored
	}
	if err := req.connReq.apply(&c); err != nil {
		fail(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	rem, err := dialRemote(ctx, c, a.policy)
	if err != nil {
		step, msg := stepOf(err)
		out := map[string]any{"ok": false, "step": step, "message": msg}
		var hk *hostKeyError
		if errors.As(err, &hk) {
			out["hostKey"] = hk.fingerprint
			out["hostKeyChanged"] = hk.changed
		}
		reply(w, out, nil)
		return
	}
	rem.close()
	reply(w, map[string]any{"ok": true, "message": "Connected and logged in."}, nil)
}
