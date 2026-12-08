// Passwords, passphrases, identifiers and secret sharing, drawing on the
// UC-1's random source.
package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
)

func init() {
	for id, fn := range map[string]func(values) (string, error){
		"password": passwordMake, "passphrase": passphrase, "token": tokenMake, "ids": idMake, "shamir": shamir, "draw": draw,
	} {
		deviceTools[id] = fn
	}
}

// below returns an unbiased random number in [0, n).
func below(n int, next func() uint32) int {
	limit := uint64(1<<32) - uint64(1<<32)%uint64(n)
	for {
		if x := uint64(next()); x < limit {
			return int(x % uint64(n))
		}
	}
}

func secure() uint32 { return binary.BigEndian.Uint32(randomBytes(4)) }

func whole(s string, lo, hi int) (int, error) {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil || n < lo || n > hi {
		return 0, fmt.Errorf("use a whole number from %d to %d", lo, hi)
	}
	return n, nil
}

var alphabets = map[string]string{
	"letters, digits and symbols": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}",
	"letters and digits":          "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
	"no look-alikes":              "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789",
	"digits":                      "0123456789",
	"hex":                         "0123456789abcdef",
	"Base32":                      "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
	"URL-safe":                    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
}

func pick(set string, n int) string {
	out := make([]byte, n)
	for i := range out {
		out[i] = set[below(len(set), secure)]
	}
	return string(out)
}

func passwordMake(v values) (string, error) {
	set, ok := alphabets[v["set"]]
	if !ok {
		return "", errors.New("unknown character set")
	}
	n, err := whole(v["length"], 1, 1024)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s\n\nAbout %d bits of randomness.", pick(set, n), int(float64(n)*math.Log2(float64(len(set))))), nil
}

func tokenMake(v values) (string, error) {
	set, ok := alphabets[v["set"]]
	if !ok {
		return "", errors.New("unknown character set")
	}
	n, err := whole(v["length"], 8, 256)
	if err != nil {
		return "", err
	}
	count, err := whole(v["n"], 1, 100)
	if err != nil {
		return "", err
	}
	out := make([]string, count)
	for i := range out {
		out[i] = v["prefix"] + pick(set, n)
	}
	return strings.Join(out, "\n"), nil
}

// 16 by 16 syllable pairs make 256 pronounceable made-up words per pattern;
// two pairs give 65536 words, 16 bits each, with no word list to license.
var onsets = strings.Fields("ba da fo gu ha ji ko lu ma ne pi ro sa tu va zo")
var codas = strings.Fields("b d f g k l m n p r s t v x z sh")

func passphrase(v values) (string, error) {
	n, err := whole(v["words"], 3, 20)
	if err != nil {
		return "", err
	}
	words := make([]string, n)
	for i := range words {
		words[i] = onsets[below(16, secure)] + codas[below(16, secure)] + onsets[below(16, secure)] + codas[below(16, secure)]
	}
	return fmt.Sprintf("%s\n\n%d bits of randomness.", strings.Join(words, "-"), 16*n), nil
}

const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

func idMake(v values) (string, error) {
	if in := strings.TrimSpace(v["in"]); in != "" {
		return idDecode(in)
	}
	count, err := whole(v["n"], 1, 500)
	if err != nil {
		return "", err
	}
	now := uint64(time.Now().UnixMilli())
	out := make([]string, count)
	for i := range out {
		b := randomBytes(16)
		stamp := func() {
			for k := range 6 {
				b[k] = byte(now >> (40 - 8*k))
			}
		}
		format := func() string {
			h := hex.EncodeToString(b)
			return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
		}
		switch v["kind"] {
		case "UUID v7":
			stamp()
			b[6], b[8] = b[6]&0x0f|0x70, b[8]&0x3f|0x80
			out[i] = format()
		case "ULID":
			t := ""
			for k := 9; k >= 0; k-- {
				t += string(crockford[(now>>(5*k))&31])
			}
			out[i] = t + pick(crockford, 16)
		case "NanoID":
			out[i] = pick(alphabets["URL-safe"], 21)
		default:
			b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
			out[i] = format()
		}
	}
	return strings.Join(out, "\n"), nil
}

func idDecode(in string) (string, error) {
	if h := strings.ReplaceAll(strings.ToLower(in), "-", ""); len(h) == 32 {
		b, err := hex.DecodeString(h)
		if err != nil {
			return "", errors.New("not a UUID")
		}
		version := b[6] >> 4
		out := fmt.Sprintf("UUID version %d", version)
		if version == 7 {
			ms := binary.BigEndian.Uint64(append([]byte{0, 0}, b[:6]...))
			out += "\nCreated: " + time.UnixMilli(int64(ms)).UTC().Format(time.RFC3339Nano)
		}
		return out, nil
	}
	if len(in) == 26 {
		ms := uint64(0)
		for _, c := range strings.ToUpper(in[:10]) {
			i := strings.IndexRune(crockford, c)
			if i < 0 {
				return "", errors.New("not a ULID")
			}
			ms = ms<<5 | uint64(i)
		}
		return "ULID\nCreated: " + time.UnixMilli(int64(ms)).UTC().Format(time.RFC3339Nano), nil
	}
	return "", errors.New("not a UUID or ULID")
}

