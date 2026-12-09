package main

import (
	"testing"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "photos")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("photos must have no network access")
	}
	if c := m.Containers["web"]; c.Env["PHOTOS_STATE"] != "/data" || c.Env["PHOTOS_LISTEN"] != "0.0.0.0:8080" {
		t.Fatalf("env: %+v", c.Env)
	}
}
