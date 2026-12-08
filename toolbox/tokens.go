// Tokens, keys and certificates. Keys are used in memory only.
package main

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"strings"
	"time"

	"golang.org/x/crypto/pkcs12"
	"golang.org/x/crypto/ssh"
)

func init() {
	for id, fn := range map[string]func(values) (string, error){
		"jwt-sign": jwtSign, "chain": chainCheck, "cert-make": certMake, "test-ca": testCA, "pem-convert": pemConvert,
		"asn1": asn1Tree, "crl": crlCheck, "jwk": jwkConvert, "ssh-key": sshKey,
	} {
		deviceTools[id] = fn
	}
}

var b64u = base64.RawURLEncoding.EncodeToString

// blocks accepts PEM, or Base64 of DER (how a binary file arrives).
func blocks(text string) []*pem.Block {
	var out []*pem.Block
	rest := []byte(text)
	for len(out) < maxCerts*2 {
		var b *pem.Block
		if b, rest = pem.Decode(rest); b == nil {
			break
		}
		out = append(out, b)
	}
	if len(out) == 0 {
		_, data, found := strings.Cut(text, ";base64,")
		if !found {
			data = text
		}
		if der, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(data), "")); err == nil && len(der) > 2 {
			if inner, _ := pem.Decode(der); inner != nil {
				return blocks(string(der))
			}
			out = append(out, &pem.Block{Type: "CERTIFICATE", Bytes: der})
		}
	}
	return out
}

func certificates(text string) ([]*x509.Certificate, error) {
	var out []*x509.Certificate
	for _, b := range blocks(text) {
		if b.Type != "CERTIFICATE" {
			continue
		}
		c, err := x509.ParseCertificate(b.Bytes)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, nil
}

func privateKey(text string) (crypto.Signer, error) {
	b, _ := pem.Decode([]byte(text))
	if b == nil {
		return nil, errors.New("paste an unencrypted PEM private key")
	}
	if k, err := x509.ParsePKCS8PrivateKey(b.Bytes); err == nil {
		if s, ok := k.(crypto.Signer); ok {
			return s, nil
		}
	}
	if k, err := x509.ParsePKCS1PrivateKey(b.Bytes); err == nil {
		return k, nil
	}
	if k, err := x509.ParseECPrivateKey(b.Bytes); err == nil {
		return k, nil
	}
	return nil, errors.New("the key could not be read; encrypted keys are not supported")
}

func toPEM(kind string, der []byte) string {
	return string(pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}))
}

func keyPEM(k crypto.Signer) (string, error) {
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		return "", err
	}
	return toPEM("PRIVATE KEY", der), nil
}

func jwtSign(v values) (string, error) {
	var claims map[string]any
	if err := json.Unmarshal([]byte(v["in"]), &claims); err != nil {
		return "", errors.New("the claims must be a JSON object")
	}
	alg := v["alg"]
	if alg != "HS256" && alg != "RS256" && alg != "ES256" && alg != "EdDSA" {
		return "", errors.New("unsupported algorithm")
	}
	head, _ := json.Marshal(map[string]string{"alg": alg, "typ": "JWT"})
	body, _ := json.Marshal(claims)
	signed := b64u(head) + "." + b64u(body)
	digest := sha256.Sum256([]byte(signed))
	var sig []byte
	if alg == "HS256" {
		if v["key"] == "" {
			return "", errors.New("enter a test secret")
		}
		mac := hmac.New(sha256.New, []byte(v["key"]))
		mac.Write([]byte(signed))
		sig = mac.Sum(nil)
	} else {
		key, err := privateKey(v["key"])
		if err != nil {
			return "", err
		}
		switch k := key.(type) {
		case *rsa.PrivateKey:
			if alg != "RS256" {
				return "", errors.New("an RSA key signs RS256")
			}
			sig, err = rsa.SignPKCS1v15(rand.Reader, k, crypto.SHA256, digest[:])
		case *ecdsa.PrivateKey:
			if alg != "ES256" || k.Curve != elliptic.P256() {
				return "", errors.New("ES256 needs a P-256 key")
			}
			r, s, e := ecdsa.Sign(rand.Reader, k, digest[:])
			if e != nil {
				return "", e
			}
			sig = append(r.FillBytes(make([]byte, 32)), s.FillBytes(make([]byte, 32))...)
		case ed25519.PrivateKey:
			if alg != "EdDSA" {
				return "", errors.New("an Ed25519 key signs EdDSA")
			}
			sig = ed25519.Sign(k, []byte(signed))
		default:
			return "", errors.New("unsupported key type")
		}
		if err != nil {
			return "", err
		}
	}
	return signed + "." + b64u(sig), nil
}

