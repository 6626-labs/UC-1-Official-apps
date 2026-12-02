package main

import (
	"encoding/base32"
	"encoding/base64"
	"errors"
	"net/url"
	"strings"

	"google.golang.org/protobuf/encoding/protowire"
)

// parseMigration reads Google Authenticator's "Transfer accounts" QR
// payload (otpauth-migration://offline?data=...), a protobuf
// MigrationPayload holding one OtpParameters message per account.
func parseMigration(raw string) ([]account, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "otpauth-migration" {
		return nil, errors.New("that is not an otpauth-migration:// link")
	}
	data := u.Query().Get("data")
	buf, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		buf, err = base64.RawStdEncoding.DecodeString(data)
	}
	if err != nil {
		return nil, errors.New("the transfer data is not valid")
	}
	var out []account
	for len(buf) > 0 {
		num, typ, n := protowire.ConsumeTag(buf)
		if n < 0 {
			return nil, errors.New("the transfer data is not valid")
		}
		buf = buf[n:]
		if num == 1 && typ == protowire.BytesType {
			msg, m := protowire.ConsumeBytes(buf)
			if m < 0 {
				return nil, errors.New("the transfer data is not valid")
			}
			buf = buf[m:]
			a, err := parseOtpParameters(msg)
			if err != nil {
				return nil, err
			}
			out = append(out, a)
			continue
		}
		m := protowire.ConsumeFieldValue(num, typ, buf)
		if m < 0 {
			return nil, errors.New("the transfer data is not valid")
		}
		buf = buf[m:]
	}
	if len(out) == 0 {
		return nil, errors.New("the transfer code holds no accounts")
	}
	return out, nil
}

func parseOtpParameters(b []byte) (account, error) {
	var a account
	var secret []byte
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return a, errors.New("the transfer data is not valid")
		}
		b = b[n:]
		switch {
		case typ == protowire.BytesType:
			v, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return a, errors.New("the transfer data is not valid")
			}
			b = b[m:]
			switch num {
			case 1:
				secret = append([]byte(nil), v...)
			case 2:
				a.Label = string(v)
			case 3:
				a.Issuer = string(v)
			}
		case typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return a, errors.New("the transfer data is not valid")
			}
			b = b[m:]
			switch num {
			case 4:
				switch v {
				case 2:
					a.Algorithm = "SHA256"
				case 3:
					a.Algorithm = "SHA512"
				case 4:
					return a, errors.New("an account uses MD5, which is not supported")
				default:
					a.Algorithm = "SHA1"
				}
			case 5:
				if v == 2 {
					a.Digits = 8
				} else {
					a.Digits = 6
				}
			case 6:
				if v == 1 {
					a.Type = "hotp"
				} else {
					a.Type = "totp"
				}
			case 7:
				a.Counter = v
			}
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return a, errors.New("the transfer data is not valid")
			}
			b = b[m:]
		}
	}
	if i := strings.Index(a.Label, ":"); i >= 0 {
		if a.Issuer == "" {
			a.Issuer = a.Label[:i]
		}
		a.Label = strings.TrimSpace(a.Label[i+1:])
	}
	a.Secret = base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(secret)
	return a, a.validate()
}
