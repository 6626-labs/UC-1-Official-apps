package main

import (
	"crypto/rand"
	"unicode/utf8"
)

func isUTF8(s string) bool { return utf8.ValidString(s) }

func randomBytes(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b) // never fails
	return b
}