func chainCheck(v values) (string, error) {
	certs, err := certificates(v["in"])
	if err != nil {
		return "", err
	}
	if len(certs) == 0 {
		return "", errors.New("paste the server certificate followed by its intermediates")
	}
	var b strings.Builder
	for i, c := range certs {
		fmt.Fprintf(&b, "%d. %s\n   issued by %s, expires %s\n", i+1, c.Subject, c.Issuer, c.NotAfter.UTC().Format("2006-01-02"))
		if time.Now().After(c.NotAfter) {
			b.WriteString("   EXPIRED\n")
		}
		if i+1 < len(certs) && c.CheckSignatureFrom(certs[i+1]) != nil {
			b.WriteString("   ORDER PROBLEM: not signed by the next certificate\n")
		}
	}
	last := certs[len(certs)-1]
	roots, err := certificates(v["roots"])
	if err != nil {
		return "", err
	}
	if len(roots) == 0 {
		if last.CheckSignatureFrom(last) != nil {
			fmt.Fprintf(&b, "\nThe chain ends before a root. Needed next: %s\n", last.Issuer)
		}
		b.WriteString("\nNo trusted root was given, so trust was not checked.\n")
	} else {
		opts := x509.VerifyOptions{Roots: x509.NewCertPool(), Intermediates: x509.NewCertPool(), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageAny}}
		for _, r := range roots {
			opts.Roots.AddCert(r)
		}
		for _, c := range certs[1:] {
			opts.Intermediates.AddCert(c)
		}
		if _, err := certs[0].Verify(opts); err != nil {
			fmt.Fprintf(&b, "\nDOES NOT CHAIN to your roots: %v\n", err)
		} else {
			b.WriteString("\nChains to one of your roots.\n")
		}
	}
	if name := strings.TrimSpace(v["name"]); name != "" {
		if err := certs[0].VerifyHostname(name); err != nil {
			fmt.Fprintf(&b, "Name %s: DOES NOT MATCH\n", name)
		} else {
			fmt.Fprintf(&b, "Name %s: matches\n", name)
		}
	}
	b.WriteString("Revocation was not checked.\n")
	return b.String(), nil
}

func template(names string, days int) (*x509.Certificate, error) {
	list := strings.Fields(strings.ReplaceAll(names, ",", " "))
	if len(list) == 0 {
		return nil, errors.New("enter at least one name")
	}
	if len(list) > 50 {
		return nil, errors.New("up to 50 names")
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return nil, err
	}
	c := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: list[0]},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(0, 0, days),
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	for _, n := range list {
		if ip := net.ParseIP(n); ip != nil {
			c.IPAddresses = append(c.IPAddresses, ip)
		} else {
			c.DNSNames = append(c.DNSNames, n)
		}
	}
	return c, nil
}

func newECKey() (*ecdsa.PrivateKey, error) { return ecdsa.GenerateKey(elliptic.P256(), rand.Reader) }

func certMake(v values) (string, error) {
	tmpl, err := template(v["in"], 365)
	if err != nil {
		return "", err
	}
	key, err := newECKey()
	if err != nil {
		return "", err
	}
	pk, err := keyPEM(key)
	if err != nil {
		return "", err
	}
	if v["kind"] == "certificate request (CSR)" {
		der, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{Subject: tmpl.Subject, DNSNames: tmpl.DNSNames, IPAddresses: tmpl.IPAddresses}, key)
		if err != nil {
			return "", err
		}
		return toPEM("CERTIFICATE REQUEST", der) + pk, nil
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return "", err
	}
	return toPEM("CERTIFICATE", der) + pk, nil
}

