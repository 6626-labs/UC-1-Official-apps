package main

import (
	"net/http"
	"sort"
	"strings"
	"time"
)

// blockView is one block of the daily page as drawn.
type blockView struct {
	Kind, Label, Help string
}

// dayView is the daily page.
type dayView struct {
	Date    string
	Heading string
	Prev    string
	Next    string
	Today   bool
	Exists  bool
	Entry   *Entry
	Layout  Layout
	Blocks  []blockView
	Words   int
	Saved   bool
}

// listRow is one entry on the entries page.
type listRow struct {
	Date    string
	Weekday string
	Long    string
	Emoji   string
	Mood    string
	Title   string
	Excerpt string
	Tags    []string
	Words   int
	Photos  int
	Star    bool
}

// listView is the entries page.
type listView struct {
	Rows    []listRow
	Query   string
	Mood    string
	Tag     string
	Star    bool
	Total   int
	Tags    []string
	Moods   []Option
	Filters bool
}

// calCell is one square of the month grid.
type calCell struct {
	Day   int
	Key   string
	Pad   bool
	Today bool
	Emoji string
	Score int
	Words int
	Star  bool
}

// calView is the calendar page.
type calView struct {
	Title string
	Prev  string
	Next  string
	Cells []calCell
	Days  int
	Count int
}

// dayHeading is "Wednesday 9 December 2026".
func dayHeading(t time.Time) string { return t.Format("Monday 2 January 2006") }

func (a *app) dayPage(w http.ResponseWriter, r *http.Request, key []byte) {
	day, ok := parseDay(r.URL.Query().Get("d"))
	if !ok {
		day = a.today()
	}
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	v := a.dayView(d, day)
	q := r.URL.Query()
	a.render(w, http.StatusOK, &page{Mode: "app", Tab: "today", Settings: &d.Settings, Day: v, Name: d.Settings.Name, Notice: dayNotices[q.Get("s")], Err: errText[q.Get("e")], Today: dayKey(a.today())})
}

var dayNotices = map[string]string{
	"saved":   "Saved.",
	"photo":   "Photo added.",
	"removed": "Photo removed.",
}

// dayView builds the page for one date from the stored entry (or a new one).
func (a *app) dayView(d *Data, day time.Time) *dayView {
	k := dayKey(day)
	e, exists := d.Entries[k]
	if !exists {
		e = &Entry{Date: k}
	}
	lay := d.Settings.layoutFor(day, e.Layout)
	v := &dayView{
		Date:    k,
		Heading: dayHeading(day),
		Prev:    dayKey(day.AddDate(0, 0, -1)),
		Next:    dayKey(day.AddDate(0, 0, 1)),
		Today:   k == dayKey(a.today()),
		Exists:  exists,
		Entry:   e,
		Layout:  lay,
		Words:   e.Words(),
	}
	for _, b := range lay.Visible() {
		info := blockInfo[b.Kind]
		v.Blocks = append(v.Blocks, blockView{Kind: b.Kind, Label: info.Label, Help: info.Help})
	}
	return v
}

// daySave stores the day form. Every submit button of the day form (save,
// add a photo, remove a photo) comes here first, so typing is never lost.
func (a *app) daySave(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseMultipart(w, r) {
		return
	}
	day, ok := parseDay(r.PostForm.Get("d"))
	if !ok {
		http.Error(w, "that date is not valid", http.StatusBadRequest)
		return
	}
	if err := a.saveDay(key, r, day, nil); err != nil {
		a.fail(w, err)
		return
	}
	redirect(w, r, "day?d="+dayKey(day)+"&s=saved")
}

// saveDay applies the submitted form to the entry for day, then runs extra
// (for photo actions) and removes the entry if nothing is left in it.
func (a *app) saveDay(key []byte, r *http.Request, day time.Time, extra func(e *Entry, d *Data) error) error {
	k := dayKey(day)
	return a.edit(key, func(d *Data) error {
		e, exists := d.Entries[k]
		if !exists {
			e = &Entry{Date: k}
		}
		chosen := e.Layout
		shown := r.PostForm.Get("was")
		lay, ok := d.Settings.layout(shown)
		if !ok {
			lay = d.Settings.layoutFor(day, chosen)
		}
		applyForm(e, &d.Settings, lay, r.PostForm)
		if want := r.PostForm.Get("layout"); want != "" {
			if _, ok := d.Settings.layout(want); ok {
				e.Layout = want
			}
		}
		e.Date = k
		if extra != nil {
			if err := extra(e, d); err != nil {
				return err
			}
		}
		e.Updated = a.now()
		if e.Empty() {
			delete(d.Entries, k)
		} else {
			d.Entries[k] = e
		}
		return nil
	})
}

// dayDeleteConfirm asks before a day is removed.
func (a *app) dayDeleteConfirm(w http.ResponseWriter, r *http.Request, key []byte) {
	day, ok := parseDay(r.URL.Query().Get("d"))
	if !ok {
		http.Error(w, "that date is not valid", http.StatusBadRequest)
		return
	}
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	a.render(w, http.StatusOK, &page{Mode: "app", Tab: "today", Settings: &d.Settings, Name: d.Settings.Name, Confirm: dayKey(day), ConfirmHeading: dayHeading(day)})
}

func (a *app) dayDelete(w http.ResponseWriter, r *http.Request, key []byte) {
	if !parseForm(w, r) {
		return
	}
	day, ok := parseDay(r.PostForm.Get("d"))
	if !ok {
		http.Error(w, "that date is not valid", http.StatusBadRequest)
		return
	}
	err := a.edit(key, func(d *Data) error {
		delete(d.Entries, dayKey(day))
		return nil
	})
	if err != nil {
		a.fail(w, err)
		return
	}
	redirect(w, r, "entries")
}

