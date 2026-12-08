// Data, encoding and hash tools that need Go libraries.
package main

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"crypto/sha256"
	"crypto/sha3"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"hash/crc64"
	"io"
	"mime"
	"mime/quotedprintable"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"go.yaml.in/yaml/v3"
	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/crypto/blake2b"
	"golang.org/x/net/idna"
	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/unicode"
)

func init() {
	for id, fn := range map[string]func(values) (string, error){
		"yaml-json": yamlToJSON, "json-yaml": jsonToYAML, "json-schema": jsonSchema,
		"punycode": punycode, "compress": compressTool, "mime": mimeDecode, "charset": charset,
		"hash-more": hashMore, "password-hash": passwordHash,
	} {
		deviceTools[id] = fn
	}
}

const maxOut = 4 << 20

func yamlToJSON(v values) (string, error) {
	// Aliases can expand a small file enormously.
	if strings.Count(v["in"], "*") > 100 || len(v["in"]) > 256<<10 {
		return "", errors.New("up to 256 KB with at most 100 aliases")
	}
	var node yaml.Node
	if err := yaml.Unmarshal([]byte(v["in"]), &node); err != nil {
		return "", err
	}
	var doc any
	if err := node.Decode(&doc); err != nil {
		return "", err
	}
	var warnings []string
	var walk func(*yaml.Node)
	walk = func(n *yaml.Node) {
		word := strings.ToLower(n.Value)
		if n.Kind == yaml.ScalarNode && n.Style == 0 && (word == "yes" || word == "no" || word == "on" || word == "off") {
			warnings = append(warnings, fmt.Sprintf("line %d: %q is text here but true/false in older YAML", n.Line, n.Value))
		}
		for _, c := range n.Content {
			walk(c)
		}
	}
	walk(&node)
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return "", errors.New("this YAML has keys JSON cannot hold")
	}
	if len(warnings) > 0 {
		return string(out) + "\n\nWarnings:\n" + strings.Join(warnings, "\n"), nil
	}
	return string(out), nil
}

func jsonToYAML(v values) (string, error) {
	var doc any
	dec := json.NewDecoder(strings.NewReader(v["in"]))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return "", fmt.Errorf("not valid JSON: %w", err)
	}
	var numbers func(any) any
	numbers = func(x any) any {
		switch t := x.(type) {
		case json.Number:
			if i, err := t.Int64(); err == nil {
				return i
			}
			f, _ := t.Float64()
			return f
		case map[string]any:
			for k := range t {
				t[k] = numbers(t[k])
			}
		case []any:
			for i := range t {
				t[i] = numbers(t[i])
			}
		}
		return x
	}
	out, err := yaml.Marshal(numbers(doc))
	return string(out), err
}

type noLoad struct{}

// A schema may not fetch anything: the app has no network and must not read files.
func (noLoad) Load(url string) (any, error) {
	return nil, fmt.Errorf("external reference %q is not loaded", url)
}

func jsonSchema(v values) (string, error) {
	schema, err := jsonschema.UnmarshalJSON(strings.NewReader(v["schema"]))
	if err != nil {
		return "", fmt.Errorf("the schema is not JSON: %w", err)
	}
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(v["in"]))
	if err != nil {
		return "", fmt.Errorf("the document is not JSON: %w", err)
	}
	c := jsonschema.NewCompiler()
	c.UseLoader(noLoad{})
	if err := c.AddResource("mem:schema", schema); err != nil {
		return "", err
	}
	s, err := c.Compile("mem:schema")
	if err != nil {
		return "", err
	}
	if err := s.Validate(doc); err != nil {
		return "NOT VALID\n" + err.Error(), nil
	}
	return "Valid against the schema.", nil
}

func punycode(v values) (string, error) {
	var out []string
	for _, d := range strings.Fields(v["in"]) {
		ascii, err1 := idna.Punycode.ToASCII(d)
		uni, err2 := idna.Punycode.ToUnicode(d)
		if err1 != nil || err2 != nil {
			return "", fmt.Errorf("%q is not a valid domain name", d)
		}
		out = append(out, fmt.Sprintf("%s\n  ASCII: %s\n  Unicode: %s", d, ascii, uni))
	}
	return strings.Join(out, "\n"), nil
}

func readLimited(r io.Reader) ([]byte, error) {
	out, err := io.ReadAll(io.LimitReader(r, maxOut+1))
	if err != nil {
		return nil, fmt.Errorf("damaged data: %w", err)
	}
	if len(out) > maxOut {
		return nil, errors.New("the result is over 4 MB; stopped")
	}
	return out, nil
}