// testCA makes a CA that lives 30 days, with one server and one client
// certificate. The CA key is shown once and kept nowhere.
func testCA(v values) (string, error) {
	caKey, err := newECKey()
	if err != nil {
		return "", err
	}
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "UC-1 THROWAWAY TEST CA"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(0, 0, 30), IsCA: true, BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		return "", err
	}
	parsed, err := x509.ParseCertificate(caDER)
	if err != nil {
		return "", err
	}
	out := "# CA certificate\n" + toPEM("CERTIFICATE", caDER)
	for _, kind := range []string{"server", "client"} {
		names := v["in"]
		if kind == "client" {
			names = "test-client"
		}
		tmpl, err := template(names, 30)
		if err != nil {
			return "", err
		}
		if kind == "client" {
			tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
		}
		key, err := newECKey()
		if err != nil {
			return "", err
		}
		der, err := x509.CreateCertificate(rand.Reader, tmpl, parsed, &key.PublicKey, caKey)
		if err != nil {
			return "", err
		}
		pk, err := keyPEM(key)
		if err != nil {
			return "", err
		}
		out += "# " + kind + " certificate and key\n" + toPEM("CERTIFICATE", der) + pk
	}
	return out, nil
}

func pemConvert(v values) (string, error) {
	switch v["mode"] {
	case "PKCS#12 to PEM":
		_, data, ok := strings.Cut(v["file"], ";base64,")
		raw, err := base64.StdEncoding.DecodeString(data)
		if !ok || err != nil {
			return "", errors.New("choose a .p12 or .pfx file")
		}
		parts, err := pkcs12.ToPEM(raw, v["password"])
		if err != nil {
			return "", fmt.Errorf("cannot open it (only older 3DES or RC2 files are supported): %w", err)
		}
		var b strings.Builder
		for _, p := range parts {
			p.Headers = nil
			b.Write(pem.EncodeToMemory(p))
		}
		return b.String(), nil
	case "PEM to DER (Base64)":
		found := blocks(v["in"])
		if len(found) == 0 {
			return "", errors.New("no PEM block found")
		}
		var out []string
		for _, b := range found {
			out = append(out, base64.StdEncoding.EncodeToString(b.Bytes))
		}
		return strings.Join(out, "\n\n"), nil
	case "PKCS#7 to PEM":
		found := blocks(v["in"])
		if len(found) == 0 {
			return "", errors.New("paste a PKCS#7 file as PEM or Base64")
		}
		// ContentInfo { oid, [0] SignedData { version, digests, content, [0] certificates ... } }
		var outer struct {
			Type    asn1.ObjectIdentifier
			Content asn1.RawValue `asn1:"explicit,tag:0"`
		}
		var signed struct {
			Version int
			Digests asn1.RawValue
			Content asn1.RawValue
			Certs   asn1.RawValue `asn1:"optional,tag:0"`
		}
		if _, err := asn1.Unmarshal(found[0].Bytes, &outer); err != nil {
			return "", errors.New("not a PKCS#7 structure")
		}
		if _, err := asn1.Unmarshal(outer.Content.Bytes, &signed); err != nil {
			return "", errors.New("not PKCS#7 signed data")
		}
		certs, err := x509.ParseCertificates(signed.Certs.Bytes)
		if err != nil || len(certs) == 0 {
			return "", errors.New("no certificates inside")
		}
		var b strings.Builder
		for _, c := range certs {
			b.WriteString("# " + c.Subject.String() + "\n" + toPEM("CERTIFICATE", c.Raw))
		}
		return b.String(), nil
	default:
		found := blocks(v["in"])
		if len(found) == 0 {
			return "", errors.New("paste DER as Base64")
		}
		return toPEM("CERTIFICATE", found[0].Bytes), nil
	}
}

