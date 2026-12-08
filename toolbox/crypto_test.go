package main

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func call(t *testing.T, id, body string) (int, string) {
	t.Helper()
	rec := httptest.NewRecorder()
	handler(t.TempDir()).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/"+id, strings.NewReader(body)))
	return rec.Code, rec.Body.String()
}

func TestHashAndHMAC(t *testing.T) {
	_, out := call(t, "hash", `{"in":"abc"}`)
	if !strings.Contains(out, "SHA-256: ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") {
		t.Fatal(out)
	}
	_, out = call(t, "hmac", `{"in":"The quick brown fox jumps over the lazy dog","key":"key"}`)
	if !strings.Contains(out, "HMAC-SHA-256: f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8") {
		t.Fatal(out)
	}
	if code, _ := call(t, "nope", `{}`); code != http.StatusNotFound {
		t.Fatal(code)
	}
	if code, _ := call(t, "hash", `{"in":"`+strings.Repeat("a", 7<<20)+`"}`); code != http.StatusBadRequest {
		t.Fatal(code)
	}
}

const hs256 = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"

func TestJWT(t *testing.T) {
	check := func(token, key, want string) {
		t.Helper()
		out, err := jwtVerify(values{"in": token, "key": key})
		if err != nil {
			out = err.Error()
		}
		if !strings.Contains(out, want) {
			t.Errorf("got %q, want %q", out, want)
		}
	}
	check(hs256, "your-256-bit-secret", "is valid")
	check(hs256, "wrong", "NOT VALID")
	check("eyJhbGciOiJub25lIn0.e30.", "x", "not accepted")

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signed := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`)) + ".e30"
	digest := sha256.Sum256([]byte(signed))
	sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	public := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))
	token := signed + "." + base64.RawURLEncoding.EncodeToString(sig)
	check(token, public, "is valid")
	// A public key must never be usable as an HMAC secret.
	check(hs256, public, "shared secret")

	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "example.test"},
		DNSNames: []string{"example.test"}, NotBefore: time.Now().Add(-48 * time.Hour), NotAfter: time.Now().Add(-24 * time.Hour)}
	der, err = x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	out, err := certDecode(values{"in": cert})
	if err != nil || !strings.Contains(out, "EXPIRED") || !strings.Contains(out, "Names: example.test") {
		t.Fatal(out, err)
	}
	check(token, cert, "is valid")
}