func compressTool(v values) (string, error) {
	kind := v["kind"]
	if v["dir"] == "decompress" {
		raw, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(v["in"]), ""))
		if err != nil {
			return "", errors.New("paste the compressed bytes as Base64")
		}
		var r io.Reader
		switch kind {
		case "gzip":
			r, err = gzip.NewReader(bytes.NewReader(raw))
		case "zlib":
			r, err = zlib.NewReader(bytes.NewReader(raw))
		default:
			r = flate.NewReader(bytes.NewReader(raw))
		}
		if err != nil {
			return "", fmt.Errorf("not %s data: %w", kind, err)
		}
		out, err := readLimited(r)
		return string(out), err
	}
	var buf bytes.Buffer
	var w io.WriteCloser
	switch kind {
	case "gzip":
		w = gzip.NewWriter(&buf)
	case "zlib":
		w = zlib.NewWriter(&buf)
	default:
		w, _ = flate.NewWriter(&buf, flate.DefaultCompression)
	}
	if _, err := w.Write([]byte(v["in"])); err != nil {
		return "", err
	}
	if err := w.Close(); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

func mimeDecode(v values) (string, error) {
	if v["kind"] == "encoded words (=?utf-8?...)" {
		return new(mime.WordDecoder).DecodeHeader(v["in"])
	}
	out, err := readLimited(quotedprintable.NewReader(strings.NewReader(v["in"])))
	return string(out), err
}

var charsets = map[string]encoding.Encoding{
	"Windows-1252": charmap.Windows1252, "ISO-8859-1": charmap.ISO8859_1, "ISO-8859-15": charmap.ISO8859_15,
	"Mac Roman": charmap.Macintosh, "UTF-16 LE": unicode.UTF16(unicode.LittleEndian, unicode.UseBOM),
}

func charset(v values) (string, error) {
	enc, ok := charsets[v["charset"]]
	if !ok {
		return "", errors.New("unknown character set")
	}
	if v["mode"] == "repair mojibake" {
		// UTF-8 that was read as a single-byte set: turn it back into bytes.
		raw, err := enc.NewEncoder().String(v["in"])
		if err != nil || !isUTF8(raw) {
			return "", errors.New("this text is not UTF-8 misread as " + v["charset"])
		}
		return raw, nil
	}
	raw, err := hex.DecodeString(strings.NewReplacer(" ", "", "\n", "", ":", "").Replace(v["in"]))
	if err != nil {
		return "", errors.New("enter the bytes as hex")
	}
	return enc.NewDecoder().String(string(raw))
}

func hashMore(v values) (string, error) {
	in := []byte(v["in"])
	b2 := blake2b.Sum256(in)
	b5 := blake2b.Sum512(in)
	sum := sha256.Sum256(in)
	sri := sha512.Sum384(in)
	return fmt.Sprintf("SHA3-256: %x\nSHA3-512: %x\nBLAKE2b-256: %x\nBLAKE2b-512: %x\nCRC32: %08x\nCRC64 (ECMA): %016x\n\nSubresource Integrity:\nsha256-%s\nsha384-%s",
		sha3.Sum256(in), sha3.Sum512(in), b2, b5, crc32.ChecksumIEEE(in), crc64.Checksum(in, crc64.MakeTable(crc64.ECMA)),
		base64.StdEncoding.EncodeToString(sum[:]), base64.StdEncoding.EncodeToString(sri[:])), nil
}

// Argon2 stays small so the app keeps within its memory budget.
const argonMemory = 19 << 10

func passwordHash(v values) (string, error) {
	pw := []byte(v["in"])
	if len(pw) == 0 {
		return "", errors.New("enter a password")
	}
	if stored := strings.TrimSpace(v["hash"]); stored != "" {
		if strings.HasPrefix(stored, "$2") {
			cost, err := bcrypt.Cost([]byte(stored))
			if err != nil || cost > 14 {
				return "", errors.New("not a bcrypt hash with a cost of 14 or less")
			}
			return verdict(bcrypt.CompareHashAndPassword([]byte(stored), pw) == nil), nil
		}
		parts := strings.Split(stored, "$")
		var m, t uint32
		var p uint8
		if len(parts) != 6 || parts[1] != "argon2id" {
			return "", errors.New("paste a bcrypt or argon2id hash")
		}
		if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil || m > argonMemory || t == 0 || t > 10 || p == 0 || p > 4 {
			return "", errors.New("this hash needs more memory or time than the UC-1 allows")
		}
		salt, err1 := base64.RawStdEncoding.DecodeString(parts[4])
		want, err2 := base64.RawStdEncoding.DecodeString(parts[5])
		if err1 != nil || err2 != nil || len(want) < 16 || len(want) > 64 {
			return "", errors.New("the hash is damaged")
		}
		return verdict(bytes.Equal(argon2.IDKey(pw, salt, t, m, p, uint32(len(want))), want)), nil
	}
	bc, err := bcrypt.GenerateFromPassword(pw, 12)
	if err != nil {
		return "", err
	}
	salt := randomBytes(16)
	key := argon2.IDKey(pw, salt, 2, argonMemory, 1, 32)
	return fmt.Sprintf("bcrypt:\n%s\n\nargon2id:\n$argon2id$v=19$m=%d,t=2,p=1$%s$%s", bc, argonMemory,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key)), nil
}

func verdict(ok bool) string {
	if ok {
		return "The password MATCHES the hash."
	}
	return "The password does NOT match."
}