// entriesPage lists entries, newest first, with search and filters.
func (a *app) entriesPage(w http.ResponseWriter, r *http.Request, key []byte) {
	q := r.URL.Query()
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	v := listView{
		Query: strings.TrimSpace(q.Get("q")),
		Mood:  q.Get("mood"),
		Tag:   strings.ToLower(strings.TrimSpace(q.Get("tag"))),
		Star:  q.Get("star") == "1",
		Moods: d.Settings.Moods,
		Total: len(d.Entries),
	}
	tagSet := map[string]bool{}
	keys := make([]string, 0, len(d.Entries))
	for k, e := range d.Entries {
		keys = append(keys, k)
		for _, t := range e.Tags {
			tagSet[strings.ToLower(t)] = true
		}
	}
	for t := range tagSet {
		v.Tags = append(v.Tags, t)
	}
	sort.Strings(v.Tags)
	v.Filters = v.Query != "" || v.Mood != "" || v.Tag != "" || v.Star
	sort.Sort(sort.Reverse(sort.StringSlice(keys)))
	for _, k := range keys {
		e := d.Entries[k]
		if v.Mood != "" && e.Mood != v.Mood || v.Star && !e.Star || v.Tag != "" && !hasTag(e, v.Tag) {
			continue
		}
		if v.Query != "" && !matches(e, d, v.Query) {
			continue
		}
		day, _ := parseDay(k)
		row := listRow{
			Date: k, Weekday: day.Format("Mon"), Long: dayHeading(day), Title: e.Title,
			Excerpt: excerpt(e.Body), Tags: e.Tags, Words: e.Words(), Photos: len(e.Photos), Star: e.Star,
		}
		if o, ok := optionByID(d.Settings.Moods, e.Mood); ok {
			row.Emoji, row.Mood = o.Emoji, o.Label
		}
		v.Rows = append(v.Rows, row)
	}
	a.render(w, http.StatusOK, &page{Mode: "app", Tab: "entries", Settings: &d.Settings, Name: d.Settings.Name, List: &v, Today: dayKey(a.today())})
}

func optionByID(opts []Option, id string) (Option, bool) {
	for _, o := range opts {
		if o.ID == id && id != "" {
			return o, true
		}
	}
	return Option{}, false
}

func hasTag(e *Entry, tag string) bool {
	for _, t := range e.Tags {
		if strings.ToLower(t) == tag {
			return true
		}
	}
	return false
}

// matches reports whether every word of q appears in some text of the entry.
func matches(e *Entry, d *Data, q string) bool {
	text := strings.ToLower(strings.Join([]string{e.Title, e.Body, e.Highlight, e.Place,
		strings.Join(e.Gratitude, " "), strings.Join(e.Tags, " ")}, " "))
	for _, p := range e.Prompts {
		text += " " + strings.ToLower(p)
	}
	for _, w := range strings.Fields(strings.ToLower(q)) {
		if !strings.Contains(text, w) {
			return false
		}
	}
	return true
}

// excerpt is the first line of the body, cut to a short preview.
func excerpt(body string) string {
	line := strings.TrimSpace(strings.SplitN(body, "\n", 2)[0])
	if len([]rune(line)) > 140 {
		return string([]rune(line)[:140]) + "…"
	}
	return line
}

// calendarPage shows one month with each day's mood.
func (a *app) calendarPage(w http.ResponseWriter, r *http.Request, key []byte) {
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	now := a.today()
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.Local)
	if m, ok := parseMonth(r.URL.Query().Get("m")); ok {
		month = m
	}
	v := calView{
		Title: month.Format("January 2006"),
		Prev:  month.AddDate(0, -1, 0).Format("2006-01"),
		Next:  month.AddDate(0, 1, 0).Format("2006-01"),
		Days:  time.Date(month.Year(), month.Month()+1, 0, 0, 0, 0, 0, time.Local).Day(),
	}
	lead := (int(month.Weekday()) + 6) % 7
	for i := 0; i < lead; i++ {
		v.Cells = append(v.Cells, calCell{Pad: true})
	}
	for day := 1; day <= v.Days; day++ {
		t := time.Date(month.Year(), month.Month(), day, 0, 0, 0, 0, time.Local)
		c := calCell{Day: day, Key: dayKey(t), Today: dayKey(t) == dayKey(now)}
		if e, ok := d.Entries[c.Key]; ok {
			v.Count++
			c.Words = e.Words()
			c.Star = e.Star
			if o, ok := optionByID(d.Settings.Moods, e.Mood); ok {
				c.Emoji = o.Emoji
				c.Score = o.Score
			}
		}
		v.Cells = append(v.Cells, c)
	}
	a.render(w, http.StatusOK, &page{Mode: "app", Tab: "calendar", Settings: &d.Settings, Name: d.Settings.Name, Cal: &v, Today: dayKey(now)})
}

func parseMonth(s string) (time.Time, bool) {
	t, err := time.ParseInLocation("2006-01", s, time.Local)
	return t, err == nil
}

// statsPage shows totals, streaks, moods, tags and habits.
func (a *app) statsPage(w http.ResponseWriter, r *http.Request, key []byte) {
	d, err := a.read(key)
	if err != nil {
		a.fail(w, err)
		return
	}
	s := ComputeStats(d, a.today())
	a.render(w, http.StatusOK, &page{Mode: "app", Tab: "stats", Settings: &d.Settings, Name: d.Settings.Name, Stats: &s, Today: dayKey(a.today())})
}
