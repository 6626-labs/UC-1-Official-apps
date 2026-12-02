package main

import (
	"bytes"
	"encoding/base32"
	"encoding/base64"
	"image/png"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/qrcode"
	"google.golang.org/protobuf/encoding/protowire"
)

func b32(s string) string {
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString([]byte(s))
}

// RFC 6238 appendix B test vectors.
func TestTOTPVectors(t *testing.T) {
	cases := []struct {
		alg, secret, want string
		at                int64
	}{
		{"SHA1", "12345678901234567890", "94287082", 59},
		{"SHA256", "12345678901234567890123456789012", "46119246", 59},
		{"SHA512", "1234567890123456789012345678901234567890123456789012345678901234", "90693936", 59},
		{"SHA1", "12345678901234567890", "07081804", 1111111109},
		{"SHA1", "12345678901234567890", "65353130", 20000000000},
	}
	for _, c := range cases {
		a := account{Secret: b32(c.secret), Algorithm: c.alg, Digits: 8, Period: 30, Type: "totp", Label: "x"}
		if err := a.validate(); err != nil {
			t.Fatal(err)
		}
		if got, _ := a.totp(time.Unix(c.at, 0)); got != c.want {
			t.Errorf("%s at %d = %s, want %s", c.alg, c.at, got, c.want)
		}
	}
}

// RFC 4226 appendix D.
func TestHOTPVectors(t *testing.T) {
	a := account{Secret: b32("12345678901234567890"), Digits: 6, Type: "hotp", Label: "x"}
	if err := a.validate(); err != nil {
		t.Fatal(err)
	}
	want := []string{"755224", "287082", "359152", "969429", "338314"}
	for i, w := range want {
		if got := a.code(uint64(i)); got != w {
			t.Errorf("counter %d = %s, want %s", i, got, w)
		}
	}
}

func TestParseURI(t *testing.T) {
	a, err := parseURI("otpauth://totp/ACME%20Co:john.doe@email.com?secret=HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60")
	if err != nil {
		t.Fatal(err)
	}
	if a.Issuer != "ACME Co" || a.Label != "john.doe@email.com" || a.Digits != 8 || a.Period != 60 || a.Algorithm != "SHA256" {
		t.Fatalf("%+v", a)
	}
	back, err := parseURI(a.uri())
	if err != nil || back.Secret != a.Secret || back.Issuer != a.Issuer || back.Label != a.Label {
		t.Fatalf("round trip %+v %v", back, err)
	}
	if _, err := parseURI("https://example.com"); err == nil {
		t.Fatal("non-otpauth accepted")
	}
	if _, err := parseURI("otpauth://totp/x?secret=ABC"); err == nil {
		t.Fatal("short secret accepted")
	}
}

func TestMigration(t *testing.T) {
	var p []byte
	p = protowire.AppendTag(p, 1, protowire.BytesType)
	p = protowire.AppendBytes(p, []byte("12345678901234567890"))
	p = protowire.AppendTag(p, 2, protowire.BytesType)
	p = protowire.AppendString(p, "Example:alice")
	p = protowire.AppendTag(p, 4, protowire.VarintType)
	p = protowire.AppendVarint(p, 1)
	p = protowire.AppendTag(p, 5, protowire.VarintType)
	p = protowire.AppendVarint(p, 1)
	p = protowire.AppendTag(p, 6, protowire.VarintType)
	p = protowire.AppendVarint(p, 2)
	var payload []byte
	payload = protowire.AppendTag(payload, 1, protowire.BytesType)
	payload = protowire.AppendBytes(payload, p)
	payload = protowire.AppendTag(payload, 2, protowire.VarintType)
	payload = protowire.AppendVarint(payload, 1)
	link := "otpauth-migration://offline?data=" + url.QueryEscape(base64.StdEncoding.EncodeToString(payload))
	accs, err := parseMigration(link)
	if err != nil || len(accs) != 1 {
		t.Fatalf("%v %v", accs, err)
	}
	a := accs[0]
	if a.Issuer != "Example" || a.Label != "alice" || a.Type != "totp" || a.Digits != 6 || a.Secret != b32("12345678901234567890") {
		t.Fatalf("%+v", a)
	}
}

func TestReadQR(t *testing.T) {
	link := "otpauth://totp/Example:alice?secret=" + b32("12345678901234567890") + "&issuer=Example"
	bm, err := qrcode.NewQRCodeWriter().Encode(link, gozxing.BarcodeFormat_QR_CODE, 300, 300, nil)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, bm); err != nil {
		t.Fatal(err)
	}
	got, err := readQR(&buf)
	if err != nil || got != link {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := readQR(strings.NewReader("not an image")); err == nil {
		t.Fatal("garbage decoded")
	}
}
