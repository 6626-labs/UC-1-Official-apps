package main

import (
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// maxAPIBody caps a JSON request. A restore carries the whole vault file,
// which is capped at maxVaultFile; the platform refuses bodies over 8 MB.
const (
	maxAPIBody   = 1 << 20
	maxVaultFile = 7 << 20
	maxPlain     = 5 << 20 // the vault's contents before sealing
)

type apiHandler func(w http.ResponseWriter, r *http.Request, key []byte)

// api wraps a JSON endpoint: it needs an unlocked session, and writes need
// a JSON body (a plain cross-site form cannot send one).
func (a *app) api(h apiHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key, ok := a.key(r)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "The vault is locked.", "locked": "1"})
			return
		}
		// DELETE carries no body, and a plain form cannot send it.
		if r.Method != http.MethodGet && r.Method != http.MethodDelete {
			mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if mt != "application/json" {
				writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Send JSON."})
				return
			}
			limit := int64(maxAPIBody)
			if r.URL.Path == "/api/restore" {
				limit = maxVaultFile + 64<<10
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
		}
		h(w, r, key)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// failErr answers with an input error's sentence, or a generic one.
func failErr(w http.ResponseWriter, err error) {
	var in inputError
	if errors.As(err, &in) {
		fail(w, http.StatusUnprocessableEntity, string(in))
		return
	}
	if errors.Is(err, errVaultFull) {
		fail(w, http.StatusUnprocessableEntity, "The vault is full. Delete items you no longer need, or move large values elsewhere.")
		return
	}
	log.Printf("api: %v", err)
	fail(w, http.StatusInternalServerError, "The UC-1 could not do that. Try again.")
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return inputError("That is too large. Values hold up to 64 KB.")
		}
		return inputError("The request could not be read.")
	}
	return nil
}

var errVaultFull = errors.New("vault full")

// update loads the vault, lets fn change it and saves it. fn returns false
// to skip saving.
func (a *app) update(key []byte, fn func(d *data) (bool, error)) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	var d data
	if err := a.store.Load(key, &d); err != nil {
		return err
	}
	if err := d.check(); err != nil {
		return err
	}
	save, err := fn(&d)
	if err != nil || !save {
		return err
	}
	plain, err := json.Marshal(d)
	if err != nil {
		return err
	}
	size := len(plain)
	vault.Zero(plain)
	if size > maxPlain {
		return errVaultFull
	}
	return a.store.Save(key, d)
}

func (a *app) load(key []byte) (data, error) {
	var d data
	if err := a.store.Load(key, &d); err != nil {
		return d, err
	}
	return d, d.check()
}

// ---- views: what the page sees --------------------------------------------

type itemView struct {
	ID          string      `json:"id"`
	Kind        string      `json:"kind"`
	Name        string      `json:"name"`
	Provider    string      `json:"provider"`
	Project     string      `json:"project"`
	Environment string      `json:"environment"`
	Tags        []string    `json:"tags"`
	Expires     string      `json:"expires"`
	Notes       string      `json:"notes"`
	Favourite   bool        `json:"favourite"`
	Mode        string      `json:"mode,omitempty"` // "live" or "test" keys
	Fields      []fieldView `json:"fields"`
	SSH         *sshView    `json:"ssh,omitempty"`
	Created     time.Time   `json:"created"`
	Updated     time.Time   `json:"updated"`
}

// fieldView never carries a secret value: only plain fields show theirs.
type fieldView struct {
	Label  string `json:"label"`
	EnvVar string `json:"envVar"`
	Secret bool   `json:"secret"`
	Value  string `json:"value,omitempty"`
	Length int    `json:"length"`
}

type sshView struct {
	Type        string `json:"type"`
	Bits        int    `json:"bits"`
	Public      string `json:"public"`
	Fingerprint string `json:"fingerprint"`
	Comment     string `json:"comment"`
}

