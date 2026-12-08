// Uploaded fonts, shared by every drawing: <id>.font holds the file and
// <id>.json its family name.
package main

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const maxFonts = 40

type font struct {
	ID     string `json:"id"`
	Family string `json:"family"`
}

// The first bytes of TrueType, OpenType and WOFF files.
var fontMagic = [][]byte{{0, 1, 0, 0}, []byte("OTTO"), []byte("true"), []byte("wOFF")}

func listFonts(dir string) []font {
	out := []font{}
	names, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	for _, name := range names {
		var f font
		if readJSON(name, &f) == nil && idPattern.MatchString(f.ID) {
			out = append(out, f)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Family < out[j].Family })
	return out
}

func addFont(dir, family string, data []byte) (font, error) {
	f := font{ID: web.NewID()[:16], Family: strings.TrimSpace(family)}
	if f.Family == "" || len(f.Family) > 80 {
		return f, errors.New("give the font a name of up to 80 characters")
	}
	known := false
	for _, magic := range fontMagic {
		known = known || bytes.HasPrefix(data, magic)
	}
	if !known {
		return f, errors.New("only TTF, OTF and WOFF fonts can be used")
	}
	all := listFonts(dir)
	if len(all) >= maxFonts {
		return f, errors.New("remove a font before adding another")
	}
	for _, other := range all {
		if strings.EqualFold(other.Family, f.Family) {
			return f, errors.New("a font with that name is already there")
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return f, err
	}
	if err := web.AtomicWrite(filepath.Join(dir, f.ID+".font"), data, 0o600); err != nil {
		return f, err
	}
	return f, writeJSON(filepath.Join(dir, f.ID+".json"), f)
}

func fontRoutes(handle func(string, http.HandlerFunc), reply func(http.ResponseWriter, any, error), dir string) {
	handle("GET /fonts", func(w http.ResponseWriter, _ *http.Request) { reply(w, listFonts(dir), nil) })
	handle("POST /fonts", func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPart))
		if err != nil {
			reply(w, nil, errors.New("a font is limited to 4 MB"))
			return
		}
		f, err := addFont(dir, r.URL.Query().Get("family"), data)
		reply(w, f, err)
	})
	handle("GET /fonts/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if _, err := os.Stat(filepath.Join(dir, id+".font")); !idPattern.MatchString(id) || err != nil {
			reply(w, nil, errMissing)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeFile(w, r, filepath.Join(dir, id+".font"))
	})
	handle("DELETE /fonts/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !idPattern.MatchString(id) {
			reply(w, nil, errMissing)
			return
		}
		_ = os.Remove(filepath.Join(dir, id+".json"))
		_ = os.Remove(filepath.Join(dir, id+".font"))
		w.WriteHeader(http.StatusNoContent)
	})
}
