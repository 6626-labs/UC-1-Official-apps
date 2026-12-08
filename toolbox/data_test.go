package main

import (
	"strings"
	"testing"
)

// each runs a device tool and looks for want in its result or error.
func each(t *testing.T, cases []struct {
	id   string
	in   values
	want string
}) {
	t.Helper()
	for _, c := range cases {
		out, err := deviceTools[c.id](c.in)
		if err != nil {
			out = "error: " + err.Error()
		}
		if !strings.Contains(out, c.want) {
			t.Errorf("%s %v: got %q, want %q", c.id, c.in, out, c.want)
		}
	}
}

type kase = struct {
	id   string
	in   values
	want string
}

func TestDataTools(t *testing.T) {
	each(t, []kase{
		{"yaml-json", values{"in": "a: 1\nb: no"}, "line 2"},
		{"yaml-json", values{"in": "a: 1\na: 2"}, "already defined"},
		{"json-yaml", values{"in": `{"a":10000000}`}, "a: 10000000"},
		{"json-schema", values{"in": `{"a":"x"}`, "schema": `{"properties":{"a":{"type":"number"}}}`}, "NOT VALID"},
		{"json-schema", values{"in": `{}`, "schema": `{"$ref":"file:///etc/passwd"}`}, "error:"},
		{"punycode", values{"in": "bücher.example"}, "xn--bcher-kva.example"},
		{"mime", values{"kind": "encoded words (=?utf-8?...)", "in": "=?utf-8?q?caf=C3=A9?="}, "café"},
		{"mime", values{"kind": "quoted-printable", "in": "caf=C3=A9"}, "café"},
		{"charset", values{"mode": "repair mojibake", "charset": "Windows-1252", "in": "cafÃ©"}, "café"},
		{"charset", values{"mode": "decode hex bytes", "charset": "ISO-8859-1", "in": "e9"}, "é"},
		{"hash-more", values{"in": "abc"}, "SHA3-256: 3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532"},
		{"hash-more", values{"in": "abc"}, "CRC32: 352441c2"},
	})
	packed, err := compressTool(values{"in": strings.Repeat("hello ", 50), "kind": "gzip", "dir": "compress"})
	if err != nil {
		t.Fatal(err)
	}
	each(t, []kase{{"compress", values{"in": packed, "kind": "gzip", "dir": "decompress"}, "hello hello"}})
	bomb, _ := compressTool(values{"in": strings.Repeat("a", maxOut+10), "kind": "gzip", "dir": "compress"})
	each(t, []kase{{"compress", values{"in": bomb, "kind": "gzip", "dir": "decompress"}, "over 4 MB"}})

	made, err := passwordHash(values{"in": "s3cret"})
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(made, "\n")
	for _, h := range []string{lines[1], lines[4]} {
		each(t, []kase{
			{"password-hash", values{"in": "s3cret", "hash": h}, "MATCHES"},
			{"password-hash", values{"in": "wrong", "hash": h}, "NOT"},
		})
	}
}
