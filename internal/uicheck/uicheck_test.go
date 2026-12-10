// Package uicheck keeps the official apps on the UI standard in UI.md. It
// reads their sources and fails when an app strays further from it.
//
// baseline.json records the exceptions that existed when the check was added.
// A count may fall, never rise, and anything not listed must be zero. After
// removing exceptions, rewrite it with: go test ./internal/uicheck -update
package uicheck

import (
	"encoding/json"
	"flag"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "rewrite baseline.json (only to lower counts)")

const root = "../.."

var rules = []struct {
	name, help string
	re         *regexp.Regexp
}{
	{"font", "use var(--sans), var(--display) or var(--mono); no new typefaces",
		regexp.MustCompile(`@font-face|font-family:\s*["']?(Arial|Helvetica|Inter|Roboto|Georgia|Times|Verdana|Instrument|Archivo|system-ui|-apple-system)`)},
	{"colour", "use a colour token from internal/web, not a literal colour",
		regexp.MustCompile(`(?:color|background|border|fill|stroke|shadow|outline)[a-z-]*\s*:\s*[^;{}\n"]*(?:#[0-9a-fA-F]{3,8}\b|rgba?\()`)},
	{"motion", "nothing moves or changes size on hover or press",
		regexp.MustCompile(`:(?:hover|active)[^{}\n]*\{[^}]*(?:transform\s*:\s*(?:scale|translate)|[^-]scale\s*:)`)},
	{"scheme", "dark mode comes from the dashboard's colour scheme (data-scheme on <html>), never prefers-color-scheme",
		regexp.MustCompile(`prefers-color-scheme`)},
	{"title", "no page titles under the top bar",
		regexp.MustCompile(`<h1[\s>]|(?:\bh|\bel)\(\s*["']h1["'.#]|className:\s*["']led["']`)},
}

// sources lists the hand-written UI files: styles, page scripts, templates.
// Built bundles are skipped, their sources are read instead.
func sources(t *testing.T) []string {
	var out []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		rel = filepath.ToSlash(rel)
		parts := strings.Split(rel, "/")
		if d.IsDir() {
			switch {
			case d.Name() == "node_modules", d.Name() == "vendor", rel == "internal", rel == ".git", rel == ".github":
				return filepath.SkipDir
			case d.Name() == "static" && bundled(parts[0]):
				return filepath.SkipDir
			}
			return nil
		}
		ext := filepath.Ext(path)
		if ext != ".css" && ext != ".js" && ext != ".html" && ext != ".go" {
			return nil
		}
		if strings.HasSuffix(path, "_test.go") || strings.HasSuffix(path, ".min.js") {
			return nil
		}
		// Third-party engines shipped next to the app's own scripts.
		if info, err := d.Info(); err != nil || info.Size() > 250_000 {
			return err
		}
		out = append(out, rel)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// bundled reports whether an app's static directory is build output.
func bundled(app string) bool {
	for _, dir := range []string{"editor", "ui"} {
		if _, err := os.Stat(filepath.Join(root, app, dir, "package.json")); err == nil {
			return true
		}
	}
	return false
}

func TestNoNewExceptions(t *testing.T) {
	found := map[string]int{}
	for _, file := range sources(t) {
		data, err := os.ReadFile(filepath.Join(root, file))
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rules {
			if n := len(r.re.FindAll(data, -1)); n > 0 {
				found[r.name+" "+file] = n
			}
		}
	}
	if *update {
		out, _ := json.MarshalIndent(found, "", "  ")
		if err := os.WriteFile("baseline.json", append(out, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	data, err := os.ReadFile("baseline.json")
	if err != nil {
		t.Fatal(err)
	}
	allowed := map[string]int{}
	if err := json.Unmarshal(data, &allowed); err != nil {
		t.Fatal(err)
	}
	for key, n := range found {
		if n > allowed[key] {
			rule, file, _ := strings.Cut(key, " ")
			for _, r := range rules {
				if r.name == rule {
					t.Errorf("%s: %d %s exception(s), %d allowed: %s (see UI.md)", file, n, rule, allowed[key], r.help)
				}
			}
		}
	}
}

func TestEveryAppUsesTheSharedBar(t *testing.T) {
	manifests, err := filepath.Glob(filepath.Join(root, "*", "manifest.json"))
	if err != nil || len(manifests) == 0 {
		t.Fatal("no apps found", err)
	}
	bar := regexp.MustCompile(`\{\{bar |web\.Bar(HTML)?\(`)
	for _, m := range manifests {
		dir := filepath.Dir(m)
		files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
		ok := false
		for _, f := range files {
			data, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			ok = ok || bar.Match(data)
		}
		if !ok {
			t.Errorf("%s: pages must start with the shared top bar, web.Bar (see UI.md)", filepath.Base(dir))
		}
	}
}
