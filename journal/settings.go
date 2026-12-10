package main

import (
	"archive/zip"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Settings tabs, in the order they appear.
var setTabs = []struct{ ID, Name string }{
	{"layouts", "Layouts"}, {"moods", "Moods"}, {"weather", "Weather"}, {"habits", "Habits"},
	{"scales", "Scales"}, {"prompts", "Prompts"}, {"journal", "Journal"}, {"security", "Security and backup"},
}

var settingsNotices = map[string]string{
	"saved":   "Saved.",
	"added":   "Added.",
	"deleted": "Deleted.",
	"default": "This layout is now the default.",
	"copied":  "Copied. The copy is at the end of the list.",
	"created": "New layout created.",
	"moved":   "Moved.",
}

// errText is the sentence shown for an error code a redirect carries.
var errText = map[string]string{
	"layout-blocks":   "Turn on at least one block for this layout.",
	"layout-last":     "A journal needs at least one layout. Copy one first, then delete this one.",
	"layout-name":     "Give the layout a name of up to 40 characters.",
	"item-required":   "Fill in every field for the new item. The emoji and label, or the name, are needed.",
	"item-limit":      "That list is full. Delete an item before adding another.",
	"item-scale":      "A scale needs a minimum below its maximum, between 0 and 100.",
	"item-invalid":    "Some values were not valid. Nothing was changed for them.",
	"journal-name":    "Give the journal a name of up to 40 characters.",
	"journal-water":   "The water goal must be between 1 and 30 glasses.",
	"pass-wrong":      "The current passphrase is not right.",
	"pass-mismatch":   "The two new passphrases do not match.",
	"pass-short":      "Use a new passphrase of at least 8 characters.",
	"erase-confirm":   "Type ERASE in capitals to erase the journal.",
	"restore-pass":    "Type the passphrase of the backup.",
	"restore-confirm": "Tick the box to confirm the restore.",
	"restore-bad":     "That file is not a journal backup, or it is damaged.",
	"restore-unlock":  "That passphrase does not open this backup.",
	"photo-type":      "Only JPEG, PNG, GIF or WebP pictures can be added.",
	"photo-big":       "A picture must be 10 MB or smaller.",
	"photo-limit":     "This entry already has 30 pictures. Remove one first.",
	"photo-missing":   "Choose a picture first.",
	"photo-failed":    "The picture could not be saved. Try again.",
	"date":            "That date is not valid.",
	"op":              "That action is not available.",
	"failed":          "Something went wrong. Nothing was changed. Try again.",
}

func (a *app) settingsPage(w http.ResponseWriter, r *http.Request, key []byte) {
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	q := r.URL.Query()
	tab := q.Get("tab")
	if !validTab(tab) {
		tab = "layouts"
	}
	a.render(w, http.StatusOK, &page{Mode: "app", Tab: "settings", SetTab: tab, Settings: &d.Settings, Name: d.Settings.Name,
		Notice: settingsNotices[q.Get("s")], Err: errText[q.Get("e")], Today: dayKey(a.today()), Tabs: setTabs})
}

func validTab(t string) bool {
	for _, tb := range setTabs {
		if tb.ID == t {
			return true
		}
	}
	return false
}

// back returns to a settings tab with a notice or an error code.
func back(w http.ResponseWriter, r *http.Request, tab, s, e string) {
	target := "settings?tab=" + url.QueryEscape(tab)
	if s != "" {
		target += "&s=" + s
	}
	if e != "" {
		target += "&e=" + e
	}
	redirect(w, r, target)
}

// ---- journal: name, water goal, default layout, weekday layouts ----------

func (a *app) settingsJournal(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseForm(w, r) {
		return
	}
	f := r.PostForm
	name := strings.TrimSpace(f.Get("name"))
	goal := atoi(f.Get("water"))
	if name == "" || len([]rune(name)) > maxListName {
		back(w, r, "journal", "", "journal-name")
		return
	}
	if goal < 1 || goal > 30 {
		back(w, r, "journal", "", "journal-water")
		return
	}
	err := a.edit(key, func(d *Data) error {
		s := &d.Settings
		s.Name = name
		s.WaterGoal = goal
		if _, ok := s.layout(f.Get("default")); ok {
			s.Default = f.Get("default")
		}
		for wd := 0; wd < 7; wd++ {
			id := f.Get("wd" + strconv.Itoa(wd))
			if _, ok := s.layout(id); ok {
				s.Weekdays[wd] = id
			} else {
				s.Weekdays[wd] = ""
			}
		}
		return nil
	})
	if err != nil {
		back(w, r, "journal", "", "failed")
		return
	}
	back(w, r, "journal", "saved", "")
}

// ---- layouts ---------------------------------------------------------------

// settingsLayout handles every button on the layouts tab. The form holds
// the layout's id, its block checkboxes and an op: save, default, copy,
// delete, up:N, down:N, or new (with a preset).
func (a *app) settingsLayout(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseForm(w, r) {
		return
	}
	f := r.PostForm
	op := f.Get("op")
	id := f.Get("id")
	errCode, notice := "", ""
	err := a.edit(key, func(d *Data) error {
		s := &d.Settings
		if op == "new" {
			src, ok := presetByID(f.Get("preset"))
			if !ok {
				src = presets()[0]
			}
			l := Layout{ID: web.NewID(), Name: strings.TrimSpace(f.Get("name")), Blocks: append([]Block(nil), src.Blocks...)}
			if l.Name == "" {
				l.Name = src.Name
			}
			if len([]rune(l.Name)) > maxListName {
				errCode = "layout-name"
				return errNoSave
			}
			s.Layouts = append(s.Layouts, l)
			notice = "created"
			return nil
		}
		idx := indexOfLayout(s.Layouts, id)
		if idx < 0 {
			errCode = "op"
			return errNoSave
		}
		l := &s.Layouts[idx]
		switch {
		case op == "delete":
			if len(s.Layouts) == 1 {
				errCode = "layout-last"
				return errNoSave
			}
			s.Layouts = append(s.Layouts[:idx], s.Layouts[idx+1:]...)
			if s.Default == id {
				s.Default = s.Layouts[0].ID
			}
			for wd := range s.Weekdays {
				if s.Weekdays[wd] == id {
					s.Weekdays[wd] = ""
				}
			}
			notice = "deleted"
			return nil
		case op == "copy":
			c := Layout{ID: web.NewID(), Name: l.Name + " copy", Blocks: append([]Block(nil), l.Blocks...)}
			s.Layouts = append(s.Layouts, c)
			notice = "copied"
			return nil
		case op == "default":
			s.Default = id
			notice = "default"
			return nil
		}
		// Every other op first saves the names and block choices shown.
		name := strings.TrimSpace(f.Get("name"))
		if name == "" || len([]rune(name)) > maxListName {
			errCode = "layout-name"
			return errNoSave
		}
		l.Name = name
		on := map[string]bool{}
		for _, k := range f["on"] {
			on[k] = true
		}
		for i := range l.Blocks {
			l.Blocks[i].On = on[l.Blocks[i].Kind]
		}
		if !anyOn(l.Blocks) {
			errCode = "layout-blocks"
			return errNoSave
		}
		switch {
		case strings.HasPrefix(op, "up:") || strings.HasPrefix(op, "down:"):
			i := atoi(op[strings.Index(op, ":")+1:])
			j := i - 1
			if strings.HasPrefix(op, "down:") {
				j = i + 1
			}
			if i >= 0 && i < len(l.Blocks) && j >= 0 && j < len(l.Blocks) {
				l.Blocks[i], l.Blocks[j] = l.Blocks[j], l.Blocks[i]
			}
			notice = "moved"
		default:
			notice = "saved"
		}
		return nil
	})
	if errors.Is(err, errNoSave) || errCode != "" {
		back(w, r, "layouts", "", errCode)
		return
	}
	if err != nil {
		back(w, r, "layouts", "", "failed")
		return
	}
	back(w, r, "layouts", notice, "")
}

var errNoSave = errors.New("nothing saved")

func presetByID(id string) (Layout, bool) {
	for _, p := range presets() {
		if p.ID == id {
			return p, true
		}
	}
	return Layout{}, false
}

func indexOfLayout(ls []Layout, id string) int {
	for i, l := range ls {
		if l.ID == id {
			return i
		}
	}
	return -1
}

func anyOn(bs []Block) bool {
	for _, b := range bs {
		if b.On {
			return true
		}
	}
	return false
}

// ---- moods, weather, habits, scales, prompts -------------------------------

// settingsItems handles the lists. The form holds list=<name>, op=save,
// add, del:<id>, up:<id> or down:<id>, and one field group per item.
func (a *app) settingsItems(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseForm(w, r) {
		return
	}
	f := r.PostForm
	list, op := f.Get("list"), f.Get("op")
	tab := list
	errCode := ""
	err := a.edit(key, func(d *Data) error {
		var err error
		switch list {
		case "moods", "weather":
			opts := d.Settings.Moods
			if list == "weather" {
				opts = d.Settings.Weather
			}
			opts, errCode, err = editOptions(opts, f, op, list == "moods")
			if list == "moods" {
				d.Settings.Moods = opts
			} else {
				d.Settings.Weather = opts
			}
		case "habits":
			d.Settings.Habits, errCode, err = editHabits(d.Settings.Habits, f, op)
		case "scales":
			d.Settings.Scales, errCode, err = editScales(d.Settings.Scales, f, op)
		case "prompts":
			d.Settings.Prompts, errCode, err = editPrompts(d.Settings.Prompts, f, op)
		default:
			return errNoSave
		}
		return err
	})
	if errors.Is(err, errNoSave) || errCode != "" {
		if errCode == "" {
			errCode = "op"
		}
		back(w, r, tab, "", errCode)
		return
	}
	if err != nil {
		back(w, r, tab, "", "failed")
		return
	}
	s := "saved"
	if op == "add" {
		s = "added"
	} else if strings.HasPrefix(op, "del:") {
		s = "deleted"
	} else if strings.HasPrefix(op, "up:") || strings.HasPrefix(op, "down:") {
		s = "moved"
	}
	back(w, r, tab, s, "")
}

// newID makes an id for a new list item.
func newID() string { return web.NewID()[:12] }

// rowOp applies the op of a list form: the rows that are present in the
// form are saved first, then a move, a delete or an add happens. Rows that
// are not in the form (the add form) are left alone.
func rowOp(n int, id func(i int) string, op string) (from, to int, del bool) {
	for i := 0; i < n; i++ {
		if op == "up:"+id(i) && i > 0 {
			return i, i - 1, false
		}
		if op == "down:"+id(i) && i < n-1 {
			return i, i + 1, false
		}
		if op == "del:"+id(i) {
			return i, -1, true
		}
	}
	return -1, -1, false
}

func editOptions(opts []Option, f url.Values, op string, scored bool) ([]Option, string, error) {
	const limit = 15
	for i := range opts {
		id := opts[i].ID
		if _, ok := f["label_"+id]; !ok {
			continue
		}
		emoji := strings.TrimSpace(f.Get("emoji_" + id))
		label := strings.TrimSpace(f.Get("label_" + id))
		if emoji == "" || label == "" {
			return opts, "item-required", errNoSave
		}
		opts[i].Emoji, opts[i].Label = clip(emoji, 16), clip(label, maxListName)
		if scored {
			opts[i].Score = clampInt(atoi(f.Get("score_"+id)), 1, 5)
		}
	}
	if op == "add" {
		emoji := strings.TrimSpace(f.Get("emoji_new"))
		label := strings.TrimSpace(f.Get("label_new"))
		if emoji == "" || label == "" {
			return opts, "item-required", errNoSave
		}
		if len(opts) >= limit {
			return opts, "item-limit", errNoSave
		}
		score := 0
		if scored {
			score = clampInt(atoi(f.Get("score_new")), 1, 5)
		}
		return append(opts, Option{ID: newID(), Emoji: clip(emoji, 16), Label: clip(label, maxListName), Score: score}), "", nil
	}
	from, to, del := rowOp(len(opts), func(i int) string { return opts[i].ID }, op)
	switch {
	case del:
		return append(opts[:from], opts[from+1:]...), "", nil
	case to >= 0:
		opts[from], opts[to] = opts[to], opts[from]
	}
	return opts, "", nil
}

func editHabits(hs []Habit, f url.Values, op string) ([]Habit, string, error) {
	for i := range hs {
		if _, ok := f["name_"+hs[i].ID]; !ok {
			continue
		}
		name := strings.TrimSpace(f.Get("name_" + hs[i].ID))
		if name == "" {
			return hs, "item-required", errNoSave
		}
		hs[i].Name = clip(name, maxListName)
	}
	if op == "add" {
		name := strings.TrimSpace(f.Get("name_new"))
		if name == "" {
			return hs, "item-required", errNoSave
		}
		if len(hs) >= 30 {
			return hs, "item-limit", errNoSave
		}
		return append(hs, Habit{ID: newID(), Name: clip(name, maxListName)}), "", nil
	}
	from, to, del := rowOp(len(hs), func(i int) string { return hs[i].ID }, op)
	switch {
	case del:
		return append(hs[:from], hs[from+1:]...), "", nil
	case to >= 0:
		hs[from], hs[to] = hs[to], hs[from]
	}
	return hs, "", nil
}

func scaleError(lo, hi int) bool { return lo < 0 || hi > 100 || lo >= hi }

func editScales(ss []Scale, f url.Values, op string) ([]Scale, string, error) {
	for i := range ss {
		if _, ok := f["name_"+ss[i].ID]; !ok {
			continue
		}
		name := strings.TrimSpace(f.Get("name_" + ss[i].ID))
		lo, hi := atoi(f.Get("min_"+ss[i].ID)), atoi(f.Get("max_"+ss[i].ID))
		if name == "" {
			return ss, "item-required", errNoSave
		}
		if scaleError(lo, hi) {
			return ss, "item-scale", errNoSave
		}
		ss[i].Name, ss[i].Min, ss[i].Max = clip(name, maxListName), lo, hi
	}
	if op == "add" {
		name := strings.TrimSpace(f.Get("name_new"))
		lo, hi := atoi(f.Get("min_new")), atoi(f.Get("max_new"))
		if name == "" {
			return ss, "item-required", errNoSave
		}
		if scaleError(lo, hi) {
			return ss, "item-scale", errNoSave
		}
		if len(ss) >= 10 {
			return ss, "item-limit", errNoSave
		}
		return append(ss, Scale{ID: newID(), Name: clip(name, maxListName), Min: lo, Max: hi}), "", nil
	}
	from, to, del := rowOp(len(ss), func(i int) string { return ss[i].ID }, op)
	switch {
	case del:
		return append(ss[:from], ss[from+1:]...), "", nil
	case to >= 0:
		ss[from], ss[to] = ss[to], ss[from]
	}
	return ss, "", nil
}

func editPrompts(ps []Prompt, f url.Values, op string) ([]Prompt, string, error) {
	for i := range ps {
		if _, ok := f["text_"+ps[i].ID]; !ok {
			continue
		}
		text := strings.TrimSpace(f.Get("text_" + ps[i].ID))
		if text == "" {
			return ps, "item-required", errNoSave
		}
		ps[i].Text = clip(text, 200)
	}
	if op == "add" {
		text := strings.TrimSpace(f.Get("text_new"))
		if text == "" {
			return ps, "item-required", errNoSave
		}
		if len(ps) >= 15 {
			return ps, "item-limit", errNoSave
		}
		return append(ps, Prompt{ID: newID(), Text: clip(text, 200)}), "", nil
	}
	from, to, del := rowOp(len(ps), func(i int) string { return ps[i].ID }, op)
	switch {
	case del:
		return append(ps[:from], ps[from+1:]...), "", nil
	case to >= 0:
		ps[from], ps[to] = ps[to], ps[from]
	}
	return ps, "", nil
}

// ---- security: passphrase, erase, restore ----------------------------------

// changePassphrase re-seals the journal and every photo with a key derived
// from the new passphrase, then locks everything. The old passphrase is
// checked first.
func (a *app) changePassphrase(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseForm(w, r) {
		return
	}
	f := r.PostForm
	a.kdf.Lock()
	defer a.kdf.Unlock()
	defer debugFree()
	if _, err := a.store.Unlock(f.Get("current")); err != nil {
		back(w, r, "security", "", "pass-wrong")
		return
	}
	if f.Get("new") != f.Get("confirm") {
		back(w, r, "security", "", "pass-mismatch")
		return
	}
	if len(f.Get("new")) < 8 {
		back(w, r, "security", "", "pass-short")
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	d, err := loadData(a.store, key)
	if err != nil {
		back(w, r, "security", "", "failed")
		return
	}
	stage := vault.Store{Path: filepath.Join(a.dir, "vault.new")}
	newKey, err := stage.Create(f.Get("new"), d)
	if err != nil {
		_ = stage.Erase()
		back(w, r, "security", "", "failed")
		return
	}
	defer vault.Zero(newKey)
	for _, e := range d.Entries {
		for _, p := range e.Photos {
			path := a.photoPath(p.ID)
			raw, err := os.ReadFile(path)
			if err != nil {
				back(w, r, "security", "", "failed")
				return
			}
			plain, err := vault.OpenBlob(key, raw)
			if err != nil {
				back(w, r, "security", "", "failed")
				return
			}
			sealed, err := vault.SealBlob(newKey, plain)
			vault.Zero(plain)
			if err != nil || web.AtomicWrite(path, sealed, 0o600) != nil {
				back(w, r, "security", "", "failed")
				return
			}
		}
	}
	if err := os.Rename(stage.Path, a.store.Path); err != nil {
		back(w, r, "security", "", "failed")
		return
	}
	a.endAll()
	redirect(w, r, "./?m=changed")
}

// eraseSettings erases the whole journal from the settings page.
func (a *app) eraseSettings(w http.ResponseWriter, r *http.Request, _ []byte) {
	if !parseForm(w, r) {
		return
	}
	if r.PostForm.Get("confirm") != "ERASE" {
		back(w, r, "security", "", "erase-confirm")
		return
	}
	if err := a.erase(); err != nil {
		back(w, r, "security", "", "failed")
		return
	}
	redirect(w, r, "./?m=erased")
}

var (
	photoName   = regexp.MustCompile(`^photos/[A-Za-z0-9_-]{8,64}\.bin$`)
	maxRestore  = int64(2 << 30)
	maxPhotoRaw = int64(20 << 20)
)

// restoreBackup replaces the journal with an encrypted backup made by
// exportBackup. The backup needs its own passphrase.
func (a *app) restoreBackup(w http.ResponseWriter, r *http.Request, key []byte) {
	r.Body = http.MaxBytesReader(w, r.Body, maxRestore)
	mr, err := r.MultipartReader()
	if err != nil {
		back(w, r, "security", "", "restore-bad")
		return
	}
	var pass, confirm string
	incoming := filepath.Join(a.dir, restoreZip)
	defer os.Remove(incoming)
	gotFile := false
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			back(w, r, "security", "", "restore-bad")
			return
		}
		switch part.FormName() {
		case "passphrase":
			b, _ := io.ReadAll(io.LimitReader(part, 1024))
			pass = string(b)
		case "confirm":
			b, _ := io.ReadAll(io.LimitReader(part, 16))
			confirm = string(b)
		case "backup":
			if pass == "" {
				back(w, r, "security", "", "restore-pass")
				return
			}
			if confirm != "yes" {
				back(w, r, "security", "", "restore-confirm")
				return
			}
			f, err := os.OpenFile(incoming, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
			if err != nil {
				back(w, r, "security", "", "failed")
				return
			}
			_, err = io.Copy(f, part)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				back(w, r, "security", "", "restore-bad")
				return
			}
			gotFile = true
		}
	}
	if !gotFile {
		back(w, r, "security", "", "restore-bad")
		return
	}
	if pass == "" {
		back(w, r, "security", "", "restore-pass")
		return
	}
	if err := a.restoreFrom(incoming, pass); err != nil {
		back(w, r, "security", "", err.Error())
		return
	}
	a.endAll()
	redirect(w, r, "./?m=restored")
}