func view(it item) itemView {
	v := itemView{
		ID: it.ID, Kind: it.Kind, Name: it.Name, Provider: it.Provider, Project: it.Project,
		Environment: it.Environment, Tags: it.Tags, Expires: it.Expires, Notes: it.Notes,
		Favourite: it.Favourite, Created: it.Created, Updated: it.Updated, Fields: []fieldView{},
	}
	if v.Tags == nil {
		v.Tags = []string{}
	}
	for _, f := range it.Fields {
		fv := fieldView{Label: f.Label, EnvVar: f.EnvVar, Secret: f.Secret, Length: len([]rune(f.Value))}
		if !f.Secret {
			fv.Value = f.Value
		}
		v.Fields = append(v.Fields, fv)
		if m := keyMode(f.Value); m != "" && (v.Mode == "" || m == "live") {
			v.Mode = m
		}
	}
	if it.SSH != nil {
		v.SSH = &sshView{Type: it.SSH.Type, Bits: it.SSH.Bits, Public: it.SSH.Public, Fingerprint: it.SSH.Fingerprint, Comment: it.SSH.Comment}
	}
	return v
}

// keyMode tells live keys from test keys for providers that mark them in
// the key itself (Stripe and others that copied its scheme).
func keyMode(v string) string {
	for _, p := range []string{"sk_", "pk_", "rk_", "whsec_"} {
		if strings.HasPrefix(v, p) {
			rest := v[len(p):]
			switch {
			case strings.HasPrefix(rest, "live_"):
				return "live"
			case strings.HasPrefix(rest, "test_"):
				return "test"
			}
		}
	}
	return ""
}

// ---- endpoints ------------------------------------------------------------

func (a *app) apiState(w http.ResponseWriter, _ *http.Request, key []byte) {
	d, err := a.load(key)
	if err != nil {
		failErr(w, err)
		return
	}
	items := make([]itemView, 0, len(d.Items))
	for _, it := range d.Items {
		items = append(items, view(it))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":    items,
		"settings": map[string]int{"autoLockMinutes": int(d.Settings.autoLock() / time.Minute)},
		"activity": len(d.Activity),
	})
}

func (a *app) apiPing(w http.ResponseWriter, _ *http.Request, _ []byte) {
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) apiLock(w http.ResponseWriter, r *http.Request) {
	a.currentSessions().End(w, r)
	w.WriteHeader(http.StatusNoContent)
}

type itemInput struct {
	meta
	Fields []fieldInput `json:"fields"`
	// SSH keys
	Comment    string `json:"comment"`
	Type       string `json:"type"`
	PEM        string `json:"pem"`
	Passphrase string `json:"passphrase"`
}

func (a *app) apiCreate(w http.ResponseWriter, r *http.Request, key []byte) {
	var in itemInput
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	now := a.now().UTC()
	it := item{ID: web.NewID(), Kind: "secret", Created: now, Updated: now}
	if err := in.meta.apply(&it); err != nil {
		failErr(w, err)
		return
	}
	fields, err := buildFields(in.Fields, nil)
	if err != nil {
		failErr(w, err)
		return
	}
	it.Fields = fields
	a.add(w, key, it, "created")
}

// add stores a new item and answers with its view.
func (a *app) add(w http.ResponseWriter, key []byte, it item, action string) {
	err := a.update(key, func(d *data) (bool, error) {
		if len(d.Items) >= maxItems {
			return false, inputError("The vault holds at most 2000 items. Delete some first.")
		}
		d.Items = append(d.Items, it)
		d.sortItems()
		d.log(a.now(), action, &it, "")
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"item": view(it)})
}

