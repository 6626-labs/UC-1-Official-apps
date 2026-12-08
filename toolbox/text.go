// Unicode names come from the tables in golang.org/x/text.
package main

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/runenames"
)

func init() { deviceTools["unicode"] = unicodeInspect }

func unicodeInspect(v values) (string, error) {
	if v["in"] == "" {
		return "", nil
	}
	if utf8.RuneCountInString(v["in"]) > 500 {
		return "", errors.New("up to 500 characters at a time")
	}
	var b strings.Builder
	for _, r := range v["in"] {
		shown := string(r)
		if !unicode.IsPrint(r) || unicode.IsSpace(r) {
			shown = " "
		}
		fmt.Fprintf(&b, "U+%04X  %s  %s\n", r, shown, runenames.Name(r))
	}
	return b.String(), nil
}
