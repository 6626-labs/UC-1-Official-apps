// Certificate requests and key matching. Keys are used in memory only.
package main

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"strings"
)

func csrDecode(v values) (string, error) {
	block, _ := pem.Decode([]byte(v["in"]))
	if block == nil || !strings.HasSuffix(block.Type, "CERTIFICATE REQUEST") {
		return "", errors.New("no PEM certificate request found")
	}
	r, err := x509.ParseCertificateRequest(block.Bytes)
	if err != nil {
		return "", err
	}
	signature := "correct"
	if r.CheckSignature() != nil {
		signature = "WRONG"
	}
	return fmt.Sprintf("Subject: %s\nNames: %s\nKey: %s\nSignature: %s (%s)\n", r.Subject,
		strings.Join(r.DNSNames, ", "), r.PublicKeyAlgorithm, r.SignatureAlgorithm, signature), nil
}

func keyMatch(v values) (string, error) {
	if _, err := tls.X509KeyPair([]byte(v["in"]), []byte(v["key"])); err != nil {
		if strings.Contains(err.Error(), "does not match") {
			return "NO: the private key does not match the certificate.", nil
		}
		return "", errors.New("could not read an unencrypted PEM certificate and key")
	}
	return "Yes: the private key matches the first certificate.", nil
}