func (a *app) apiUpdate(w http.ResponseWriter, r *http.Request, key []byte) {
	var in itemInput
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	var out item
	err := a.update(key, func(d *data) (bool, error) {
		it := d.find(r.PathValue("id"))
		if it == nil {
			return false, inputError("That item no longer exists.")
		}
		next := *it
		if err := in.meta.apply(&next); err != nil {
			return false, err
		}
		if next.Kind == "ssh" {
			k := *next.SSH
			k.Comment = clip(oneLine(in.Comment), 200)
			next.SSH = &k
		} else {
			fields, err := buildFields(in.Fields, it.Fields)
			if err != nil {
				return false, err
			}
			next.Fields = fields
		}
		next.Updated = a.now().UTC()
		*it = next
		out = next
		d.sortItems()
		d.log(a.now(), "updated", &out, "")
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": view(out)})
}

func (a *app) apiDelete(w http.ResponseWriter, r *http.Request, key []byte) {
	err := a.update(key, func(d *data) (bool, error) {
		it := d.find(r.PathValue("id"))
		if it == nil {
			return false, inputError("That item no longer exists.")
		}
		gone := *it
		d.remove(gone.ID)
		d.log(a.now(), "deleted", &gone, "")
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) apiFavourite(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		Favourite bool `json:"favourite"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	var out item
	err := a.update(key, func(d *data) (bool, error) {
		it := d.find(r.PathValue("id"))
		if it == nil {
			return false, inputError("That item no longer exists.")
		}
		it.Favourite = in.Favourite
		out = *it
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": view(out)})
}

// apiValue hands one secret value to the page, for a reveal or a copy, and
// records it in the activity log.
func (a *app) apiValue(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		Field   int    `json:"field"`
		Purpose string `json:"purpose"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	action := map[string]string{"reveal": "revealed", "copy": "copied"}[in.Purpose]
	if action == "" {
		fail(w, http.StatusBadRequest, "Unknown purpose.")
		return
	}
	var value string
	err := a.update(key, func(d *data) (bool, error) {
		it := d.find(r.PathValue("id"))
		if it == nil {
			return false, inputError("That item no longer exists.")
		}
		if it.Kind == "ssh" {
			if in.Field != 0 || in.Purpose != "copy" {
				return false, inputError("Export the private key instead.")
			}
			value = it.SSH.authorizedLine()
			return false, nil // public: nothing to record
		}
		if in.Field < 0 || in.Field >= len(it.Fields) {
			return false, inputError("That value no longer exists.")
		}
		f := it.Fields[in.Field]
		value = f.Value
		if !f.Secret {
			return false, nil
		}
		d.log(a.now(), action, it, f.Label)
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"value": value})
}

func (a *app) apiGenerate(w http.ResponseWriter, r *http.Request, key []byte) {
	var in itemInput
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	now := a.now().UTC()
	it := item{ID: web.NewID(), Kind: "ssh", Created: now, Updated: now}
	if err := in.meta.apply(&it); err != nil {
		failErr(w, err)
		return
	}
	priv, err := generateKey(in.Type)
	if err != nil {
		failErr(w, err)
		return
	}
	k, err := describeKey(priv, clip(oneLine(in.Comment), 200))
	if err != nil {
		failErr(w, err)
		return
	}
	it.SSH = k
	a.add(w, key, it, "generated")
}

func (a *app) apiImportKey(w http.ResponseWriter, r *http.Request, key []byte) {
	var in itemInput
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	now := a.now().UTC()
	it := item{ID: web.NewID(), Kind: "ssh", Created: now, Updated: now}
	if err := in.meta.apply(&it); err != nil {
		failErr(w, err)
		return
	}
	priv, comment, err := parsePrivateKey(in.PEM, in.Passphrase)
	switch {
	case errors.Is(err, errNeedPassphrase):
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "This key is protected by a passphrase. Type it once; Key Vault keeps the key decrypted inside the encrypted vault.", "needPassphrase": true})
		return
	case errors.Is(err, errWrongKeyPassphrase):
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "That passphrase does not decrypt the key. Try again.", "needPassphrase": true})
		return
	case err != nil:
		failErr(w, err)
		return
	}
	if c := oneLine(in.Comment); c != "" {
		comment = c
	}
	k, err := describeKey(priv, clip(comment, 200))
	if err != nil {
		failErr(w, err)
		return
	}
	it.SSH = k
	d, err := a.load(key)
	if err == nil {
		for _, old := range d.Items {
			if old.SSH != nil && old.SSH.Fingerprint == k.Fingerprint {
				fail(w, http.StatusConflict, "This key is already in the vault as “"+old.Name+"”.")
				return
			}
		}
	}
	a.add(w, key, it, "imported")
}

