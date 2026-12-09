package main

import (
	"html/template"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// notices are the short messages a redirect can ask for with ?m=.
var notices = map[string]string{
	"deleted":  "Moved to Recently deleted. They stay there for 30 days.",
	"restored": "Restored to the timeline.",
	"purged":   "Deleted for good.",
	"added":    "Added to the album.",
	"removed":  "Removed from the album.",
	"saved":    "Saved.",
	"select":   "Select photos first.",
}

type card struct {
	ID, Name, Meta string
	Thumb, Video   bool
	Fav, Preview   bool
	Deleted        string
	DaysLeft       int
}

type group struct {
	Label string
	Cards []card
}

type albumRef struct {
	ID, Name string
	Count    int
}

type itemView struct {
	ID, Name, Kind, Mime, Size, Taken, Camera, Caption, Tags, Albums string
	Fav, Preview, Video, Playable                                    bool
	Favourite                                                        bool
	Strippable                                                       bool
}

type view struct {
	Mode       string
	Q          string
	Back       string
	Groups     []group
	Cards      []card
	Albums     []albumRef
	Items      int
	Favs       int
	Trash      int
	Used, Free string
	UsedPct    int
	AlbumID    string
	AlbumName  string
	Notice     string
	Err        string
	Empty      string
	Item       *itemView
	Prev, Next string
	Pos, Total int
	Ids        []string
	Count      int
	Strip      bool
	Strippable bool
	Hint       string
	Style      template.CSS
}

// base fills the sidebar and the counts every page shows.
func (a *app) base(l *library, mode string, r *http.Request) view {
	v := view{Mode: mode, Back: "./", Style: web.Style}
	v.Notice = notices[r.URL.Query().Get("m")]
	for _, it := range l.items {
		if it.Deleted != "" {
			v.Trash++
			continue
		}
		v.Items++
		if it.Favourite {
			v.Favs++
		}
	}
	for _, al := range l.albums {
		v.Albums = append(v.Albums, albumRef{ID: al.ID, Name: al.Name, Count: len(al.Items)})
	}
	sort.Slice(v.Albums, func(i, j int) bool { return strings.ToLower(v.Albums[i].Name) < strings.ToLower(v.Albums[j].Name) })
	used, free, err := a.store.freeSpace()
	if err == nil {
		total := used + free
		if total > 0 {
			v.UsedPct = int(used * 100 / total)
		}
		v.Used = fmtSize(int64(used))
		v.Free = fmtSize(int64(free))
	}
	return v
}

func (a *app) cardOf(it *item) card {
	c := card{ID: it.ID, Name: it.Name, Thumb: it.Thumb, Video: it.Kind == "video", Fav: it.Favourite, Preview: it.Kind != "other"}
	c.Meta = fmtDay(it.Taken)
	if it.Deleted != "" {
		c.Deleted = it.Deleted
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

func (a *app) timeline(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	v := a.base(l, "timeline", r)
	v.Q = q
	v.Empty = "No photos here yet."
	if v.Items == 0 && q == "" {
		v.Mode = "empty"
		a.render(w, v)
		return
	}
	var cur string
	for _, it := range l.sortedItems(false) {
		if q != "" && !matches(l, it, q) {
			continue
		}
		v.Count++
		day := it.Taken
		if len(day) >= 10 {
			day = it.Taken[:10]
		}
		if len(v.Groups) == 0 || day != cur {
			v.Groups = append(v.Groups, group{Label: fmtDay(it.Taken)})
			cur = day
		}
		g := &v.Groups[len(v.Groups)-1]
		g.Cards = append(g.Cards, a.cardOf(it))
	}
	if q != "" && v.Count == 0 {
		v.Hint = "No photos match."
	}
	a.render(w, v)
}

// matches searches what a person can see: names, captions, tags, albums,
// camera and the date.
func matches(l *library, it *item, q string) bool {
	q = strings.ToLower(q)
	parts := []string{it.Name, it.Caption, it.Camera, it.Taken, strings.Join(it.Tags, " ")}
	for _, al := range l.albums {
		for _, id := range al.Items {
			if id == it.ID {
				parts = append(parts, al.Name)
			}
		}
	}
	if t, err := time.Parse("2006-01-02T15:04", it.Taken[:min(len(it.Taken), 16)]); err == nil {
		parts = append(parts, t.Format("January 2006"), t.Format("2 January 2006"))
	}
	return strings.Contains(strings.ToLower(strings.Join(parts, "\n")), q)
}

func (a *app) favourites(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	v := a.base(l, "favourites", r)
	v.Back = "favourites"
	v.Empty = "No favourites here yet."
	for _, it := range l.sortedItems(false) {
		if it.Favourite {
			v.Cards = append(v.Cards, a.cardOf(it))
		}
	}
	v.Count = len(v.Cards)
	a.render(w, v)
}

func (a *app) trash(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	v := a.base(l, "trash", r)
	v.Back = "trash"
	v.Empty = "Nothing here. Deleted photos stay here for 30 days."
	for _, it := range l.sortedItems(true) {
		v.Cards = append(v.Cards, a.cardOf(it))
	}
	v.Count = len(v.Cards)
	a.render(w, v)
}

func (a *app) albums(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("id") != "" {
		a.albumPage(w, r)
		return
	}
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	v := a.base(l, "albums", r)
	v.Empty = "No albums here yet."
	a.render(w, v)
}

func (a *app) albumPage(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.URL.Query().Get("id")
	al, ok := l.albums[id]
	if !ok {
		http.NotFound(w, r)
		return
	}
	v := a.base(l, "album", r)
	v.AlbumID = id
	v.AlbumName = al.Name
	v.Back = "albums?id=" + id
	v.Empty = "No photos in this album yet."
	for _, pid := range al.Items {
		if it, ok := l.items[pid]; ok && it.Deleted == "" {
			v.Cards = append(v.Cards, a.cardOf(it))
		}
	}
	v.Count = len(v.Cards)
	a.render(w, v)
}

func (a *app) newAlbum(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	a.render(w, a.base(l, "newalbum", r))
}

func (a *app) createAlbum(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	name := cleanText(r.FormValue("name"), maxName)
	if name == "" {
		v := a.base(l, "newalbum", r)
		v.Err = "Give the album a name."
		a.renderStatus(w, v, http.StatusBadRequest)
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	al := &album{ID: newID(), Name: name, Created: time.Now().UTC().Format(time.RFC3339)}
	if err := l.saveAlbum(al); err != nil {
		http.Error(w, "The album could not be saved.", http.StatusInternalServerError)
		return
	}
	l.albums[al.ID] = al
	redirect(w, r, "albums?id="+al.ID)
}

func (a *app) deleteAlbum(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.FormValue("album")
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, ok := l.albums[id]; ok && idRE.MatchString(id) {
		os.Remove(filepath.Join(l.dir, "albums", id+".json"))
		delete(l.albums, id)
	}
	redirect(w, r, "./albums")
}

// albumChange adds or removes photos from an album, without copying them.
func (a *app) albumChange(add bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		l, ok := a.libFor(w, r)
		if !ok {
			return
		}
		id := r.FormValue("album")
		l.mu.Lock()
		defer l.mu.Unlock()
		al, ok := l.albums[id]
		if !ok || !idRE.MatchString(id) {
			redirect(w, r, "./?m=select")
			return
		}
		ids := validIDs(l, allIDs(r), false)
		if len(ids) == 0 {
			redirect(w, r, "./?m=select")
			return
		}
		if add {
			have := map[string]bool{}
			for _, x := range al.Items {
				have[x] = true
			}
			for _, x := range ids {
				if !have[x] {
					al.Items = append(al.Items, x)
					have[x] = true
				}
			}
		} else {
			for _, x := range ids {
				al.Items = without(al.Items, x)
			}
		}
		if err := l.saveAlbum(al); err != nil {
			http.Error(w, "The album could not be saved.", http.StatusInternalServerError)
			return
		}
		m := "added"
		if !add {
			m = "removed"
		}
		redirect(w, r, safeBack(r.FormValue("back"))+"?m="+m)
	}
}

// validIDs keeps ids that name real items. Trashed items are kept only when
// asked for.
func validIDs(l *library, in []string, trashed bool) []string {
	var out []string
	seen := map[string]bool{}
	for _, id := range in {
		if !idRE.MatchString(id) || seen[id] {
			continue
		}
		it, ok := l.items[id]
		if !ok || (it.Deleted != "") != trashed {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

func (a *app) viewer(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.URL.Query().Get("id")
	it, ok := l.cloneItem(id)
	if !ok || it.Deleted != "" {
		http.NotFound(w, r)
		return
	}
	v := a.base(l, "viewer", r)
	v.Item = a.itemOf(l, &it)
	list := l.sortedItems(false)
	for i, x := range list {
		if x.ID == id {
			v.Pos = i + 1
			v.Total = len(list)
			if i > 0 {
				v.Prev = "view?id=" + list[i-1].ID
			}
			if i+1 < len(list) {
				v.Next = "view?id=" + list[i+1].ID
			}
			break
		}
	}
	a.render(w, v)
}

func (a *app) itemOf(l *library, it *item) *itemView {
	iv := &itemView{
		ID: it.ID, Name: it.Name, Kind: it.Kind, Size: fmtSize(it.Size),
		Taken: it.Taken, Camera: it.Camera, Caption: it.Caption,
		Tags: strings.Join(it.Tags, ", "), Favourite: it.Favourite,
		Video: it.Kind == "video", Playable: it.Mime != "",
		Strippable: it.Mime == "image/jpeg" || it.Mime == "image/png",
	}
	if t, err := time.Parse("2006-01-02T15:04", it.Taken[:min(len(it.Taken), 16)]); err == nil {
		iv.Taken = t.Format("2 January 2006, 15:04")
	}
	var names []string
	for _, al := range l.albums {
		for _, x := range al.Items {
			if x == it.ID {
				names = append(names, al.Name)
			}
		}
	}
	sort.Strings(names)
	iv.Albums = strings.Join(names, ", ")
	return iv
}

func (a *app) detailsPage(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	it, ok := l.cloneItem(r.URL.Query().Get("id"))
	if !ok || it.Deleted != "" {
		http.NotFound(w, r)
		return
	}
	v := a.base(l, "details", r)
	v.Item = a.itemOf(l, &it)
	a.render(w, v)
}

func (a *app) saveDetails(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	id := r.FormValue("id")
	l.mu.Lock()
	defer l.mu.Unlock()
	it, ok := l.items[id]
	if !ok || it.Deleted != "" {
		http.NotFound(w, r)
		return
	}
	it.Caption = cleanText(r.FormValue("caption"), maxCaption)
	it.Tags = cleanTags(r.FormValue("tags"))
	if err := l.save(it); err != nil {
		http.Error(w, "The details could not be saved.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, "view?id="+id+"&m=saved")
}

func (a *app) favourite(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, id := range validIDs(l, allIDs(r), false) {
		it := l.items[id]
		it.Favourite = !it.Favourite
		if err := l.save(it); err != nil {
			log.Printf("favourite: %v", err)
		}
	}
	redirect(w, r, safeBack(r.FormValue("back")))
}

// allIDs reads the ids from a form: one hidden field, or a selection.
func allIDs(r *http.Request) []string {
	r.ParseForm()
	ids := append([]string{}, r.Form["ids"]...)
	if id := r.FormValue("id"); id != "" {
		ids = append(ids, id)
	}
	return ids
}

func (a *app) deleteItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	ids := validIDs(l, allIDs(r), false)
	if len(ids) == 0 {
		redirect(w, r, safeBack(r.FormValue("back"))+"?m=select")
		return
	}
	if err := l.setDeleted(ids, time.Now()); err != nil {
		http.Error(w, "The photos could not be moved.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, safeBack(r.FormValue("back"))+"?m=deleted")
}

func (a *app) restoreItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	ids := validIDs(l, allIDs(r), true)
	if err := l.setDeleted(ids, time.Time{}); err != nil {
		http.Error(w, "The photos could not be restored.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, "./trash?m=restored")
}

func (a *app) purgeItems(w http.ResponseWriter, r *http.Request) {
	l, ok := a.libFor(w, r)
	if !ok {
		return
	}
	if err := l.purge(validIDs(l, allIDs(r), true)); err != nil {
		http.Error(w, "The photos could not be deleted.", http.StatusInternalServerError)
		return
	}
	redirect(w, r, "./trash?m=purged")
}

func (a *app) render(w http.ResponseWriter, v view) {
	a.renderStatus(w, v, http.StatusOK)
}

func (a *app) renderStatus(w http.ResponseWriter, v view, status int) {
	web.Headers(w, pageCSP)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := tmpl.ExecuteTemplate(w, "page-"+v.Mode, v); err != nil {
		log.Printf("render %s: %v", v.Mode, err)
	}
}
