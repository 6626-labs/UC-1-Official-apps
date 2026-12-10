package main

import (
	"encoding/json"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// notices are the short messages a redirect can ask for with ?m=.
var notices = map[string]string{
	"deleted":        "Moved to Recently deleted. They stay there for 30 days.",
	"restored":       "Restored to the library.",
	"purged":         "Deleted for good.",
	"moved":          "Moved.",
	"renamed":        "Renamed. The file itself is not changed.",
	"folder-created": "Folder created.",
	"folder-deleted": "Folder deleted. Its models stay in the library.",
	"select":         "Select models first.",
	"noname":         "Give the model a name.",
	"nofolder":       "Give the folder a name.",
}

type card struct {
	ID, Name, Kind, Size, Dims string
	Thumb, Measured            bool
	DaysLeft                   int
}

type folderRef struct {
	ID, Name string
	Count    int
}

type view struct {
	Mode       string // all, folder, trash, newfolder, viewer
	Q          string
	Sort       string
	Layout     string
	FolderID   string
	FolderName string
	Back       string
	Cards      []card
	Folders    []folderRef
	Live       int
	Trash      int
	Used, Free string
	UsedPct    int
	Notice     string
	Err        string
	Style      template.CSS
	// viewer
	ID        string
	Name      string
	Kind      string
	InfoJSON  string
	Info      *info
	VolumeTxt string
	AreaTxt   string
	FileSize  string
	Folder    string
	Saved     string
}

// base fills the side menu and the counts every page shows.
func (a *app) base(l *library, mode string, r *http.Request) view {
	v := view{Mode: mode, Back: "./", Style: web.Style}
	v.Notice = notices[r.URL.Query().Get("m")]
	live, per, trash := l.counts()
	v.Live, v.Trash = live, trash
	for _, f := range l.folderList() {
		v.Folders = append(v.Folders, folderRef{ID: f.ID, Name: f.Name, Count: per[f.ID]})
	}
	used, free, err := a.store.freeSpace()
	if err == nil {
		if total := used + free; total > 0 {
			v.UsedPct = int(used * 100 / total)
		}
		v.Used = fmtSize(int64(used))
		v.Free = fmtSize(int64(free))
	}
	return v
}

func cardOf(it *item) card {
	c := card{ID: it.ID, Name: it.Name, Kind: strings.ToUpper(it.Kind), Size: fmtSize(it.Size), Thumb: it.Thumb}
	if it.Info != nil {
		c.Dims = sizeText(it.Info.Size)
		c.Measured = true
	}
	if it.Deleted != "" {
		if t, err := time.Parse(time.RFC3339, it.Deleted); err == nil {
			left := trashDays - int(time.Since(t).Hours()/24)
			if left < 0 {
				left = 0
			}
			c.DaysLeft = left
		}
	}
	return c
}

// sortFor maps the sort menu's value to the library's order.
func sortFor(s string) sortKey {
	switch s {
	case "name-desc":
		return sortKey{by: "name", asc: false}
	case "newest":
		return sortKey{by: "date", asc: false}
	case "largest":
		return sortKey{by: "size", asc: false}
	}
	return sortKey{by: "name", asc: true}
}

func (a *app) library(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	folderID := r.URL.Query().Get("folder")
	v := a.base(l, "all", r)
	if folderID != "" {
		l.mu.Lock()
		f, known := l.folders[folderID]
		l.mu.Unlock()
		if !known {
			redirect(w, r, "./")
			return
		}
		v.Mode, v.FolderID, v.FolderName = "folder", f.ID, f.Name
		v.Back = "./?folder=" + f.ID
	}
	v.Q = q
	v.Sort = r.URL.Query().Get("sort")
	v.Layout = "grid"
	if r.URL.Query().Get("view") == "list" {
		v.Layout = "list"
	}
	for _, it := range l.listItems(false, folderID, q, sortFor(v.Sort)) {
		v.Cards = append(v.Cards, cardOf(it))
	}
	a.render(w, "page-library", v)
}

func (a *app) trash(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	v := a.base(l, "trash", r)
	v.Back = "trash"
	for _, it := range l.listItems(true, "", "", sortKey{by: "name", asc: true}) {
		v.Cards = append(v.Cards, cardOf(it))
	}
	a.render(w, "page-trash", v)
}

func (a *app) newFolder(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	v := a.base(l, "newfolder", r)
	v.Err = ""
	if r.URL.Query().Get("m") == "nofolder" {
		v.Err = notices["nofolder"]
	}
	a.render(w, "page-newfolder", v)
}

func (a *app) createFolder(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	name := cleanText(r.FormValue("name"), maxFolder)
	if name == "" {
		redirect(w, r, "newfolder?m=nofolder")
		return
	}
	f, err := l.addFolder(name)
	if err != nil {
		log.Printf("folder: %v", err)
		http.Error(w, "The folder could not be created.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, "./?folder="+f.ID+"&m=folder-created")
}

func (a *app) deleteFolder(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.FormValue("folder")
	if !idRE.MatchString(id) {
		redirect(w, r, "./")
		return
	}
	if err := l.removeFolder(id); err != nil {
		redirect(w, r, "./")
		return
	}
	redirect(w, r, "./?m=folder-deleted")
}

// ids reads the model ids a form selected. Anything malformed is dropped.
func ids(r *http.Request) []string {
	var out []string
	for _, id := range r.Form["ids"] {
		if idRE.MatchString(id) {
			out = append(out, id)
		}
	}
	return out
}

// withNotice adds a ?m= notice to a back link that may already have a query.
func withNotice(back, m string) string {
	if strings.Contains(back, "?") {
		return back + "&m=" + m
	}
	return back + "?m=" + m
}

func (a *app) moveItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	r.ParseForm()
	back := safeBack(r.FormValue("back"))
	sel := ids(r)
	if len(sel) == 0 {
		redirect(w, r, withNotice(back, "select"))
		return
	}
	target := r.FormValue("folder")
	if target != "" {
		l.mu.Lock()
		_, known := l.folders[target]
		l.mu.Unlock()
		if !known {
			target = ""
		}
	}
	if err := l.move(sel, target); err != nil {
		http.Error(w, "The models could not be moved.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, withNotice(back, "moved"))
}

func (a *app) deleteItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	r.ParseForm()
	back := safeBack(r.FormValue("back"))
	sel := ids(r)
	if len(sel) == 0 {
		redirect(w, r, withNotice(back, "select"))
		return
	}
	if err := l.setDeleted(sel, time.Now()); err != nil {
		http.Error(w, "The models could not be moved to Recently deleted.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, withNotice(back, "deleted"))
}

func (a *app) restoreItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	r.ParseForm()
	if err := l.setDeleted(ids(r), time.Time{}); err != nil {
		http.Error(w, "The models could not be restored.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, "trash?m=restored")
}

func (a *app) purgeItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	r.ParseForm()
	if err := l.purge(ids(r)); err != nil {
		http.Error(w, "The models could not be deleted.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, "trash?m=purged")
}

func (a *app) rename(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.FormValue("id")
	if !idRE.MatchString(id) {
		redirect(w, r, "./")
		return
	}
	name := cleanFileName(r.FormValue("name"))
	if strings.TrimSpace(r.FormValue("name")) == "" {
		redirect(w, r, "view?id="+id+"&m=noname")
		return
	}
	if err := l.rename(id, name); err != nil {
		redirect(w, r, "./")
		return
	}
	redirect(w, r, "view?id="+id+"&m=renamed")
}

func (a *app) viewer(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.URL.Query().Get("id")
	it, found := l.cloneItem(id)
	if !found || it.Deleted != "" || !idRE.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	v := a.base(l, "viewer", r)
	v.Notice = notices[r.URL.Query().Get("m")]
	v.ID, v.Name, v.Kind = it.ID, it.Name, strings.ToUpper(it.Kind)
	v.FileSize = fmtSize(it.Size)
	v.Back = "view?id=" + it.ID
	l.mu.Lock()
	if f, ok := l.folders[it.Folder]; ok {
		v.Folder = f.Name
	}
	l.mu.Unlock()
	if it.Info != nil {
		v.Info = it.Info
		v.VolumeTxt = fmtVolume(it.Info.Volume)
		v.AreaTxt = fmtArea(it.Info.Area)
	}
	raw, _ := json.Marshal(it.Info)
	v.InfoJSON = string(raw)
	a.render(w, "page-viewer", v)
}

func fmtVolume(mm3 float64) string {
	return fmt.Sprintf("%.2f cm³", mm3/1000)
}

func fmtArea(mm2 float64) string {
	return fmt.Sprintf("%.1f cm²", mm2/100)
}

func (a *app) render(w http.ResponseWriter, name string, v view) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.ExecuteTemplate(w, name, v); err != nil {
		log.Printf("render %s: %v", name, err)
	}
}