// apiPrivate exports a private key after the vault passphrase is typed
// again: it is the one way a private key leaves the device.
func (a *app) apiPrivate(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		VaultPassphrase string `json:"vaultPassphrase"`
		Passphrase      string `json:"passphrase"`
		Plain           bool   `json:"plain"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if !in.Plain && len(in.Passphrase) < 8 {
		fail(w, http.StatusUnprocessableEntity, "Choose a passphrase of at least 8 characters for the exported key.")
		return
	}
	if err := a.confirmPassphrase(in.VaultPassphrase); err != nil {
		failErr(w, err)
		return
	}
	var out []byte
	var name string
	err := a.update(key, func(d *data) (bool, error) {
		it := d.find(r.PathValue("id"))
		if it == nil || it.SSH == nil {
			return false, inputError("That key no longer exists.")
		}
		pass := in.Passphrase
		if in.Plain {
			pass = ""
		}
		var err error
		if out, err = exportPrivate(it.SSH, pass); err != nil {
			return false, err
		}
		name = keyFileName(it)
		detail := "private key, encrypted"
		if in.Plain {
			detail = "private key, unencrypted"
		}
		d.log(a.now(), "exported", it, detail)
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"filename": name, "content": string(out)})
}

// confirmPassphrase checks the vault passphrase typed again before a
// sensitive action.
func (a *app) confirmPassphrase(pass string) error {
	if pass == "" {
		return inputError("Type the vault passphrase.")
	}
	if a.currentSessions().Throttled() {
		return inputError("Wait a moment and try again.")
	}
	a.kdf.Lock()
	check, err := a.store.Unlock(pass)
	a.kdfDone()
	if err != nil {
		a.currentSessions().Failed()
		return inputError("That is not the vault passphrase.")
	}
	vault.Zero(check)
	return nil
}

// keyFileName suggests a file name like id_ed25519_work.
func keyFileName(it *item) string {
	name := "id_" + it.SSH.Type
	if s := strings.ToLower(envName(it.Name)); s != "" && s != "secret" {
		name += "_" + s
	}
	return name
}

func (a *app) apiExport(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		Project     string   `json:"project"`
		Environment string   `json:"environment"`
		Format      string   `json:"format"`
		IDs         []string `json:"ids"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if in.Format != "env" && in.Format != "shell" && in.Format != "json" {
		fail(w, http.StatusBadRequest, "Pick .env, shell or JSON.")
		return
	}
	var content []byte
	var name string
	err := a.update(key, func(d *data) (bool, error) {
		var picked []item
		want := map[string]bool{}
		for _, id := range in.IDs {
			want[id] = true
		}
		for _, it := range d.Items {
			if it.Kind != "secret" {
				continue
			}
			if len(in.IDs) > 0 {
				if want[it.ID] {
					picked = append(picked, it)
				}
				continue
			}
			if it.Project == in.Project && (in.Environment == "*" || it.Environment == in.Environment) {
				picked = append(picked, it)
			}
		}
		pairs := envPairs(picked)
		if len(pairs) == 0 {
			return false, inputError("There are no secrets to export here.")
		}
		title := "Project " + orDefault(in.Project, "(none)")
		if in.Environment != "" && in.Environment != "*" {
			title += ", " + in.Environment
		}
		var ext string
		content, _, ext = formatExport(in.Format, title, pairs, a.now())
		base := strings.ToLower(envName(orDefault(in.Project, "secrets")))
		if in.Environment != "" && in.Environment != "*" {
			base += "." + in.Environment
		}
		switch ext {
		case ".env":
			name = base + ".env"
		default:
			name = base + ext
		}
		d.log(a.now(), "exported", nil, title+" as "+ext+" ("+plural(len(pairs), "variable")+")")
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"filename": name, "content": string(content)})
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

func plural(n int, one string) string {
	if n == 1 {
		return "1 " + one
	}
	return strconv.Itoa(n) + " " + one + "s"
}

// apiImport adds secrets the page parsed from a .env file.
func (a *app) apiImport(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		Project     string      `json:"project"`
		Environment string      `json:"environment"`
		Items       []itemInput `json:"items"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if len(in.Items) == 0 {
		fail(w, http.StatusUnprocessableEntity, "Pick at least one variable to import.")
		return
	}
	if len(in.Items) > 500 {
		fail(w, http.StatusUnprocessableEntity, "Import at most 500 variables at once.")
		return
	}
	now := a.now().UTC()
	var items []item
	for _, ii := range in.Items {
		ii.Project, ii.Environment = in.Project, in.Environment
		it := item{ID: web.NewID(), Kind: "secret", Created: now, Updated: now}
		if err := ii.meta.apply(&it); err != nil {
			failErr(w, err)
			return
		}
		fields, err := buildFields(ii.Fields, nil)
		if err != nil {
			failErr(w, inputError(it.Name+": "+err.Error()))
			return
		}
		it.Fields = fields
		items = append(items, it)
	}
	err := a.update(key, func(d *data) (bool, error) {
		if len(d.Items)+len(items) > maxItems {
			return false, inputError("The vault holds at most 2000 items.")
		}
		d.Items = append(d.Items, items...)
		d.sortItems()
		d.log(a.now(), "imported", nil, plural(len(items), "item")+" from a .env file into "+orDefault(in.Project, "no project"))
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]int{"added": len(items)})
}

func (a *app) apiActivity(w http.ResponseWriter, _ *http.Request, key []byte) {
	d, err := a.load(key)
	if err != nil {
		failErr(w, err)
		return
	}
	// Newest first.
	out := make([]activity, 0, len(d.Activity))
	for i := len(d.Activity) - 1; i >= 0; i-- {
		out = append(out, d.Activity[i])
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": out})
}

func (a *app) apiClearActivity(w http.ResponseWriter, _ *http.Request, key []byte) {
	err := a.update(key, func(d *data) (bool, error) {
		d.Activity = []activity{}
		d.log(a.now(), "cleared activity", nil, "")
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) apiSettings(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		AutoLockMinutes int `json:"autoLockMinutes"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if in.AutoLockMinutes < minAutoLock || in.AutoLockMinutes > maxAutoLock {
		fail(w, http.StatusUnprocessableEntity, "Choose an auto-lock time between 1 and 240 minutes.")
		return
	}
	var st settings
	err := a.update(key, func(d *data) (bool, error) {
		d.Settings.AutoLockMinutes = in.AutoLockMinutes
		st = d.Settings
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	// Move this browser to a session table with the new timeout.
	own := append([]byte(nil), key...)
	a.startSession(w, own, st.autoLock())
	writeJSON(w, http.StatusOK, map[string]int{"autoLockMinutes": in.AutoLockMinutes})
}

func (a *app) apiPassphrase(w http.ResponseWriter, r *http.Request, key []byte) {
	var in struct {
		Current string `json:"current"`
		New     string `json:"new"`
		Confirm string `json:"confirm"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if in.New != in.Confirm {
		fail(w, http.StatusUnprocessableEntity, "The new passphrases do not match.")
		return
	}
	if len(in.New) < 8 {
		fail(w, http.StatusUnprocessableEntity, "Use a new passphrase of at least 8 characters.")
		return
	}
	if err := a.confirmPassphrase(in.Current); err != nil {
		failErr(w, err)
		return
	}
	a.kdf.Lock()
	a.mu.Lock()
	var d data
	err := a.store.Load(key, &d)
	var newKey []byte
	if err == nil {
		d.log(a.now(), "changed passphrase", nil, "")
		// Create seals the data with a new salt and replaces the file
		// atomically.
		newKey, err = a.store.Create(in.New, d)
	}
	a.mu.Unlock()
	a.kdfDone()
	if err != nil {
		failErr(w, err)
		return
	}
	a.endAll()
	a.startSession(w, newKey, d.Settings.autoLock())
	w.WriteHeader(http.StatusNoContent)
}

// apiBackup hands the page the sealed vault file as it is on disk: it opens
// only with the vault passphrase.
func (a *app) apiBackup(w http.ResponseWriter, _ *http.Request, key []byte) {
	err := a.update(key, func(d *data) (bool, error) {
		d.log(a.now(), "backed up", nil, "")
		return true, nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.mu.Lock()
	raw, err := os.ReadFile(a.store.Path)
	a.mu.Unlock()
	if err != nil {
		failErr(w, err)
		return
	}
	name := "keyvault-backup-" + a.now().UTC().Format("2006-01-02") + ".ukv"
	writeJSON(w, http.StatusOK, map[string]string{"filename": name, "content": string(raw)})
}

// apiRestore replaces the vault with a backup, once its passphrase opens
// it.
func (a *app) apiRestore(w http.ResponseWriter, r *http.Request, _ []byte) {
	var in struct {
		Backup     string `json:"backup"`
		Passphrase string `json:"passphrase"`
	}
	if err := decode(r, &in); err != nil {
		fail(w, http.StatusUnprocessableEntity, "That backup is too large or not a Key Vault backup.")
		return
	}
	if len(in.Backup) == 0 || len(in.Backup) > maxVaultFile {
		fail(w, http.StatusUnprocessableEntity, "Choose a Key Vault backup file (.ukv).")
		return
	}
	if a.currentSessions().Throttled() {
		fail(w, http.StatusTooManyRequests, "Wait a moment and try again.")
		return
	}
	tmp := filepath.Join(a.dir, "restore.tmp")
	defer os.Remove(tmp)
	if err := web.AtomicWrite(tmp, []byte(in.Backup), 0o600); err != nil {
		failErr(w, err)
		return
	}
	trial := vault.Store{Path: tmp}
	a.kdf.Lock()
	newKey, err := trial.Unlock(in.Passphrase)
	a.kdfDone()
	switch {
	case errors.Is(err, vault.ErrWrongPassphrase):
		a.currentSessions().Failed()
		fail(w, http.StatusUnprocessableEntity, "That passphrase does not open this backup. Use the passphrase the vault had when the backup was made.")
		return
	case err != nil:
		fail(w, http.StatusUnprocessableEntity, "That file is not a Key Vault backup.")
		return
	}
	var d data
	if err := trial.Load(newKey, &d); err != nil || d.check() != nil {
		vault.Zero(newKey)
		fail(w, http.StatusUnprocessableEntity, "That file is a vault from another app, not a Key Vault backup.")
		return
	}
	a.mu.Lock()
	d.log(a.now(), "restored backup", nil, plural(len(d.Items), "item"))
	err = trial.Save(newKey, d)
	if err == nil {
		err = os.Rename(tmp, a.store.Path)
	}
	a.mu.Unlock()
	if err != nil {
		vault.Zero(newKey)
		failErr(w, err)
		return
	}
	a.endAll()
	a.startSession(w, newKey, d.Settings.autoLock())
	writeJSON(w, http.StatusOK, map[string]int{"items": len(d.Items)})
}

func (a *app) apiErase(w http.ResponseWriter, r *http.Request, _ []byte) {
	var in struct {
		Confirm string `json:"confirm"`
	}
	if err := decode(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if in.Confirm != "ERASE" {
		fail(w, http.StatusUnprocessableEntity, "Type ERASE in capitals to erase the vault.")
		return
	}
	if err := a.erase(); err != nil {
		failErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
