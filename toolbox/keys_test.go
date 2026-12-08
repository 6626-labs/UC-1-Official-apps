package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
)

func TestKeys(t *testing.T) {
	block := func(kind string, der []byte) string {
		return string(pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}))
	}
	newKey := func() (*ecdsa.PrivateKey, string) {
		k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		der, _ := x509.MarshalPKCS8PrivateKey(k)
		return k, block("PRIVATE KEY", der)
	}
	key, keyPEM := newKey()
	_, otherPEM := newKey()
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "a.test"}}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert := block("CERTIFICATE", der)
	for pemKey, want := range map[string]string{keyPEM: "Yes", otherPEM: "NO"} {
		if out, err := keyMatch(values{"in": cert, "key": pemKey}); err != nil || !strings.HasPrefix(out, want) {
			t.Error(want, out, err)
		}
	}
	der, err = x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{DNSNames: []string{"a.test"}}, key)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := csrDecode(values{"in": block("CERTIFICATE REQUEST", der)}); err != nil || !strings.Contains(out, "Names: a.test") || !strings.Contains(out, "(correct)") {
		t.Fatal(out, err)
	}
}