// restoreFrom unpacks a backup into a staging folder, checks that its
// passphrase opens it, then swaps it in for the current journal.
func (a *app) restoreFrom(zipPath, pass string) error {
	stage := filepath.Join(a.dir, restoreDir)
	_ = os.RemoveAll(stage)
	if err := os.MkdirAll(filepath.Join(stage, photosDir), 0o700); err != nil {
		return errors.New("failed")
	}
	defer os.RemoveAll(stage)
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return errors.New("restore-bad")
	}
	defer zr.Close()
	hasVault := false
	for _, f := range zr.File {
		switch {
		case f.Name == vaultFile:
			if err := unzipTo(f, filepath.Join(stage, vaultFile), maxPhotoRaw); err != nil {
				return errors.New("restore-bad")
			}
			hasVault = true
		case photoName.MatchString(f.Name):
			if err := unzipTo(f, filepath.Join(stage, f.Name), maxPhotoRaw); err != nil {
				return errors.New("restore-bad")
			}
		}
	}
	if !hasVault {
		return errors.New("restore-bad")
	}
	restored := vault.Store{Path: filepath.Join(stage, vaultFile)}
	key, err := restored.Unlock(pass)
	if err != nil {
		if errors.Is(err, vault.ErrWrongPassphrase) {
			return errors.New("restore-unlock")
		}
		return errors.New("restore-bad")
	}
	defer vault.Zero(key)
	if err := restored.Load(key, &Data{}); err != nil {
		return errors.New("restore-bad")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := os.RemoveAll(filepath.Join(a.dir, photosDir)); err != nil {
		return errors.New("failed")
	}
	if err := os.Rename(filepath.Join(stage, photosDir), filepath.Join(a.dir, photosDir)); err != nil {
		return errors.New("failed")
	}
	if err := os.Rename(filepath.Join(stage, vaultFile), a.store.Path); err != nil {
		return errors.New("failed")
	}
	return nil
}

func unzipTo(f *zip.File, dst string, limit int64) error {
	rc, err := f.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	n, err := io.Copy(out, io.LimitReader(rc, limit+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && n > limit {
		err = errors.New("too large")
	}
	return err
}

// fail answers a server error with a sentence and logs the detail.
func (a *app) fail(w http.ResponseWriter, err error) {
	if err != nil {
		log.Printf("journal: %v", err)
	}
	http.Error(w, "Something went wrong. Nothing was changed. Try again.", http.StatusInternalServerError)
}
