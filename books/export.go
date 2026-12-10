package main

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"
)

const exportReadme = `Books library export

This archive holds a copy of every book on the shelf, and the details kept
with each one, so the library can be read or moved without this device.

  library.json   folders, tags, favourites, reading place, bookmarks and
                 highlights for every book (JSON, UTF-8)
  books/         the EPUB files exactly as they were added

Nothing here needs a network connection or an account.
`

// exportLibrary streams every book and its details as one ZIP file. Books are
// copied from the device one at a time, so memory stays small.
func (a *app) exportLibrary(w http.ResponseWriter, _ *http.Request, l *library) {
	list, err := l.books()
	if err != nil {
		fail(w, err)
		return
	}
	fs, err := l.folders()
	if err != nil {
		fail(w, err)
		return
	}
	pos, err := l.positions()
	if err != nil {
		fail(w, err)
		return
	}
	folderNames := map[string]string{}
	for _, f := range fs {
		folderNames[f.ID] = f.Name
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Title < list[j].Title })

	type entry struct {
		ID          string      `json:"id"`
		Title       string      `json:"title"`
		Author      string      `json:"author"`
		Language    string      `json:"language,omitempty"`
		Publisher   string      `json:"publisher,omitempty"`
		Published   string      `json:"published,omitempty"`
		Identifier  string      `json:"identifier,omitempty"`
		Description string      `json:"description,omitempty"`
		Folder      string      `json:"folder,omitempty"`
		Tags        []string    `json:"tags"`
		Favorite    bool        `json:"favorite"`
		Finished    bool        `json:"finished"`
		Trashed     bool        `json:"trashed"`
		Added       string      `json:"added"`
		Opened      string      `json:"opened,omitempty"`
		Position    *Position   `json:"position,omitempty"`
		File        string      `json:"file"`
		Bookmarks   []Bookmark  `json:"bookmarks"`
		Highlights  []Highlight `json:"highlights"`
	}
	entries := make([]entry, 0, len(list))
	var files []string
	for _, b := range list {
		name := "books/" + fileName(b.Title) + "-" + b.ID[:6] + ".epub"
		e := entry{
			ID: b.ID, Title: b.Title, Author: b.Author, Language: b.Language,
			Publisher: b.Publisher, Published: b.Published, Identifier: b.Identifier,
			Description: b.Description, Folder: folderNames[b.FolderID], Tags: b.Tags,
			Favorite: b.Favorite, Finished: b.Finished, Trashed: b.Deleted != "",
			Added: b.Added, Opened: b.Opened, File: name,
			Bookmarks: b.Bookmarks, Highlights: b.Highlights,
		}
		if p, ok := pos[b.ID]; ok {
			e.Position = &p
		}
		entries = append(entries, e)
		files = append(files, name)
	}
	doc := map[string]any{
		"exported": time.Now().UTC().Format(time.RFC3339),
		"folders":  fs,
		"books":    entries,
	}
	meta, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		fail(w, err)
		return
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="books-library-%s.zip"`, time.Now().Format("2006-01-02")))
	zw := zip.NewWriter(w)
	if err := addFile(zw, "README.txt", []byte(exportReadme)); err != nil {
		return
	}
	if err := addFile(zw, "library.json", meta); err != nil {
		return
	}
	for i, b := range list {
		if err := copyInto(zw, files[i], l.bookPath(b.ID)); err != nil {
			return
		}
	}
	_ = zw.Close()
}

func addFile(zw *zip.Writer, name string, data []byte) error {
	f, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: time.Now()})
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	return err
}

func copyInto(zw *zip.Writer, name, path string) error {
	src, err := os.Open(path)
	if err != nil {
		return err
	}
	defer src.Close()
	f, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: time.Now()})
	if err != nil {
		return err
	}
	_, err = io.Copy(f, src)
	return err
}

// notesMarkdown writes one book's bookmarks and highlights as Markdown, so
// they can be read or pasted anywhere.
func (a *app) notesMarkdown(w http.ResponseWriter, r *http.Request, l *library) {
	b, err := l.load(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "# %s\n\n", oneLine(b.Title))
	if b.Author != "" {
		fmt.Fprintf(&sb, "%s\n\n", oneLine(b.Author))
	}
	sb.WriteString("## Highlights\n\n")
	hs := append([]Highlight(nil), b.Highlights...)
	sort.SliceStable(hs, func(i, j int) bool {
		if hs[i].Chapter != hs[j].Chapter {
			return hs[i].Chapter < hs[j].Chapter
		}
		return hs[i].Start < hs[j].Start
	})
	if len(hs) == 0 {
		sb.WriteString("None yet.\n\n")
	}
	seen := map[string]bool{}
	for _, h := range hs {
		if seen[h.Group] {
			continue
		}
		seen[h.Group] = true
		var text strings.Builder
		for _, o := range hs {
			if o.Group == h.Group {
				text.WriteString(o.Text)
				text.WriteString(" ")
			}
		}
		fmt.Fprintf(&sb, "> %s\n\n", strings.TrimSpace(text.String()))
		fmt.Fprintf(&sb, "Chapter %d, %s highlight", h.Chapter+1, h.Color)
		if h.Note != "" {
			fmt.Fprintf(&sb, ". Note: %s", oneLine(h.Note))
		}
		sb.WriteString("\n\n")
	}
	sb.WriteString("## Bookmarks\n\n")
	if len(b.Bookmarks) == 0 {
		sb.WriteString("None yet.\n\n")
	}
	for _, bm := range b.Bookmarks {
		label := bm.Label
		if label == "" {
			label = "Bookmark"
		}
		fmt.Fprintf(&sb, "- Chapter %d: %s\n", bm.Chapter+1, oneLine(label))
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+fileName(b.Title)+`-notes.md"`)
	_, _ = io.WriteString(w, sb.String())
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}
