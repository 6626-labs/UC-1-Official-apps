package main

import (
	"os"
	"strings"
	"testing"
)

func TestReceiptsAndCustody(t *testing.T) {
	s := sealer{dir: t.TempDir()}
	hash := strings.Repeat("ab", 32)
	r, err := s.seal(values{"sha256": hash, "note": "exhibit"})
	if err != nil {
		t.Fatal(err)
	}
	for in, want := range map[string]string{r: "THIS UC-1", strings.Replace(r, "exhibit", "Exhibit", 1): "NOT VALID"} {
		if out, err := s.verify(values{"in": in, "sha256": hash}); err != nil || !strings.Contains(out, want) {
			t.Error(want, out, err)
		}
	}
	if out, _ := (sealer{dir: t.TempDir()}).verify(values{"in": r}); !strings.Contains(out, "another key") {
		t.Error(out)
	}
	for _, note := range []string{"one", "two", "three"} {
		if _, err := s.custody(values{"sha256": hash, "note": note}); err != nil {
			t.Fatal(err)
		}
	}
	if out, _ := s.custody(values{}); !strings.Contains(out, "3 entries, chain intact") {
		t.Fatal(out)
	}
	// A torn last line, then a new entry, keeps the chain readable.
	f, _ := os.OpenFile(s.logPath(), os.O_APPEND|os.O_WRONLY, 0o600)
	f.WriteString(`{"kind":"uc1-cus`)
	f.Close()
	if out, _ := s.custody(values{"sha256": hash, "note": "four"}); !strings.Contains(out, "4 entries, chain intact") {
		t.Fatal(out)
	}
	// Removing an entry from the middle is detected.
	raw, _ := os.ReadFile(s.logPath())
	lines := strings.Split(string(raw), "\n")
	os.WriteFile(s.logPath(), []byte(strings.Join(append(lines[:1], lines[2:]...), "\n")), 0o600)
	if out, _ := s.custody(values{}); !strings.Contains(out, "BROKEN") {
		t.Fatal(out)
	}
}
