package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"hash"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type account struct {
	ID        string `json:"id"`
	Issuer    string `json:"issuer"`
	Label     string `json:"label"`
	Secret    string `json:"secret"` // base32, upper case, no padding
	Algorithm string `json:"algorithm"`
	Digits    int    `json:"digits"`
	Period    int    `json:"period"`
	Type      string `json:"type"` // totp or hotp
	Counter   uint64 `json:"counter"`
	Added     string `json:"added"`
}

func (a account) Title() string {
	if a.Issuer != "" {
		return a.Issuer
	}
	return a.Label
}

// normalizeSecret accepts base32 the way people paste it: spaces, dashes,
// lower case and missing padding are all fine.
func normalizeSecret(s string) (string, error) {
	s = strings.ToUpper(strings.NewReplacer(" ", "", "-", "", "\t", "", "\n", "", "\r", "").Replace(s))
	s = strings.TrimRight(s, "=")
	if s == "" {
		return "", errors.New("the secret is empty")
	}
	raw, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(s)
	if err != nil {
		return "", errors.New("the secret is not valid base32")
	}
	if len(raw) < 10 {
		return "", errors.New("the secret is too short (at least 80 bits)")
	}
	return s, nil
}

func (a *account) validate() error {
	sec, err := normalizeSecret(a.Secret)
	if err != nil {
		return err
	}
	a.Secret = sec
	a.Issuer = clip(a.Issuer, 100)
	a.Label = clip(a.Label, 200)
	if a.Issuer == "" && a.Label == "" {
		return errors.New("give the account a name")
	}
	switch a.Algorithm = strings.ToUpper(a.Algorithm); a.Algorithm {
	case "":
		a.Algorithm = "SHA1"
	case "SHA1", "SHA256", "SHA512":
	default:
		return errors.New("the algorithm must be SHA1, SHA256 or SHA512")
	}
	if a.Digits == 0 {
		a.Digits = 6
	}
	if a.Digits < 6 || a.Digits > 8 {
		return errors.New("codes must be 6 to 8 digits")
	}
	switch a.Type = strings.ToLower(a.Type); a.Type {
	case "", "totp":
		a.Type = "totp"
		if a.Period == 0 {
			a.Period = 30
		}
		if a.Period < 10 || a.Period > 300 {
			return errors.New("the period must be between 10 and 300 seconds")
		}
	case "hotp":
		a.Period = 0
	default:
		return errors.New("the type must be TOTP or HOTP")
	}
	return nil
}

// code computes the HOTP value (RFC 4226) for counter.
func (a account) code(counter uint64) string {
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(a.Secret)
	if err != nil {
		return strings.Repeat("-", a.Digits)
	}
	var h func() hash.Hash
	switch a.Algorithm {
	case "SHA256":
		h = sha256.New
	case "SHA512":
		h = sha512.New
	default:
		h = sha1.New
	}
	mac := hmac.New(h, key)
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], counter)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	bin := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	mod := uint32(1)
	for i := 0; i < a.Digits; i++ {
		mod *= 10
	}
	return fmt.Sprintf("%0*d", a.Digits, bin%mod)
}

// totp returns the TOTP code (RFC 6238) at now and the seconds left.
func (a account) totp(now time.Time) (string, int) {
	p := int64(a.Period)
	t := now.Unix()
	return a.code(uint64(t / p)), int(p - t%p)
}

// parseURI reads an otpauth:// URI as written by Google's key URI format.
func parseURI(raw string) (account, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "otpauth" {
		return account{}, errors.New("that is not an otpauth:// link")
	}
	a := account{Type: u.Host}
	label := strings.TrimPrefix(u.Path, "/")
	if un, err := url.PathUnescape(label); err == nil {
		label = un
	}
	q := u.Query()
	a.Issuer = q.Get("issuer")
	if i := strings.Index(label, ":"); i >= 0 {
		if a.Issuer == "" {
			a.Issuer = strings.TrimSpace(label[:i])
		}
		label = strings.TrimSpace(label[i+1:])
	}
	a.Label = label
	a.Secret = q.Get("secret")
	a.Algorithm = q.Get("algorithm")
	if d := q.Get("digits"); d != "" {
		if a.Digits, err = strconv.Atoi(d); err != nil {
			return account{}, errors.New("digits is not a number")
		}
	}
	if p := q.Get("period"); p != "" {
		if a.Period, err = strconv.Atoi(p); err != nil {
			return account{}, errors.New("period is not a number")
		}
	}
	if c := q.Get("counter"); c != "" {
		if a.Counter, err = strconv.ParseUint(c, 10, 64); err != nil {
			return account{}, errors.New("counter is not a number")
		}
	}
	return a, a.validate()
}

// uri writes the account back as an otpauth:// link, for export.
func (a account) uri() string {
	label := a.Label
	if a.Issuer != "" {
		label = a.Issuer + ":" + a.Label
	}
	q := url.Values{}
	q.Set("secret", a.Secret)
	if a.Issuer != "" {
		q.Set("issuer", a.Issuer)
	}
	q.Set("algorithm", a.Algorithm)
	q.Set("digits", strconv.Itoa(a.Digits))
	if a.Type == "hotp" {
		q.Set("counter", strconv.FormatUint(a.Counter, 10))
	} else {
		q.Set("period", strconv.Itoa(a.Period))
	}
	return (&url.URL{Scheme: "otpauth", Host: a.Type, Path: "/" + label, RawQuery: q.Encode()}).String()
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}
