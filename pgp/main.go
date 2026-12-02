// Command pgp keeps OpenPGP keys on the UC-1 and does encryption,
// decryption, signing and verification there, so private keys never reach
// the host computer.
package main

import (
	"bytes"
	"errors"
	"flag"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ProtonMail/gopenpgp/v3/crypto"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const maxUpload = 10 << 20

type app struct {
	keys *keyring
	held *hold.Store
}

func main() {
	listen := flag.String("listen", web.EnvOr("PGP_LISTEN", "127.0.0.1:8302"), "listen address")
	state := flag.String("state", web.EnvOr("PGP_STATE", "pgpdata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	a, err := newApp(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("pgp listening on %s", *listen)
	log.Fatal(web.Serve(*listen, a.handler()))
}

func newApp(state string) (*app, error) {
	dir := filepath.Join(state, "keys")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &app{keys: &keyring{dir: dir}, held: &hold.Store{MaxBytes: 32 << 20, TTL: 5 * time.Minute}}, nil
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", web.Healthz)
	mux.HandleFunc("GET /{$}", a.keysPage)
	mux.HandleFunc("GET /key", a.keyPage)
	mux.HandleFunc("GET /key/public", a.publicKey)
	mux.HandleFunc("POST /key/private", a.privateKey)
	mux.HandleFunc("POST /key/delete", a.deleteKey)
	mux.HandleFunc("GET /generate", a.form("generate"))
	mux.HandleFunc("POST /generate", a.generate)
	mux.HandleFunc("GET /import", a.form("import"))
	mux.HandleFunc("POST /import", a.importKeys)
	mux.HandleFunc("GET /encrypt", a.form("encrypt"))
	mux.HandleFunc("POST /encrypt", a.encrypt)
	mux.HandleFunc("GET /decrypt", a.form("decrypt"))
	mux.HandleFunc("POST /decrypt", a.decrypt)
	mux.HandleFunc("GET /sign", a.form("sign"))
	mux.HandleFunc("POST /sign", a.sign)
	mux.HandleFunc("GET /verify", a.form("verify"))
	mux.HandleFunc("POST /verify", a.verify)
	mux.HandleFunc("GET /download", a.held.Serve)
	return web.Guard(mux)
}

func (a *app) base(mode string) page {
	keys, err := a.keys.list()
	p := page{Mode: mode, Keys: keys}
	if err != nil {
		p.Err = "The keyring could not be read."
	}
	return p
}

func (a *app) form(mode string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := a.base(mode)
		p.Pick = r.URL.Query().Get("fp")
		render(w, p)
	}
}

func (a *app) keysPage(w http.ResponseWriter, _ *http.Request) { render(w, a.base("keys")) }

func (a *app) keyPage(w http.ResponseWriter, r *http.Request) {
	k, err := a.keys.get(r.URL.Query().Get("fp"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	pub, err := k.key.GetArmoredPublicKey()
	if err != nil {
		http.Error(w, "key", http.StatusInternalServerError)
		return
	}
	p := a.base("key")
	p.Open = &k
	p.Output = pub
	render(w, p)
}

func (a *app) publicKey(w http.ResponseWriter, r *http.Request) {
	k, err := a.keys.get(r.URL.Query().Get("fp"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	pub, err := k.key.GetArmoredPublicKey()
	if err != nil {
		http.Error(w, "key", http.StatusInternalServerError)
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/pgp-keys")
	w.Header().Set("Content-Disposition", hold.Attachment(k.KeyID+".pub.asc"))
	_, _ = io.WriteString(w, pub)
}

// privateKey exports a secret key. It stays locked with its passphrase,
// and the passphrase must be given to prove the request is the owner's.
func (a *app) privateKey(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	k, err := a.keys.get(r.PostForm.Get("fp"))
	if err != nil || !k.Private {
		http.NotFound(w, r)
		return
	}
	fail := func(msg string) {
		p := a.base("key")
		p.Open = &k
		p.Output, _ = k.key.GetArmoredPublicKey()
		p.Err = msg
		render(w, p)
	}
	if r.PostForm.Get("understand") != "yes" {
		fail("Confirm that you understand what exporting a private key means.")
		return
	}
	u, err := k.key.Unlock([]byte(r.PostForm.Get("passphrase")))
	if err != nil {
		fail("That passphrase does not unlock this key.")
		return
	}
	u.ClearPrivateParams()
	armored, err := k.key.Armor()
	if err != nil {
		fail("The key could not be exported.")
		return
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "application/pgp-keys")
	w.Header().Set("Content-Disposition", hold.Attachment(k.KeyID+".secret.asc"))
	_, _ = io.WriteString(w, armored)
}

func (a *app) deleteKey(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	k, err := a.keys.get(r.PostForm.Get("fp"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if k.Private && r.PostForm.Get("confirm") != "DELETE" {
		p := a.base("key")
		p.Open = &k
		p.Output, _ = k.key.GetArmoredPublicKey()
		p.Err = "Type DELETE to remove a private key. Messages encrypted to it can no longer be read."
		render(w, p)
		return
	}
	if err := a.keys.remove(k.Fingerprint); err != nil {
		p := a.base("keys")
		p.Err = "The key could not be deleted."
		render(w, p)
		return
	}
	redirect(w, "./")
}

func (a *app) generate(w http.ResponseWriter, r *http.Request) {
	if !parseSmall(w, r) {
		return
	}
	f := r.PostForm
	fail := func(msg string) {
		p := a.base("generate")
		p.Err = msg
		p.Values = map[string]string{"name": f.Get("name"), "email": f.Get("email"), "algo": f.Get("algo"), "years": f.Get("years")}
		render(w, p)
	}
	if f.Get("passphrase") != f.Get("confirm") {
		fail("The two passphrases do not match.")
		return
	}
	years, _ := strconv.Atoi(f.Get("years"))
	if years < 0 || years > 10 {
		years = 2
	}
	k, err := generateKey(f.Get("name"), f.Get("email"), f.Get("passphrase"), f.Get("algo"), years)
	if err != nil {
		fail(sentence(err))
		return
	}
	info, _, err := a.keys.add(k)
	if err != nil {
		fail("The key could not be saved.")
		return
	}
	redirect(w, "key?fp="+info.Fingerprint)
}

func (a *app) importKeys(w http.ResponseWriter, r *http.Request) {
	data, _, ok := a.input(w, r, "keys", "file")
	if !ok {
		return
	}
	fail := func(msg string) {
		p := a.base("import")
		p.Err = msg
		render(w, p)
	}
	keys, err := parseKeys(data)
	if err != nil {
		fail(sentence(err))
		return
	}
	var added, kept []string
	for _, k := range keys {
		info, changed, err := a.keys.add(k)
		if err != nil {
			fail(sentence(err))
			return
		}
		if changed {
			added = append(added, info.Name())
		} else {
			kept = append(kept, info.Name())
		}
	}
	p := a.base("keys")
	if len(added) > 0 {
		p.Notice = "Imported: " + strings.Join(added, ", ") + "."
	}
	if len(kept) > 0 {
		p.Notice += " Already here with its private key: " + strings.Join(kept, ", ") + "."
	}
	render(w, p)
}

func (a *app) encrypt(w http.ResponseWriter, r *http.Request) {
	data, name, ok := a.input(w, r, "text", "file")
	if !ok {
		return
	}
	all, _ := a.keys.list()
	fail := func(msg string) {
		p := a.base("encrypt")
		p.Err = msg
		render(w, p)
	}
	var recipients []*crypto.Key
	for _, fp := range r.MultipartForm.Value["to"] {
		for _, k := range all {
			if k.Fingerprint == fp {
				pub, err := k.key.ToPublic()
				if err == nil {
					recipients = append(recipients, pub)
				}
			}
		}
	}
	var signer *crypto.Key
	if fp := r.FormValue("signer"); fp != "" {
		own := unlockOwn(all, r.FormValue("passphrase"), fp)
		if len(own) == 0 {
			fail("That passphrase does not unlock the signing key.")
			return
		}
		signer = own[0]
		defer signer.ClearPrivateParams()
	}
	asFile := name != ""
	out, err := encrypt(data, recipients, signer, !asFile || r.FormValue("armor") == "yes")
	if err != nil {
		fail(sentence(err))
		return
	}
	p := a.base("result")
	p.Title = "Encrypted"
	if asFile {
		ext := ".gpg"
		if r.FormValue("armor") == "yes" {
			ext = ".asc"
		}
		p.Download = a.held.Put(name+ext, "application/pgp-encrypted", out)
		p.FileName = name + ext
	} else {
		p.Output = string(out)
	}
	render(w, p)
}

func (a *app) decrypt(w http.ResponseWriter, r *http.Request) {
	data, name, ok := a.input(w, r, "text", "file")
	if !ok {
		return
	}
	all, _ := a.keys.list()
	own := unlockOwn(all, r.FormValue("passphrase"), "")
	defer clearAll(own)
	plain, inner, sig, err := decrypt(data, own, all)
	if err != nil {
		p := a.base("decrypt")
		p.Err = sentence(err)
		render(w, p)
		return
	}
	p := a.base("result")
	p.Title = "Decrypted"
	p.Sig = &sig
	if name == "" && utf8.Valid(plain) && len(plain) < 1<<20 && !bytes.ContainsRune(plain, 0) {
		p.Output = string(plain)
	} else {
		out := inner
		if out == "" {
			out = strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(name, ".gpg"), ".asc"), ".pgp")
		}
		if out == "" || out == name {
			out = "decrypted"
		}
		out = filepath.Base(out)
		p.Download = a.held.Put(out, "application/octet-stream", plain)
		p.FileName = out
	}
	render(w, p)
}

func (a *app) sign(w http.ResponseWriter, r *http.Request) {
	data, name, ok := a.input(w, r, "text", "file")
	if !ok {
		return
	}
	all, _ := a.keys.list()
	fail := func(msg string) {
		p := a.base("sign")
		p.Err = msg
		render(w, p)
	}
	own := unlockOwn(all, r.FormValue("passphrase"), r.FormValue("signer"))
	defer clearAll(own)
	if len(own) == 0 {
		fail("That passphrase does not unlock the signing key.")
		return
	}
	detached := name != ""
	out, err := signData(data, own[0], detached)
	if err != nil {
		fail(sentence(err))
		return
	}
	p := a.base("result")
	p.Title = "Signed"
	if detached {
		p.Download = a.held.Put(name+".asc", "application/pgp-signature", out)
		p.FileName = name + ".asc"
		p.Notice = "Send this signature file alongside " + name + "."
	} else {
		p.Output = string(out)
	}
	render(w, p)
}

func (a *app) verify(w http.ResponseWriter, r *http.Request) {
	data, name, ok := a.input(w, r, "text", "file")
	if !ok {
		return
	}
	all, _ := a.keys.list()
	fail := func(msg string) {
		p := a.base("verify")
		p.Err = msg
		render(w, p)
	}
	p := a.base("result")
	p.Title = "Verified"
	if name != "" {
		sigData, _, err := fileOrText(r, "signature", "sigfile")
		if err != nil || len(bytes.TrimSpace(sigData)) == 0 {
			fail("Add the detached signature (.asc or .sig) for the file.")
			return
		}
		sig, err := verifyDetached(data, sigData, all)
		if err != nil {
			fail(sentence(err))
			return
		}
		p.Sig = &sig
		p.Notice = "File: " + name
	} else {
		text, sig, err := verifyClear(data, all)
		if err != nil {
			fail(sentence(err))
			return
		}
		p.Sig = &sig
		p.Output = string(text)
	}
	render(w, p)
}

// input reads the request's file field, or its text field when no file was
// chosen. name is the uploaded file's base name, empty for text.
func (a *app) input(w http.ResponseWriter, r *http.Request, textField, fileField string) ([]byte, string, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload)
	if err := r.ParseMultipartForm(maxUpload); err != nil {
		if errors.Is(err, http.ErrNotMultipart) {
			http.Error(w, "form", http.StatusBadRequest)
			return nil, "", false
		}
		p := a.base(strings.TrimPrefix(r.URL.Path, "/"))
		p.Err = "The upload is too large. The UC-1 accepts files up to 8 MB."
		render(w, p)
		return nil, "", false
	}
	data, name, err := fileOrText(r, textField, fileField)
	if err != nil || len(data) == 0 {
		p := a.base(strings.TrimPrefix(r.URL.Path, "/"))
		p.Err = "Paste some text or choose a file."
		render(w, p)
		return nil, "", false
	}
	return data, name, true
}

func fileOrText(r *http.Request, textField, fileField string) ([]byte, string, error) {
	if r.MultipartForm != nil {
		if fhs := r.MultipartForm.File[fileField]; len(fhs) > 0 && fhs[0].Size > 0 {
			return readPart(fhs[0])
		}
	}
	text := strings.ReplaceAll(r.FormValue(textField), "\r\n", "\n")
	return []byte(text), "", nil
}

func readPart(fh *multipart.FileHeader) ([]byte, string, error) {
	f, err := fh.Open()
	if err != nil {
		return nil, "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxUpload))
	return data, filepath.Base(fh.Filename), err
}

func parseSmall(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<16)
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

func sentence(err error) string {
	s := err.Error()
	if s == "" {
		return s
	}
	s = strings.ToUpper(s[:1]) + s[1:]
	if !strings.HasSuffix(s, ".") {
		s += "."
	}
	return s
}
