package main

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/ProtonMail/gopenpgp/v3/crypto"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

func mustKeyring(t *testing.T) (*app, []keyInfo) {
	t.Helper()
	a, err := newApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, who := range []string{"alice", "bob"} {
		k, err := generateKey(who, who+"@example.com", who+"-passphrase", "c25519", 1)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := a.keys.add(k); err != nil {
			t.Fatal(err)
		}
	}
	all, err := a.keys.list()
	if err != nil || len(all) != 2 {
		t.Fatalf("list %v %v", all, err)
	}
	return a, all
}

func find(all []keyInfo, name string) keyInfo {
	for _, k := range all {
		if strings.HasPrefix(k.Name(), name) {
			return k
		}
	}
	panic(name)
}

func TestEncryptDecryptSigned(t *testing.T) {
	_, all := mustKeyring(t)
	alice, bob := find(all, "alice"), find(all, "bob")
	if !alice.Private || alice.Expires.IsZero() || alice.Algorithm == "" {
		t.Fatalf("alice %+v", alice)
	}
	signer := unlockOwn(all, "alice-passphrase", alice.Fingerprint)
	if len(signer) != 1 {
		t.Fatal("alice did not unlock")
	}
	bobPub, _ := bob.key.ToPublic()
	msg, err := encrypt([]byte("meet at noon"), []*crypto.Key{bobPub}, signer[0], true)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(msg, []byte("-----BEGIN PGP MESSAGE-----")) {
		t.Fatalf("not armored: %s", msg[:40])
	}
	if _, _, _, err := decrypt(msg, unlockOwn(all, "alice-passphrase", ""), all); err == nil {
		t.Fatal("alice decrypted a message only for bob")
	}
	plain, _, sig, err := decrypt(msg, unlockOwn(all, "bob-passphrase", ""), all)
	if err != nil || string(plain) != "meet at noon" {
		t.Fatalf("%q %v", plain, err)
	}
	if sig.State != "good" || !strings.Contains(sig.Signer, "alice") {
		t.Fatalf("signature %+v", sig)
	}
	if got := unlockOwn(all, "wrong", ""); len(got) != 0 {
		t.Fatal("wrong passphrase unlocked a key")
	}
}

func TestSignVerify(t *testing.T) {
	_, all := mustKeyring(t)
	alice := find(all, "alice")
	k := unlockOwn(all, "alice-passphrase", alice.Fingerprint)[0]
	clear, err := signData([]byte("statement\n"), k, false)
	if err != nil {
		t.Fatal(err)
	}
	text, sig, err := verifyClear(clear, all)
	if err != nil || sig.State != "good" || !strings.Contains(string(text), "statement") {
		t.Fatalf("%q %+v %v", text, sig, err)
	}
	tampered := bytes.Replace(clear, []byte("statement"), []byte("statemenT"), 1)
	if _, sig, _ := verifyClear(tampered, all); sig.State != "bad" {
		t.Fatalf("tampered message verified: %+v", sig)
	}
	// Signing clears the unlocked key from memory, so unlock again.
	k = unlockOwn(all, "alice-passphrase", alice.Fingerprint)[0]
	det, err := signData([]byte{0, 1, 2, 3}, k, true)
	if err != nil {
		t.Fatal(err)
	}
	if sig, err := verifyDetached([]byte{0, 1, 2, 3}, det, all); err != nil || sig.State != "good" {
		t.Fatalf("%+v %v", sig, err)
	}
	if sig, _ := verifyDetached([]byte{0, 1, 2, 4}, det, all); sig.State != "bad" {
		t.Fatalf("changed file verified: %+v", sig)
	}
}

func TestUnlockedPrivateKeyRefused(t *testing.T) {
	a, all := mustKeyring(t)
	u := unlockOwn(all, "alice-passphrase", "")[0]
	if _, _, err := a.keys.add(u); err == nil {
		t.Fatal("an unprotected private key was stored")
	}
}

func TestImportDoesNotDowngrade(t *testing.T) {
	a, all := mustKeyring(t)
	alice := find(all, "alice")
	pub, _ := alice.key.GetArmoredPublicKey()
	keys, err := parseKeys([]byte(pub))
	if err != nil {
		t.Fatal(err)
	}
	if _, changed, _ := a.keys.add(keys[0]); changed {
		t.Fatal("public key replaced the private key")
	}
	again, _ := a.keys.get(alice.Fingerprint)
	if !again.Private {
		t.Fatal("private key lost")
	}
}

func multipartReq(t *testing.T, target string, fields map[string][]string, files map[string][]byte) *http.Request {
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, vs := range fields {
		for _, v := range vs {
			_ = mw.WriteField(k, v)
		}
	}
	for k, data := range files {
		fw, _ := mw.CreateFormFile(k, "report.pdf")
		_, _ = fw.Write(data)
	}
	mw.Close()
	req := httptest.NewRequest("POST", target, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req
}

func TestHTTPFileRoundTrip(t *testing.T) {
	a, all := mustKeyring(t)
	h := a.handler()
	bob := find(all, "bob")
	payload := bytes.Repeat([]byte{0xde, 0xad, 0xbe, 0xef}, 1000)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, multipartReq(t, "/encrypt", map[string][]string{"to": {bob.Fingerprint}}, map[string][]byte{"file": payload}))
	id := regexp.MustCompile(`download\?id=([A-Za-z0-9_-]+)`).FindStringSubmatch(rec.Body.String())
	if id == nil {
		t.Fatalf("no download link: %s", rec.Body.String())
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/download?id="+id[1], nil))
	enc := rec.Body.Bytes()
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Disposition"), "report.pdf.gpg") {
		t.Fatalf("download %d %v", rec.Code, rec.Header())
	}
	// One-shot.
	again := httptest.NewRecorder()
	h.ServeHTTP(again, httptest.NewRequest("GET", "/download?id="+id[1], nil))
	if again.Code != http.StatusGone {
		t.Fatal("download link worked twice")
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, multipartReq(t, "/decrypt", map[string][]string{"passphrase": {"bob-passphrase"}}, map[string][]byte{"file": enc}))
	id = regexp.MustCompile(`download\?id=([A-Za-z0-9_-]+)`).FindStringSubmatch(rec.Body.String())
	if id == nil {
		t.Fatalf("no decrypt download: %s", rec.Body.String())
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/download?id="+id[1], nil))
	if !bytes.Equal(rec.Body.Bytes(), payload) {
		t.Fatal("decrypted file differs")
	}
}

func TestHTTPGenerate(t *testing.T) {
	a, err := newApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := a.handler()
	form := url.Values{"name": {"Reporter"}, "email": {"r@example.com"}, "passphrase": {"long enough"}, "confirm": {"long enough"}, "algo": {"c25519"}, "years": {"2"}}
	req := httptest.NewRequest("POST", "/generate", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("generate %d %s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/"+rec.Header().Get("Location"), nil))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	if !strings.Contains(rec.Body.String(), "Reporter") {
		t.Fatal("key not listed")
	}
	// Cross-site posts are refused.
	req = httptest.NewRequest("POST", "/generate", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site post = %d", rec.Code)
	}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "pgp")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("pgp must have no network access")
	}
}
