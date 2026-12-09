// Command catalog writes catalog.json at the repository root: the one file
// the UC-1 fetches (from the main branch over HTTPS) to list and install
// the official apps.
//
//	go run ./internal/cmd/catalog          # rewrite catalog.json
//	go run ./internal/cmd/catalog -check   # exit 1 if catalog.json is stale
//
// The output is deterministic (no timestamps), so CI can check it is fresh.
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

// SchemaVersion is the catalog format version.
const SchemaVersion = 1

// MaxIconBytes caps each icon file; the device keeps icons inline.
const MaxIconBytes = 64 << 10

const homepageBase = "https://github.com/6626-labs/UC-1-Official-apps/tree/main/"

// Catalog is the catalog.json document.
type Catalog struct {
	SchemaVersion int     `json:"schemaVersion"`
	Apps          []Entry `json:"apps"`
}

// Entry is one app in the catalog.
type Entry struct {
	Manifest json.RawMessage `json:"manifest"`
	Icon     string          `json:"icon,omitempty"`
	Homepage string          `json:"homepage"`
}

// Generate builds catalog.json's contents from every top-level folder of
// root that has a manifest.json.
func Generate(root string) ([]byte, error) {
	dirs, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	type app struct {
		id    string
		entry Entry
	}
	var apps []app
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		dir := filepath.Join(root, d.Name())
		raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		m, err := manifestcheck.Validate(raw)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", d.Name(), err)
		}
		if m.ID != d.Name() {
			return nil, fmt.Errorf("%s: manifest id %q does not match its folder", d.Name(), m.ID)
		}
		if placeholderImage(m) {
			// Not built yet: listing it would offer an install of an image that
			// does not exist. It joins the catalog once its real digest is pinned.
			continue
		}
		var compact bytes.Buffer
		if err := json.Compact(&compact, raw); err != nil {
			return nil, fmt.Errorf("%s: %w", d.Name(), err)
		}
		e := Entry{Manifest: compact.Bytes(), Homepage: homepageBase + d.Name()}
		if m.Icon != "" {
			e.Icon, err = iconDataURL(dir, m.Icon)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", d.Name(), err)
			}
		}
		apps = append(apps, app{m.ID, e})
	}
	sort.Slice(apps, func(i, j int) bool { return apps[i].id < apps[j].id })
	c := Catalog{SchemaVersion: SchemaVersion, Apps: []Entry{}}
	for _, a := range apps {
		c.Apps = append(c.Apps, a.entry)
	}
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(c); err != nil { // Encode adds the trailing newline
		return nil, err
	}
	return out.Bytes(), nil
}

func iconDataURL(dir, name string) (string, error) {
	if name != filepath.Base(name) {
		return "", fmt.Errorf("icon %q must be a file name in the app folder", name)
	}
	var mime string
	switch strings.ToLower(filepath.Ext(name)) {
	case ".svg":
		mime = "image/svg+xml"
	case ".png":
		mime = "image/png"
	default:
		return "", fmt.Errorf("icon %q: unsupported type", name)
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return "", fmt.Errorf("icon: %w", err)
	}
	if len(data) > MaxIconBytes {
		return "", fmt.Errorf("icon %s is %d bytes, over the %d byte limit", name, len(data), MaxIconBytes)
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

// repoRoot is the repository root, three levels above this file's folder,
// or the current directory when the source path is unavailable (-trimpath).
func repoRoot() string {
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..", "..", "..")
	if _, err := os.Stat(filepath.Join(root, "go.mod")); err != nil {
		return "."
	}
	return root
}

func main() {
	check := flag.Bool("check", false, "exit 1 if catalog.json differs from what would be written")
	flag.Parse()
	root := repoRoot()
	want, err := Generate(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, "catalog:", err)
		os.Exit(1)
	}
	path := filepath.Join(root, "catalog.json")
	if *check {
		have, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(have, want) {
			fmt.Fprintln(os.Stderr, "catalog.json is out of date; run: go run ./internal/cmd/catalog")
			os.Exit(1)
		}
		return
	}
	if err := os.WriteFile(path, want, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "catalog:", err)
		os.Exit(1)
	}
	fmt.Println("wrote", path)
}

// placeholderImage reports whether any container still names the all-zero
// digest used before an image is built.
func placeholderImage(m manifestcheck.Manifest) bool {
	zero := "@sha256:" + strings.Repeat("0", 64)
	for _, c := range m.Containers {
		if strings.HasSuffix(c.Image, zero) {
			return true
		}
	}
	return false
}
