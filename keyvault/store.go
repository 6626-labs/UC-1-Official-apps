package main

import (
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// formatVersion is the version of the data sealed inside the vault. A newer
// app reads older versions; an older app refuses newer ones.
const formatVersion = 1

// appMarker tells a Key Vault vault (or backup) from another app's vault:
// every official app seals its data with the same vault package.
const appMarker = "keyvault"

// Limits keep one request, and the vault as a whole, small.
const (
	maxItems      = 2000
	maxFields     = 12
	maxValue      = 64 << 10 // one secret value (a service-account JSON fits)
	maxNotes      = 16 << 10
	maxName       = 200
	maxTags       = 16
	maxTag        = 40
	maxActivity   = 1000
	maxVaultBytes = 16 << 20 // the sealed vault file, also the restore cap
)

// data is everything sealed in the vault file.
type data struct {
	App      string     `json:"app"`
	Format   int        `json:"format"`
	Items    []item     `json:"items"`
	Activity []activity `json:"activity"`
	Settings settings   `json:"settings"`
}

type settings struct {
	AutoLockMinutes int `json:"autoLockMinutes"`
}

const (
	defaultAutoLock = 10
	minAutoLock     = 1
	maxAutoLock     = 240
)

func (s settings) autoLock() time.Duration {
	m := s.AutoLockMinutes
	if m < minAutoLock || m > maxAutoLock {
		m = defaultAutoLock
	}
	return time.Duration(m) * time.Minute
}

// item is one SSH key or one secret (API key, token, password...).
type item struct {
	ID          string    `json:"id"`
	Kind        string    `json:"kind"` // "ssh" or "secret"
	Name        string    `json:"name"`
	Provider    string    `json:"provider,omitempty"`
	Project     string    `json:"project,omitempty"`
	Environment string    `json:"environment,omitempty"` // development, staging, production
	Tags        []string  `json:"tags,omitempty"`
	Expires     string    `json:"expires,omitempty"` // YYYY-MM-DD
	Notes       string    `json:"notes,omitempty"`
	Favourite   bool      `json:"favourite,omitempty"`
	Fields      []field   `json:"fields,omitempty"`
	SSH         *sshKey   `json:"ssh,omitempty"`
	Created     time.Time `json:"created"`
	Updated     time.Time `json:"updated"`
}

// field is one value of a secret. Secret fields are only sent to the browser
// on an explicit reveal or copy; plain fields (a region, an account ID, a
// user name) are shown like any other detail.
type field struct {
	Label  string `json:"label"`
	Value  string `json:"value"`
	EnvVar string `json:"envVar,omitempty"`
	Secret bool   `json:"secret"`
}

// sshKey holds a private key, always stored unencrypted inside the vault
// (the vault itself is the encryption), with what the page shows about it.
type sshKey struct {
	Type        string `json:"type"` // ed25519, ecdsa, rsa
	Bits        int    `json:"bits"`
	Private     string `json:"private"` // OpenSSH PEM, no passphrase
	Public      string `json:"public"`  // authorized_keys line without comment
	Fingerprint string `json:"fingerprint"`
	Comment     string `json:"comment,omitempty"`
}

type activity struct {
	Time   time.Time `json:"time"`
	Action string    `json:"action"`
	ItemID string    `json:"itemId,omitempty"`
	Name   string    `json:"name,omitempty"`
	Detail string    `json:"detail,omitempty"`
}

func newData() data {
	return data{App: appMarker, Format: formatVersion, Items: []item{}, Activity: []activity{}, Settings: settings{AutoLockMinutes: defaultAutoLock}}
}

var errNotKeyVault = errors.New("this is not a Key Vault vault")
var errNewerFormat = errors.New("this vault was written by a newer Key Vault")

// check accepts data this version understands and fills in what older
// versions left out.
func (d *data) check() error {
	if d.App != appMarker {
		return errNotKeyVault
	}
	if d.Format > formatVersion {
		return errNewerFormat
	}
	d.Format = formatVersion
	if d.Items == nil {
		d.Items = []item{}
	}
	if d.Activity == nil {
		d.Activity = []activity{}
	}
	if d.Settings.AutoLockMinutes == 0 {
		d.Settings.AutoLockMinutes = defaultAutoLock
	}
	return nil
}

func (d *data) find(id string) *item {
	for i := range d.Items {
		if d.Items[i].ID == id {
			return &d.Items[i]
		}
	}
	return nil
}

func (d *data) remove(id string) bool {
	for i := range d.Items {
		if d.Items[i].ID == id {
			d.Items = append(d.Items[:i], d.Items[i+1:]...)
			return true
		}
	}
	return false
}

// log records an action in the activity log, newest last, dropping the
// oldest entries past the cap.
func (d *data) log(now time.Time, action string, it *item, detail string) {
	a := activity{Time: now.UTC(), Action: action, Detail: clip(detail, 200)}
	if it != nil {
		a.ItemID, a.Name = it.ID, it.Name
	}
	d.Activity = append(d.Activity, a)
	if over := len(d.Activity) - maxActivity; over > 0 {
		d.Activity = append([]activity(nil), d.Activity[over:]...)
	}
}

func (d *data) sortItems() {
	sort.SliceStable(d.Items, func(i, j int) bool {
		return strings.ToLower(d.Items[i].Name) < strings.ToLower(d.Items[j].Name)
	})
}

// ---- validation -----------------------------------------------------------

var (
	envVarRe   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	providerRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
	dateRe     = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

var environments = map[string]bool{"": true, "development": true, "staging": true, "production": true}

type inputError string

func (e inputError) Error() string { return string(e) }

// meta is what a person edits about any item; values are handled apart.
type meta struct {
	Name        string   `json:"name"`
	Provider    string   `json:"provider"`
	Project     string   `json:"project"`
	Environment string   `json:"environment"`
	Tags        []string `json:"tags"`
	Expires     string   `json:"expires"`
	Notes       string   `json:"notes"`
	Favourite   bool     `json:"favourite"`
}

// apply validates m and copies it onto it.
func (m meta) apply(it *item) error {
	name := oneLine(m.Name)
	if name == "" {
		return inputError("Give the item a name.")
	}
	if utf8.RuneCountInString(name) > maxName {
		return inputError("The name is too long. Keep it under 200 characters.")
	}
	prov := strings.TrimSpace(m.Provider)
	if prov != "" && !providerRe.MatchString(prov) {
		return inputError("Unknown provider.")
	}
	if !environments[m.Environment] {
		return inputError("Pick Development, Staging or Production as the environment.")
	}
	exp := strings.TrimSpace(m.Expires)
	if exp != "" {
		if !dateRe.MatchString(exp) {
			return inputError("Write the expiry date as YYYY-MM-DD.")
		}
		if _, err := time.Parse("2006-01-02", exp); err != nil {
			return inputError("That expiry date does not exist.")
		}
	}
	if len(m.Notes) > maxNotes {
		return inputError("The notes are too long. Keep them under 16 KB.")
	}
	if !utf8.ValidString(m.Notes) {
		return inputError("The notes must be text.")
	}
	tags, err := cleanTags(m.Tags)
	if err != nil {
		return err
	}
	it.Name = name
	it.Provider = prov
	it.Project = clip(oneLine(m.Project), 100)
	it.Environment = m.Environment
	it.Tags = tags
	it.Expires = exp
	it.Notes = strings.ReplaceAll(m.Notes, "\r\n", "\n")
	it.Favourite = m.Favourite
	return nil
}

func cleanTags(in []string) ([]string, error) {
	if len(in) > maxTags {
		return nil, inputError("Use at most 16 tags.")
	}
	seen := map[string]bool{}
	var out []string
	for _, t := range in {
		t = strings.ToLower(oneLine(t))
		t = strings.TrimPrefix(t, "#")
		if t == "" || seen[t] {
			continue
		}
		if utf8.RuneCountInString(t) > maxTag {
			return nil, inputError("A tag is too long. Keep tags under 40 characters.")
		}
		seen[t] = true
		out = append(out, t)
	}
	sort.Strings(out)
	return out, nil
}

// fieldInput is a field as the editor sends it. A nil Value on an existing
// field keeps the stored value, so editing never needs the secret in the
// page.
type fieldInput struct {
	Label  string  `json:"label"`
	Value  *string `json:"value"`
	EnvVar string  `json:"envVar"`
	Secret bool    `json:"secret"`
	Keep   int     `json:"keep"` // index of the stored field to keep the value of, -1 for none
}

// buildFields validates the edited fields against the stored ones.
func buildFields(in []fieldInput, old []field) ([]field, error) {
	if len(in) == 0 {
		return nil, inputError("Add at least one value.")
	}
	if len(in) > maxFields {
		return nil, inputError("An item holds at most 12 values.")
	}
	out := make([]field, 0, len(in))
	hasValue := false
	for _, f := range in {
		label := clip(oneLine(f.Label), 60)
		if label == "" {
			label = "Value"
		}
		env := strings.TrimSpace(f.EnvVar)
		if env != "" && !envVarRe.MatchString(env) {
			return nil, inputError("“" + env + "” is not a valid environment variable name. Use letters, digits and _, not starting with a digit.")
		}
		var value string
		switch {
		case f.Value != nil:
			value = *f.Value
		case f.Keep >= 0 && f.Keep < len(old):
			value = old[f.Keep].Value
		}
		if len(value) > maxValue {
			return nil, inputError("A value is too long. Values hold up to 64 KB.")
		}
		if !utf8.ValidString(value) {
			return nil, inputError("Values must be text.")
		}
		value = strings.TrimRight(strings.ReplaceAll(value, "\r\n", "\n"), "\n")
		if value == "" {
			// An optional value left empty (a session token, a region) is
			// not kept.
			continue
		}
		if strings.TrimSpace(value) != "" {
			hasValue = true
		}
		out = append(out, field{Label: label, Value: value, EnvVar: env, Secret: f.Secret})
	}
	if !hasValue {
		return nil, inputError("Fill in at least one value.")
	}
	return out, nil
}

// oneLine trims s and turns any line breaks or tabs into spaces.
func oneLine(s string) string {
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	return strings.TrimSpace(s)
}

// clip cuts s to at most n bytes on a rune boundary.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}