func asn1Tree(v values) (string, error) {
	found := blocks(v["in"])
	if len(found) == 0 {
		return "", errors.New("paste PEM, or DER as Base64")
	}
	var b strings.Builder
	names := map[int]string{1: "BOOLEAN", 2: "INTEGER", 3: "BIT STRING", 4: "OCTET STRING", 5: "NULL", 6: "OBJECT", 12: "UTF8String", 16: "SEQUENCE", 17: "SET", 19: "PrintableString", 22: "IA5String", 23: "UTCTime", 24: "GeneralizedTime"}
	count := 0
	var walk func(der []byte, depth int) error
	walk = func(der []byte, depth int) error {
		for len(der) > 0 {
			var r asn1.RawValue
			rest, err := asn1.Unmarshal(der, &r)
			if err != nil {
				return errors.New("not valid DER")
			}
			der = rest
			if count++; count > 3000 || depth > 40 {
				return errors.New("too large to show")
			}
			name := names[r.Tag]
			if r.Class != 0 || name == "" {
				name = fmt.Sprintf("[class %d tag %d]", r.Class, r.Tag)
			}
			fmt.Fprintf(&b, "%s%s (%d)", strings.Repeat("  ", depth), name, len(r.Bytes))
			switch {
			case r.IsCompound:
				b.WriteByte('\n')
				if err := walk(r.Bytes, depth+1); err != nil {
					return err
				}
				continue
			case r.Class == 0 && r.Tag == 6:
				var oid asn1.ObjectIdentifier
				if _, err := asn1.Unmarshal(r.FullBytes, &oid); err == nil {
					fmt.Fprintf(&b, " %s", oid)
				}
			case r.Class == 0 && (r.Tag == 12 || r.Tag == 19 || r.Tag == 22 || r.Tag == 23 || r.Tag == 24):
				fmt.Fprintf(&b, " %q", r.Bytes)
			case len(r.Bytes) > 0:
				fmt.Fprintf(&b, " %x", r.Bytes[:min(len(r.Bytes), 24)])
			}
			b.WriteByte('\n')
		}
		return nil
	}
	if err := walk(found[0].Bytes, 0); err != nil {
		return "", err
	}
	return b.String(), nil
}

func crlCheck(v values) (string, error) {
	found := blocks(v["in"])
	if len(found) == 0 {
		return "", errors.New("paste a CRL as PEM or Base64")
	}
	crl, err := x509.ParseRevocationList(found[0].Bytes)
	if err != nil {
		return "", fmt.Errorf("not a revocation list: %w", err)
	}
	out := fmt.Sprintf("Issuer: %s\nThis update: %s\nNext update: %s\nRevoked certificates: %d\n", crl.Issuer,
		crl.ThisUpdate.UTC().Format(time.RFC3339), crl.NextUpdate.UTC().Format(time.RFC3339), len(crl.RevokedCertificateEntries))
	if s := strings.NewReplacer(":", "", " ", "").Replace(v["serial"]); s != "" {
		n, ok := new(big.Int).SetString(s, 16)
		if !ok {
			return "", errors.New("the serial number is hex")
		}
		out += "\nSerial " + s + " is NOT on this list."
		for _, e := range crl.RevokedCertificateEntries {
			if e.SerialNumber.Cmp(n) == 0 {
				out = strings.Replace(out, "is NOT on this list.", "is REVOKED since "+e.RevocationTime.UTC().Format(time.RFC3339), 1)
			}
		}
	}
	return out + "\nThe list's signature and freshness were not checked.", nil
}

