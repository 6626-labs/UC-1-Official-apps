// Tools that run on the device: browsers offer no WebCrypto over plain HTTP.
// Nothing received here is stored or logged.
package main

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/md5"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"hash"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type values map[string]string

var deviceTools = map[string]func(values) (string, error){
	"hash":          hashText,
	"hmac":          hmacText,
	"cert":          certDecode,
	"jwt-verify":    jwtVerify,
	"csr":           csrDecode,
	"key-match":     keyMatch,
	"regex":         regexTest,
	"regex-replace": regexReplace,
	"barcode":       barcodeMake,
	"barcode-read":  barcodeRead,
}

// registry adds the tools that need the app's state to the stateless ones.
func registry(state string) http.HandlerFunc {
	s := sealer{dir: state}
	tools := map[string]func(values) (string, error){
		"seal": s.seal, "receipt-verify": s.verify, "custody": s.custody,
		"time": func(values) (string, error) { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), nil },
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := tools[r.PathValue("id")]; ok {
			runWith(tools, w, r)
			return
		}
		runWith(deviceTools, w, r)
	}
}

// One job at a time: two large pictures at once would pass the memory limit.
var busy sync.Mutex

func runWith(tools map[string]func(values) (string, error), w http.ResponseWriter, r *http.Request) {
	web.Headers(w, web.NoScript)
	fn, ok := tools[r.PathValue("id")]
	if !ok {
		http.NotFound(w, r)
		return
	}
	var in values
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 6<<20)).Decode(&in); err != nil {
		http.Error(w, "input is too large or malformed", http.StatusBadRequest)
		return
	}
	busy.Lock()
	out, err := func() (string, error) {
		defer busy.Unlock()
		return fn(in)
	}()
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte(out))
}

var hashes = []struct {
	name string
	new  func() hash.Hash
}{
	{"SHA-256", sha256.New},
	{"SHA-512", sha512.New},
	{"SHA-384", sha512.New384},
	{"SHA-1 (broken)", sha1.New},
	{"MD5 (broken)", md5.New},
}

func hashText(v values) (string, error) {
	var b strings.Builder
	for _, h := range hashes {
		sum := h.new()
		sum.Write([]byte(v["in"]))
		fmt.Fprintf(&b, "%s: %x\n", h.name, sum.Sum(nil))
	}
	return b.String(), nil
}

func hmacText(v values) (string, error) {
	if v["key"] == "" {
		return "", errors.New("enter a key")
	}
	var b strings.Builder
	for _, h := range hashes[:3] {
		mac := hmac.New(h.new, []byte(v["key"]))
		mac.Write([]byte(v["in"]))
		fmt.Fprintf(&b, "HMAC-%s: %x\n", h.name, mac.Sum(nil))
	}
	return b.String(), nil
}

const maxCerts = 20

func certDecode(v values) (string, error) {
	var b strings.Builder
	n := 0
	for _, block := range blocks(v["in"]) {
		if n >= maxCerts || block.Type != "CERTIFICATE" {
			continue
		}
		c, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return "", fmt.Errorf("certificate %d: %w", n+1, err)
		}
		n++
		state := "within its dates"
		if now := time.Now(); now.Before(c.NotBefore) {
			state = "NOT YET VALID"
		} else if now.After(c.NotAfter) {
			state = "EXPIRED"
		}
		names := append([]string{}, c.DNSNames...)
		for _, ip := range c.IPAddresses {
			names = append(names, ip.String())
		}
		names = append(names, c.EmailAddresses...)
		fmt.Fprintf(&b, "Certificate %d\nSubject: %s\nIssuer: %s\nValid: %s to %s (%s, device clock)\nNames: %s\nKey: %s\nSignature: %s\nCA: %t\nSerial: %x\nSHA-256: %x\n\n",
			n, c.Subject, c.Issuer, c.NotBefore.UTC().Format(time.RFC3339), c.NotAfter.UTC().Format(time.RFC3339), state,
			strings.Join(names, ", "), c.PublicKeyAlgorithm, c.SignatureAlgorithm, c.IsCA, c.SerialNumber, sha256.Sum256(c.Raw))
	}
	if n == 0 {
		return "", errors.New("no certificate found (PEM, or DER as Base64)")
	}
	b.WriteString("The chain and revocation were not checked.\n")
	return b.String(), nil
}

func publicKey(text string) (any, error) {
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return nil, errors.New("enter a PEM public key or certificate")
	}
	if block.Type == "CERTIFICATE" {
		c, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return nil, err
		}
		return c.PublicKey, nil
	}
	return x509.ParsePKIXPublicKey(block.Bytes)
}

// jwtVerify checks the signature only. The kind of key decides which
// algorithms are accepted, so a token cannot turn a public key into an HMAC
// secret, and "none" is never accepted.
func jwtVerify(v values) (string, error) {
	parts := strings.Split(strings.TrimSpace(v["in"]), ".")
	if len(parts) != 3 {
		return "", errors.New("a signed JWT has three parts separated by dots")
	}
	rawHead, err1 := base64.RawURLEncoding.DecodeString(parts[0])
	sig, err2 := base64.RawURLEncoding.DecodeString(parts[2])
	var head struct {
		Alg string `json:"alg"`
	}
	if err1 != nil || err2 != nil || json.Unmarshal(rawHead, &head) != nil {
		return "", errors.New("the token is not valid Base64url JSON")
	}
	signed := []byte(parts[0] + "." + parts[1])
	sizes := map[string]crypto.Hash{"256": crypto.SHA256, "384": crypto.SHA384, "512": crypto.SHA512}
	family, h := head.Alg, crypto.Hash(0)
	if len(head.Alg) == 5 {
		family, h = head.Alg[:2], sizes[head.Alg[2:]]
	}
	if head.Alg != "EdDSA" && h == 0 {
		return "", fmt.Errorf("algorithm %q is not accepted", head.Alg)
	}
	var digest []byte
	if h != 0 {
		d := h.New()
		d.Write(signed)
		digest = d.Sum(nil)
	}

	ok := false
	if family == "HS" {
		if v["key"] == "" || strings.Contains(v["key"], "-----BEGIN") {
			return "", errors.New("HS tokens need the shared secret, not a PEM key")
		}
		mac := hmac.New(h.New, []byte(v["key"]))
		mac.Write(signed)
		ok = hmac.Equal(mac.Sum(nil), sig)
	} else {
		key, err := publicKey(v["key"])
		if err != nil {
			return "", err
		}
		switch k := key.(type) {
		case *rsa.PublicKey:
			switch family {
			case "RS":
				ok = rsa.VerifyPKCS1v15(k, h, digest, sig) == nil
			case "PS":
				ok = rsa.VerifyPSS(k, h, digest, sig, &rsa.PSSOptions{SaltLength: rsa.PSSSaltLengthEqualsHash}) == nil
			}
		case *ecdsa.PublicKey:
			curve := map[string]int{"ES256": 256, "ES384": 384, "ES512": 521}[head.Alg]
			size := (curve + 7) / 8
			if curve == k.Curve.Params().BitSize && len(sig) == 2*size {
				ok = ecdsa.Verify(k, digest, new(big.Int).SetBytes(sig[:size]), new(big.Int).SetBytes(sig[size:]))
			}
		case ed25519.PublicKey:
			ok = head.Alg == "EdDSA" && ed25519.Verify(k, signed, sig)
		}
	}
	if !ok {
		return "Signature is NOT VALID for this key (" + head.Alg + ").", nil
	}
	return "Signature is valid (" + head.Alg + "). Expiry and claims were not checked.", nil
}
