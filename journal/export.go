package main

import (
	"archive/zip"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Exports leave the encrypted journal, so the two plain ones say so on the
// settings page. The encrypted backup keeps the vault sealed.

// photoFile names a picture inside an export: photos/<date>-<n>.<ext>.
func photoFile(date string, n int, p Photo) string {
	ext := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp"}[p.Type]
	return fmt.Sprintf("photos/%s-%d.%s", date, n+1, ext)
}

// markdown writes the whole journal, oldest first. When names is non-nil,
// photos are linked to the files that hold them.
func markdown(w io.Writer, d *Data, names map[string]string) {
	s := d.Settings
	fmt.Fprintf(w, "# %s\n\n", s.Name)
	keys := sortedKeys(d.Entries)
	for _, k := range keys {
		e := d.Entries[k]
		day, _ := parseDay(k)
		title := dayHeading(day)
		if e.Title != "" {
			title += " · " + e.Title
		}
		fmt.Fprintf(w, "## %s\n\n", title)
		var meta []string
		if o, ok := optionByID(s.Moods, e.Mood); ok {
			meta = append(meta, "Mood: "+o.Emoji+" "+o.Label)
		}
		if o, ok := optionByID(s.Weather, e.Weather); ok {
			meta = append(meta, "Weather: "+o.Emoji+" "+o.Label)
		}
		if e.Energy > 0 {
			meta = append(meta, fmt.Sprintf("Energy: %d/5", e.Energy))
		}
		if e.Sleep > 0 {
			meta = append(meta, fmt.Sprintf("Sleep: %s h", e.SleepText()))
		}
		if e.Water > 0 {
			meta = append(meta, fmt.Sprintf("Water: %d of %d", e.Water, s.WaterGoal))
		}
		if e.Place != "" {
			meta = append(meta, "Place: "+e.Place)
		}
		if e.Star {
			meta = append(meta, "Favourite day")
		}
		if len(meta) > 0 {
			fmt.Fprintf(w, "%s\n\n", strings.Join(meta, " · "))
		}
		for _, sc := range s.Scales {
			if v, ok := e.Scales[sc.ID]; ok {
				fmt.Fprintf(w, "- %s: %d of %d\n", sc.Name, v, sc.Max)
			}
		}
		var done []string
		for _, h := range s.Habits {
			if e.Habits[h.ID] {
				done = append(done, h.Name)
			}
		}
		if len(done) > 0 {
			fmt.Fprintf(w, "- Done: %s\n", strings.Join(done, ", "))
		}
		if len(e.Gratitude) > 0 {
			fmt.Fprintln(w, "\n**Grateful for**")
			for _, g := range e.Gratitude {
				fmt.Fprintf(w, "- %s\n", g)
			}
		}
		if e.Highlight != "" {
			fmt.Fprintf(w, "\n**Highlight:** %s\n", e.Highlight)
		}
		for _, p := range s.Prompts {
			if ans := e.Prompts[p.ID]; ans != "" {
				fmt.Fprintf(w, "\n**%s**\n\n%s\n", p.Text, ans)
			}
		}
		if e.Body != "" {
			fmt.Fprintf(w, "\n%s\n", e.Body)
		}
		for _, p := range e.Photos {
			if name, ok := names[k+"/"+p.ID]; ok {
				fmt.Fprintf(w, "\n![%s](%s)\n", p.Caption, name)
			} else {
				fmt.Fprintf(w, "\nPhoto: %s (kept in the encrypted journal, not in this file)\n", p.Caption)
			}
		}
		if len(e.Tags) > 0 {
			var tags []string
			for _, t := range e.Tags {
				tags = append(tags, "#"+strings.ReplaceAll(t, " ", "-"))
			}
			fmt.Fprintf(w, "\n%s\n", strings.Join(tags, " "))
		}
		fmt.Fprintln(w)
	}
}

func sortedKeys(m map[string]*Entry) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// downloadHeaders sets a file download with no caching, as every app does.
func downloadHeaders(w http.ResponseWriter, contentType, name string) {
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename=%q`, name))
}

func (a *app) exportMarkdown(w http.ResponseWriter, r *http.Request, key []byte) {
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	downloadHeaders(w, "text/markdown; charset=utf-8", "journal.md")
	markdown(w, d, nil)
}

// exportZip streams the journal as Markdown plus its pictures, decrypted.
func (a *app) exportZip(w http.ResponseWriter, r *http.Request, key []byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	d, err := loadData(a.store, key)
	if err != nil {
		a.fail(w, err)
		return
	}
	downloadHeaders(w, "application/zip", "journal.zip")
	zw := zip.NewWriter(w)
	names := map[string]string{}
	for _, k := range sortedKeys(d.Entries) {
		for i, p := range d.Entries[k].Photos {
			names[k+"/"+p.ID] = photoFile(k, i, p)
		}
	}
	md, err := zw.Create("journal.md")
	if err != nil {
		return
	}
	markdown(md, d, names)
	for _, k := range sortedKeys(d.Entries) {
		for i, p := range d.Entries[k].Photos {
			raw, err := os.ReadFile(a.photoPath(p.ID))
			if err != nil {
				continue
			}
			plain, err := vault.OpenBlob(key, raw)
			if err != nil {
				continue
			}
			fw, err := zw.Create(photoFile(k, i, p))
			if err == nil {
				_, _ = fw.Write(plain)
			}
			vault.Zero(plain)
		}
	}
	_ = zw.Close()
}

// exportBackup streams the sealed vault and sealed photos. It opens only
// with the journal's passphrase, on any UC-1 with this app.
func (a *app) exportBackup(w http.ResponseWriter, r *http.Request, key []byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	d, err := loadData(a.store, key)
	if err != nil {
		a.fail(w, err)
		return
	}
	downloadHeaders(w, "application/zip", "journal-encrypted-backup.zip")
	zw := zip.NewWriter(w)
	defer zw.Close()
	note, err := zw.Create("README.txt")
	if err == nil {
		fmt.Fprint(note, "Encrypted journal backup.\r\n\r\nOpen it on a UC-1 with the Journal app: Settings, Security and backup, Restore.\r\nYou need the passphrase this backup was made with. Without it nothing here can be read.\r\n")
	}
	raw, err := os.ReadFile(a.store.Path)
	if err != nil {
		return
	}
	vf, err := zw.Create(vaultFile)
	if err != nil {
		return
	}
	_, _ = vf.Write(raw)
	for _, k := range sortedKeys(d.Entries) {
		for _, p := range d.Entries[k].Photos {
			sealed, err := os.ReadFile(a.photoPath(p.ID))
			if err != nil {
				continue
			}
			pf, err := zw.Create(filepath.ToSlash(filepath.Join(photosDir, p.ID+".bin")))
			if err == nil {
				_, _ = pf.Write(sealed)
			}
		}
	}
}