func jwkConvert(v values) (string, error) {
	in := strings.TrimSpace(v["in"])
	if strings.HasPrefix(in, "{") {
		var j map[string]any
		if err := json.Unmarshal([]byte(in), &j); err != nil {
			return "", errors.New("not a JSON Web Key")
		}
		field := func(name string) []byte {
			s, _ := j[name].(string)
			b, _ := base64.RawURLEncoding.DecodeString(s)
			return b
		}
		var pub any
		switch j["kty"] {
		case "RSA":
			e := new(big.Int).SetBytes(field("e"))
			if len(field("n")) == 0 || !e.IsInt64() || e.Int64() < 3 {
				return "", errors.New("the RSA key lacks n or e")
			}
			pub = &rsa.PublicKey{N: new(big.Int).SetBytes(field("n")), E: int(e.Int64())}
		case "OKP":
			if j["crv"] != "Ed25519" || len(field("x")) != ed25519.PublicKeySize {
				return "", errors.New("only Ed25519 is supported")
			}
			pub = ed25519.PublicKey(field("x"))
		case "EC":
			curves := map[any]elliptic.Curve{"P-256": elliptic.P256(), "P-384": elliptic.P384(), "P-521": elliptic.P521()}
			curve := curves[j["crv"]]
			if curve == nil {
				return "", errors.New("unsupported curve")
			}
			size := (curve.Params().BitSize + 7) / 8
			x, y := field("x"), field("y")
			if len(x) != size || len(y) != size {
				return "", errors.New("the EC key lacks x or y")
			}
			k, err := ecdsa.ParseUncompressedPublicKey(curve, append(append([]byte{4}, x...), y...))
			if err != nil {
				return "", errors.New("the point is not on the curve")
			}
			pub = k
		default:
			return "", errors.New("unsupported key type")
		}
		der, err := x509.MarshalPKIXPublicKey(pub)
		if err != nil {
			return "", err
		}
		return toPEM("PUBLIC KEY", der), nil
	}
	pub, err := publicKey(in)
	if err != nil {
		return "", err
	}
	// Field order matches RFC 7638, so the same text is hashed for the thumbprint.
	var canonical string
	switch k := pub.(type) {
	case *rsa.PublicKey:
		canonical = fmt.Sprintf(`{"e":"%s","kty":"RSA","n":"%s"}`, b64u(big.NewInt(int64(k.E)).Bytes()), b64u(k.N.Bytes()))
	case ed25519.PublicKey:
		canonical = fmt.Sprintf(`{"crv":"Ed25519","kty":"OKP","x":"%s"}`, b64u(k))
	case *ecdsa.PublicKey:
		raw, err := k.Bytes()
		if err != nil {
			return "", err
		}
		half := (len(raw) - 1) / 2
		canonical = fmt.Sprintf(`{"crv":"%s","kty":"EC","x":"%s","y":"%s"}`, k.Curve.Params().Name, b64u(raw[1:1+half]), b64u(raw[1+half:]))
	default:
		return "", errors.New("unsupported key type")
	}
	thumb := sha256.Sum256([]byte(canonical))
	return canonical + "\n\nThumbprint (RFC 7638, SHA-256): " + b64u(thumb[:]), nil
}

func sshKey(v values) (string, error) {
	var out []string
	for i, line := range strings.Split(v["in"], "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		hosts := ""
		key, comment, options, _, err := ssh.ParseAuthorizedKey([]byte(line))
		if err != nil {
			_, names, k, c, _, e := ssh.ParseKnownHosts([]byte(line))
			if e != nil {
				out = append(out, fmt.Sprintf("line %d: not a public key", i+1))
				continue
			}
			key, comment, hosts = k, c, strings.Join(names, ", ")
		}
		bits := ""
		if cp, ok := key.(ssh.CryptoPublicKey); ok {
			if r, ok := cp.CryptoPublicKey().(*rsa.PublicKey); ok {
				bits = fmt.Sprintf(" %d bits", r.N.BitLen())
			}
		}
		entry := fmt.Sprintf("line %d: %s%s %s\n  %s\n  %s", i+1, key.Type(), bits, comment, ssh.FingerprintSHA256(key), ssh.FingerprintLegacyMD5(key))
		if hosts != "" {
			entry += "\n  hosts: " + hosts
		}
		if len(options) > 0 {
			entry += "\n  options: " + strings.Join(options, ",")
		}
		out = append(out, entry)
		if len(out) >= 200 {
			break
		}
	}
	if len(out) == 0 {
		return "", errors.New("paste public key, authorized_keys or known_hosts lines")
	}
	return strings.Join(out, "\n"), nil
}
