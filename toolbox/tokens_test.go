package main

import (
	"strings"
	"testing"
)

func must(t *testing.T, id string, in values) string {
	t.Helper()
	out, err := deviceTools[id](in)
	if err != nil {
		t.Fatalf("%s %v: %v", id, in, err)
	}
	return out
}

func TestTokens(t *testing.T) {
	ca := must(t, "test-ca", values{"in": "a.test"})
	parts := strings.Split(ca, "# ")
	cert := func(s string) string { return s[strings.Index(s, "-----BEGIN CERT"):] }
	root, server := cert(parts[1]), cert(parts[2])
	each(t, []kase{
		{"chain", values{"in": server, "roots": root, "name": "a.test"}, "Chains to one of your roots"},
		{"chain", values{"in": server, "roots": root, "name": "b.test"}, "DOES NOT MATCH"},
		{"chain", values{"in": server}, "ends before a root"},
		{"asn1", values{"in": root}, "SEQUENCE"},
		{"pem-convert", values{"mode": "PEM to DER (Base64)", "in": root}, "MII"},
		{"cert", values{"in": must(t, "pem-convert", values{"mode": "PEM to DER (Base64)", "in": root})}, "THROWAWAY"},
	})
	made := must(t, "cert-make", values{"in": "b.test 10.0.0.1", "kind": "self-signed certificate"})
	key := made[strings.Index(made, "-----BEGIN PRIVATE"):]
	token := must(t, "jwt-sign", values{"in": `{"sub":"1"}`, "alg": "ES256", "key": key})
	each(t, []kase{{"jwt-verify", values{"in": token, "key": made}, "is valid"}})
	jwk := must(t, "jwk", values{"in": made})
	back := must(t, "jwk", values{"in": strings.Split(jwk, "\n")[0]})
	each(t, []kase{
		{"jwt-verify", values{"in": token, "key": back}, "is valid"},
		{"ssh-key", values{"in": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl me@x"}, "SHA256:"},
		{"ids", values{"in": "01890a5d-ac96-774b-bcce-b302099a8057"}, "version 7\nCreated: 2023-"},
		{"ids", values{"in": "", "kind": "ULID", "n": "2"}, "0"},
		{"password", values{"length": "12", "set": "digits"}, "bits"},
	})
	shares := strings.Split(must(t, "shamir", values{"mode": "split", "in": "correct horse", "shares": "5", "needed": "3"}), "\n\n")[1:]
	if got := must(t, "shamir", values{"mode": "recombine", "in": shares[4] + "\n" + shares[1] + "\n" + shares[2]}); got != "correct horse" {
		t.Fatal(got)
	}
	each(t, []kase{{"shamir", values{"mode": "recombine", "in": shares[0] + "\n" + shares[1]}, "not enough"}})
	in := values{"in": "a\nb\nc\nd", "seed": "x", "take": "2"}
	if must(t, "draw", in) != must(t, "draw", in) {
		t.Fatal("draw is not repeatable")
	}
}
