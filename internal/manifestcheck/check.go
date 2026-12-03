// Package manifestcheck validates an app's manifest.json against the
// platform's manifest schema (a copy lives in schema/, kept in sync with the
// platform SDK) plus the rules the schema cannot express.
package manifestcheck

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// Manifest is the subset of fields the official-app tests look at.
type Manifest struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Version    string `json:"version"`
	Icon       string `json:"icon"`
	Containers map[string]struct {
		Image          string            `json:"image"`
		Env            map[string]string `json:"env"`
		Ports          []int             `json:"ports"`
		Mounts         map[string]any    `json:"mounts"`
		MemoryLimitMiB int               `json:"memoryLimitMiB"`
	} `json:"containers"`
	Volumes map[string]any `json:"volumes"`
	Route   *struct {
		Container string `json:"container"`
		Port      int    `json:"port"`
	} `json:"route"`
	Network *struct {
		Allow []string `json:"allow"`
	} `json:"network"`
}

// reserved mirrors the platform SDK's ReservedIDs.
var reserved = []string{"api", "apps", "app", "platform", "system", "dev", "developer", "admin", "auth", "login", "logout", "settings", "storage", "network", "demo", "healthz", "assets", "static"}

func schemaPath() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "schema", "app-manifest-v1.json")
}

var (
	schemaOnce sync.Once
	schema     *jsonschema.Schema
	schemaErr  error
)

func compiledSchema() (*jsonschema.Schema, error) {
	schemaOnce.Do(func() {
		schema, schemaErr = jsonschema.NewCompiler().Compile(schemaPath())
	})
	return schema, schemaErr
}

// Validate checks a raw manifest.json against the platform schema and the
// rules the schema cannot express (reserved IDs, route and mount
// references, memory limits) and returns it parsed. It does not check that
// the icon file exists; callers that know the app's folder do that.
func Validate(raw []byte) (Manifest, error) {
	var m Manifest
	sch, err := compiledSchema()
	if err != nil {
		return m, fmt.Errorf("loading schema: %w", err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return m, err
	}
	if err := sch.Validate(doc); err != nil {
		return m, fmt.Errorf("manifest.json does not match the platform schema: %v", err)
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, err
	}
	for _, r := range reserved {
		if m.ID == r {
			return m, fmt.Errorf("%q is reserved by the platform", m.ID)
		}
	}
	if m.Route != nil {
		c, ok := m.Containers[m.Route.Container]
		if !ok {
			return m, fmt.Errorf("route names unknown container %q", m.Route.Container)
		}
		found := false
		for _, p := range c.Ports {
			found = found || p == m.Route.Port
		}
		if !found {
			return m, fmt.Errorf("route port %d is not declared on %q", m.Route.Port, m.Route.Container)
		}
	}
	for name, c := range m.Containers {
		for vol := range c.Mounts {
			if _, ok := m.Volumes[vol]; !ok {
				return m, fmt.Errorf("container %s mounts undeclared volume %s", name, vol)
			}
		}
		if c.MemoryLimitMiB == 0 {
			return m, fmt.Errorf("container %s has no memory limit", name)
		}
	}
	return m, nil
}

// Load validates manifest.json in the current directory (the app's
// folder when run from its tests) and returns it parsed.
func Load(t *testing.T, wantID string) Manifest {
	t.Helper()
	raw, err := os.ReadFile("manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	m, err := Validate(raw)
	if err != nil {
		t.Fatal(err)
	}
	if m.ID != wantID {
		t.Fatalf("id %q, want %q", m.ID, wantID)
	}
	if m.Icon != "" {
		if _, err := os.Stat(m.Icon); err != nil {
			t.Fatalf("icon: %v", err)
		}
	}
	return m
}

// Describe is a helper for failure messages.
func Describe(m Manifest) string { return fmt.Sprintf("%s %s", m.ID, m.Version) }
