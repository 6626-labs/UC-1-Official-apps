package main

import (
	"strings"
	"testing"
)

func TestRegex(t *testing.T) {
	out, err := regexTest(values{"pattern": `(\d+)-(\d+)`, "in": "a 10-20 b"})
	if err != nil || !strings.Contains(out, "Matches: 1") || !strings.Contains(out, `group 2: "20"`) {
		t.Fatal(out, err)
	}
	if out, _ = regexReplace(values{"pattern": `(\w+)@`, "with": "$1 at ", "in": "me@x"}); out != "me at x" {
		t.Fatal(out)
	}
	if _, err = regexTest(values{"pattern": "(", "in": "x"}); err == nil {
		t.Fatal("bad pattern accepted")
	}
	big := strings.Repeat("a", maxText)
	if _, err = regexReplace(values{"pattern": "a", "with": strings.Repeat("b", 1000), "in": big}); err == nil {
		t.Fatal("huge result accepted")
	}
}