// Shamir secret sharing over GF(256) with the AES polynomial.
func gfMul(a, b byte) byte {
	var p byte
	for range 8 {
		p ^= a & -(b & 1)
		a = a<<1 ^ (0x1b & -(a >> 7))
		b >>= 1
	}
	return p
}

func gfInv(a byte) byte {
	out := byte(1)
	for range 254 {
		out = gfMul(out, a)
	}
	return out
}

func split(secret []byte, n, k int) []string {
	check := sha256.Sum256(secret)
	data := append(append([]byte{}, secret...), check[:4]...)
	shares := make([][]byte, n)
	for i := range shares {
		shares[i] = []byte{byte(k), byte(i + 1)}
	}
	for _, s := range data {
		coef := randomBytes(k - 1)
		for i := range shares {
			x, y, power := byte(i+1), s, byte(1)
			for _, c := range coef {
				power = gfMul(power, x)
				y ^= gfMul(c, power)
			}
			shares[i] = append(shares[i], y)
		}
	}
	out := make([]string, n)
	for i, s := range shares {
		out[i] = "uc1share-" + base64.RawURLEncoding.EncodeToString(s)
	}
	return out
}

func combine(lines []string) ([]byte, error) {
	var shares [][]byte
	seen := map[byte]bool{}
	for _, l := range lines {
		rest, ok := strings.CutPrefix(strings.TrimSpace(l), "uc1share-")
		if !ok {
			continue
		}
		b, err := base64.RawURLEncoding.DecodeString(rest)
		if err != nil || len(b) < 7 || b[1] == 0 || (len(shares) > 0 && (len(b) != len(shares[0]) || b[0] != shares[0][0])) {
			return nil, errors.New("a share is damaged or belongs to another set")
		}
		if !seen[b[1]] {
			seen[b[1]] = true
			shares = append(shares, b)
		}
	}
	if len(shares) == 0 || len(shares) < int(shares[0][0]) {
		return nil, errors.New("not enough different shares")
	}
	shares = shares[:shares[0][0]]
	out := make([]byte, len(shares[0])-2)
	for pos := range out {
		for i, si := range shares {
			num, den := byte(1), byte(1)
			for j, sj := range shares {
				if i != j {
					num = gfMul(num, sj[1])
					den = gfMul(den, sj[1]^si[1])
				}
			}
			out[pos] ^= gfMul(si[pos+2], gfMul(num, gfInv(den)))
		}
	}
	secret, tag := out[:len(out)-4], out[len(out)-4:]
	check := sha256.Sum256(secret)
	if !hmac.Equal(check[:4], tag) {
		return nil, errors.New("the shares do not rebuild a valid secret")
	}
	return secret, nil
}

func shamir(v values) (string, error) {
	if v["mode"] == "recombine" {
		secret, err := combine(strings.Split(v["in"], "\n"))
		if err != nil {
			return "", err
		}
		return string(secret), nil
	}
	if v["in"] == "" || len(v["in"]) > 4096 {
		return "", errors.New("enter a secret of up to 4096 characters")
	}
	n, err := whole(v["shares"], 2, 20)
	if err != nil {
		return "", err
	}
	k, err := whole(v["needed"], 2, n)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("Any %d of these %d shares rebuild the secret. Give each to a different person.\n\n%s", k, n, strings.Join(split([]byte(v["in"]), n, k), "\n\n")), nil
}

// draw is repeatable: the same seed and list always give the same order.
func draw(v values) (string, error) {
	var list []string
	for _, l := range strings.Split(v["in"], "\n") {
		if l = strings.TrimSpace(l); l != "" {
			list = append(list, l)
		}
	}
	if len(list) < 2 || len(list) > 10000 {
		return "", errors.New("give 2 to 10000 entries, one per line")
	}
	seed := strings.TrimSpace(v["seed"])
	if seed == "" {
		seed = hex.EncodeToString(randomBytes(16))
	}
	n, err := whole(v["take"], 1, len(list))
	if err != nil {
		return "", err
	}
	listHash := sha256.Sum256([]byte(strings.Join(list, "\n")))
	var counter uint64
	next := func() uint32 {
		mac := hmac.New(sha256.New, []byte(seed))
		_ = binary.Write(mac, binary.BigEndian, counter)
		counter++
		return binary.BigEndian.Uint32(mac.Sum(nil))
	}
	for i := len(list) - 1; i > 0; i-- {
		j := below(i+1, next)
		list[i], list[j] = list[j], list[i]
	}
	return fmt.Sprintf("Seed: %s\nSHA-256 of the entry list: %x\nMethod: Fisher-Yates driven by HMAC-SHA-256(seed, counter)\n\n%s", seed, listHash, strings.Join(list[:n], "\n")), nil
}
