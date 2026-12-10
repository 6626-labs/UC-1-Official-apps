// A sprite is one JSON file in the state directory. Each frame holds one cel
// per layer: the RGBA pixels of that layer in that frame, base64 encoded.
package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const (
	minSize    = 8
	maxSize    = 64
	maxFrames  = 120
	maxLayers  = 8
	maxName    = 80
	maxLayer   = 40
	maxPalette = 64
	// Decoded pixels of a whole sprite, about 3 MB: the device has 64 MB for
	// the app and the request body is base64 on top of that.
	maxPixels = 3 << 20
)

var (
	errMissing = errors.New("that sprite is gone")
	errStale   = errors.New("the sprite changed elsewhere; reload it before saving")
	errInvalid = errors.New("the sprite is not valid")
	idPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{16}$`)
	hexPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
)

type layer struct {
	Name    string `json:"name"`
	Visible bool   `json:"visible"`
}

type frame struct {
	Cels []string `json:"cels"`
}

type sprite struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Width    int      `json:"width"`
	Height   int      `json:"height"`
	Revision int      `json:"revision"`
	Updated  string   `json:"updated"`
	FPS      int      `json:"fps"`
	Loop     string   `json:"loop"`
	Onion    bool     `json:"onion"`
	Palette  []string `json:"palette"`
	Layers   []layer  `json:"layers"`
	Frames   []frame  `json:"frames"`
}

type summary struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	Frames  int    `json:"frames"`
	Updated string `json:"updated"`
}

type store struct {
	mu  sync.Mutex
	dir string
}

// blank is an empty cel of the given size.
func blank(w, h int) string {
	return base64.StdEncoding.EncodeToString(make([]byte, w*h*4))
}

// newSprite is the document a new sprite starts from.
func newSprite(name string, w, h int) sprite {
	return sprite{
		Name: name, Width: w, Height: h, FPS: 8, Loop: "forever", Onion: true,
		Palette: []string{"#2b2d42", "#ef476f", "#ffd166", "#06d6a0", "#118ab2", "#ffffff", "#000000", "#8d99ae",
			"#ff9f1c", "#7209b7", "#f72585", "#4cc9f0", "#3a0ca3", "#b5e48c", "#d9d9dc", "#adb5bd"},
		Layers: []layer{{Name: "Layer 1", Visible: true}},
		Frames: []frame{{Cels: []string{blank(w, h)}}},
	}
}

func (s *store) path(id string) string { return filepath.Join(s.dir, id+".json") }

func (s *store) read(id string) (sprite, error) {
	if !idPattern.MatchString(id) {
		return sprite{}, errMissing
	}
	raw, err := os.ReadFile(s.path(id))
	if errors.Is(err, fs.ErrNotExist) {
		return sprite{}, errMissing
	}
	if err != nil {
		return sprite{}, err
	}
	var out sprite
	if err := json.Unmarshal(raw, &out); err != nil {
		return sprite{}, err
	}
	return out, nil
}

func (s *store) write(v sprite) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	return web.AtomicWrite(s.path(v.ID), raw, 0o600)
}

func (s *store) list() ([]summary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []summary{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []summary{}
	for _, e := range entries {
		id := e.Name()
		if filepath.Ext(id) != ".json" {
			continue
		}
		sp, err := s.read(id[:len(id)-len(".json")])
		if err != nil {
			continue
		}
		out = append(out, summary{ID: sp.ID, Name: sp.Name, Width: sp.Width, Height: sp.Height, Frames: len(sp.Frames), Updated: sp.Updated})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated > out[j].Updated })
	return out, nil
}

func (s *store) get(id string) (sprite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.read(id)
}

func (s *store) create(name string, w, h int, from string) (sprite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var sp sprite
	if from != "" {
		src, err := s.read(from)
		if err != nil {
			return sprite{}, err
		}
		sp = src
		sp.Name = name
	} else {
		if w < minSize || w > maxSize || h < minSize || h > maxSize {
			return sprite{}, errInvalid
		}
		sp = newSprite(name, w, h)
	}
	sp.ID = web.NewID()
	sp.Revision = 0
	sp.Updated = time.Now().UTC().Format(time.RFC3339)
	return sp, s.write(sp)
}

// save replaces a sprite. The revision must match the stored one, so two
// open copies cannot overwrite each other silently.
func (s *store) save(id string, v sprite) (sprite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := s.read(id)
	if err != nil {
		return sprite{}, err
	}
	if v.Revision != cur.Revision {
		return sprite{}, errStale
	}
	if err := validate(v, cur); err != nil {
		return sprite{}, err
	}
	v.ID = id
	v.Revision = cur.Revision + 1
	v.Updated = time.Now().UTC().Format(time.RFC3339)
	return v, s.write(v)
}

func (s *store) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.read(id); err != nil {
		return err
	}
	return os.Remove(s.path(id))
}

// validate checks a saved document against the stored one: the size cannot
// change, and every cel must hold exactly the pixels of its size.
func validate(v, cur sprite) error {
	if v.Width != cur.Width || v.Height != cur.Height {
		return errInvalid
	}
	if len(v.Name) == 0 || len(v.Name) > maxName {
		return errInvalid
	}
	if v.FPS < 1 || v.FPS > 60 || (v.Loop != "forever" && v.Loop != "once") {
		return errInvalid
	}
	if len(v.Palette) < 1 || len(v.Palette) > maxPalette {
		return errInvalid
	}
	for _, c := range v.Palette {
		if !hexPattern.MatchString(c) {
			return errInvalid
		}
	}
	if len(v.Layers) < 1 || len(v.Layers) > maxLayers {
		return errInvalid
	}
	for _, l := range v.Layers {
		if len(l.Name) == 0 || len(l.Name) > maxLayer {
			return errInvalid
		}
	}
	if len(v.Frames) < 1 || len(v.Frames) > maxFrames {
		return errInvalid
	}
	want := v.Width * v.Height * 4
	if want*len(v.Frames)*len(v.Layers) > maxPixels {
		return errInvalid
	}
	for _, f := range v.Frames {
		if len(f.Cels) != len(v.Layers) {
			return errInvalid
		}
		for _, c := range f.Cels {
			raw, err := base64.StdEncoding.DecodeString(c)
			if err != nil || len(raw) != want {
				return errInvalid
			}
		}
	}
	return nil
}
