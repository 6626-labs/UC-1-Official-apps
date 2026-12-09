package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fakeManifest(id string, icon bool) string {
	iconField := ""
	if icon {
		iconField = `"icon": "icon.svg",`
	}
	return `{
  "schemaVersion": 1,
  "id": "` + id + `",
  "name": "Fake ` + id + `",
  "version": "1.0.0",
  ` + iconField + `
  "containers": {
    "web": {
      "image": "ghcr.io/6626-labs/uc1-` + id + `@sha256:1111111111111111111111111111111111111111111111111111111111111111",
      "ports": [8080],
      "memoryLimitMiB": 64
    }
  },
  "route": { "container": "web", "port": 8080 }
}`
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>`

func fakeRoot(t *testing.T) string {
	root := t.TempDir()
	// zeta sorts after alpha by id although it is created first.
	write(t, filepath.Join(root, "zeta", "manifest.json"), fakeManifest("zeta", true))
	write(t, filepath.Join(root, "zeta", "icon.svg"), svg)
	write(t, filepath.Join(root, "alpha", "manifest.json"), fakeManifest("alpha", false))
	write(t, filepath.Join(root, "internal", "x.go"), "package x\n") // no manifest: skipped
	return root
}

func TestGenerate(t *testing.T) {
	root := fakeRoot(t)
	out, err := Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	again, err := Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, again) {
		t.Fatal("output is not deterministic")
	}
	if !bytes.HasSuffix(out, []byte("}\n")) || !bytes.HasPrefix(out, []byte("{\n  \"schemaVersion\": 1,\n")) {
		t.Fatalf("unexpected framing:\n%s", out)
	}

	var c struct {
		SchemaVersion int
		Apps          []map[string]json.RawMessage
	}
	if err := json.Unmarshal(out, &c); err != nil {
		t.Fatal(err)
	}
	if c.SchemaVersion != 1 || len(c.Apps) != 2 {
		t.Fatalf("schemaVersion %d, %d apps", c.SchemaVersion, len(c.Apps))
	}
	var m0, m1 struct{ ID string }
	json.Unmarshal(c.Apps[0]["manifest"], &m0)
	json.Unmarshal(c.Apps[1]["manifest"], &m1)
	if m0.ID != "alpha" || m1.ID != "zeta" {
		t.Fatalf("order %q, %q", m0.ID, m1.ID)
	}

	if _, ok := c.Apps[0]["icon"]; ok {
		t.Error("alpha has no icon but the entry has one")
	}
	var icon string
	json.Unmarshal(c.Apps[1]["icon"], &icon)
	const prefix = "data:image/svg+xml;base64,"
	if !strings.HasPrefix(icon, prefix) {
		t.Fatalf("icon %q", icon)
	}
	dec, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(icon, prefix))
	if err != nil || string(dec) != svg {
		t.Fatalf("icon decodes to %q, %v", dec, err)
	}

	var home string
	json.Unmarshal(c.Apps[1]["homepage"], &home)
	if home != "https://github.com/6626-labs/UC-1-Official-apps/tree/main/zeta" {
		t.Errorf("homepage %q", home)
	}
}

func TestGenerateRejectsBigIcon(t *testing.T) {
	root := fakeRoot(t)
	write(t, filepath.Join(root, "zeta", "icon.svg"), strings.Repeat(" ", MaxIconBytes+1))
	if _, err := Generate(root); err == nil {
		t.Fatal("expected an error for an oversized icon")
	}
}

func TestGenerateRejectsMissingIconFile(t *testing.T) {
	root := fakeRoot(t)
	os.Remove(filepath.Join(root, "zeta", "icon.svg"))
	if _, err := Generate(root); err == nil {
		t.Fatal("expected an error for a missing icon file")
	}
}

// An app whose image is still the all-zero placeholder is kept out of the
// catalog until its real digest is pinned.
func TestPlaceholderDigestIsLeftOut(t *testing.T) {
	root := fakeRoot(t)
	write(t, filepath.Join(root, "beta", "manifest.json"),
		strings.Replace(fakeManifest("beta", false), "1111111111111111111111111111111111111111111111111111111111111111", "0000000000000000000000000000000000000000000000000000000000000000", 1))
	out, err := Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), `"id": "beta"`) || strings.Contains(string(out), `uc1-beta`) {
		t.Fatal("placeholder app was listed")
	}
	if !strings.Contains(string(out), `uc1-alpha`) {
		t.Fatal("real app missing")
	}
}
