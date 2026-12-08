// Regular expressions run on the device with RE2, which cannot be made to
// hang by a hostile pattern.
package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

const (
	maxMatches = 500
	maxText    = 256 << 10
)

func compile(v values) (*regexp.Regexp, error) {
	if v["pattern"] == "" || len(v["pattern"]) > 1000 {
		return nil, errors.New("enter a pattern of up to 1000 characters")
	}
	if len(v["in"]) > maxText || len(v["with"]) > 1000 {
		return nil, errors.New("the text is limited to 256 KB and the replacement to 1000 characters")
	}
	return regexp.Compile(v["pattern"])
}

func regexTest(v values) (string, error) {
	re, err := compile(v)
	if err != nil {
		return "", err
	}
	found := re.FindAllStringSubmatch(v["in"], maxMatches)
	var b strings.Builder
	fmt.Fprintf(&b, "Matches: %d", len(found))
	if len(found) == maxMatches {
		b.WriteString(" (stopped there)")
	}
	for i, m := range found {
		fmt.Fprintf(&b, "\n%d: %q", i+1, m[0])
		for g, text := range m[1:] {
			fmt.Fprintf(&b, "\n    group %d: %q", g+1, text)
		}
		if b.Len() > 1<<20 {
			b.WriteString("\n(output cut)")
			break
		}
	}
	return b.String(), nil
}

func regexReplace(v values) (string, error) {
	re, err := compile(v)
	if err != nil {
		return "", err
	}
	// Bound the output: each match can expand to the whole replacement plus
	// groups, so refuse jobs that could outgrow the app's memory.
	n := len(re.FindAllStringIndex(v["in"], -1))
	if size := n*len(v["with"]) + len(v["in"])*(1+strings.Count(v["with"], "$")); size > 8<<20 {
		return "", errors.New("the result would be too large")
	}
	return re.ReplaceAllString(v["in"], v["with"]), nil
}
