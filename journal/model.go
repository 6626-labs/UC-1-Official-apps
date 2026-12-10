package main

import (
	"sort"
	"strings"
	"time"
)

// Data is everything the journal keeps. It is sealed as one vault file, so
// entries, settings and their links are never readable on disk.
type Data struct {
	Version  int               `json:"version"`
	Settings Settings          `json:"settings"`
	Entries  map[string]*Entry `json:"entries"`
}

// Settings holds the journal's own lists and layouts.
type Settings struct {
	Name      string    `json:"name"`
	WaterGoal int       `json:"waterGoal"`
	Layouts   []Layout  `json:"layouts"`
	Default   string    `json:"default"`
	Weekdays  [7]string `json:"weekdays"` // layout per weekday, Sunday first; "" uses Default
	Moods     []Option  `json:"moods"`
	Weather   []Option  `json:"weather"`
	Habits    []Habit   `json:"habits"`
	Scales    []Scale   `json:"scales"`
	Prompts   []Prompt  `json:"prompts"`
}

// Option is one choice in a list: a mood or a weather symbol. Score (1 to 5)
// feeds the mood statistics; weather does not use it.
type Option struct {
	ID    string `json:"id"`
	Emoji string `json:"emoji"`
	Label string `json:"label"`
	Score int    `json:"score"`
}

// Habit is a yes-or-no thing to track each day.
type Habit struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Scale is a number between Min and Max, rated each day.
type Scale struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Min  int    `json:"min"`
	Max  int    `json:"max"`
}

// Prompt is a question shown under the Prompts block.
type Prompt struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

// Layout is the set and order of blocks shown for a day.
type Layout struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Blocks []Block `json:"blocks"`
}

// Block is one part of the daily page. Blocks that are off keep their data.
type Block struct {
	Kind string `json:"kind"`
	On   bool   `json:"on"`
}

// Entry is one day. Date is YYYY-MM-DD in the device's time zone.
type Entry struct {
	Date      string            `json:"date"`
	Layout    string            `json:"layout,omitempty"`
	Title     string            `json:"title,omitempty"`
	Mood      string            `json:"mood,omitempty"`
	Weather   string            `json:"weather,omitempty"`
	Energy    int               `json:"energy,omitempty"`
	Sleep     float64           `json:"sleep,omitempty"`
	Water     int               `json:"water,omitempty"`
	Scales    map[string]int    `json:"scales,omitempty"`
	Habits    map[string]bool   `json:"habits,omitempty"`
	Gratitude []string          `json:"gratitude,omitempty"`
	Highlight string            `json:"highlight,omitempty"`
	Prompts   map[string]string `json:"prompts,omitempty"`
	Body      string            `json:"body,omitempty"`
	Photos    []Photo           `json:"photos,omitempty"`
	Tags      []string          `json:"tags,omitempty"`
	Place     string            `json:"place,omitempty"`
	Star      bool              `json:"star,omitempty"`
	Updated   time.Time         `json:"updated"`
}

// Photo is a picture kept in its own sealed file, photos/<ID>.bin.
type Photo struct {
	ID      string    `json:"id"`
	Caption string    `json:"caption,omitempty"`
	Type    string    `json:"type"`
	Size    int       `json:"size"`
	Added   time.Time `json:"added"`
}

// Block kinds. A layout lists them in this order unless it is changed.
const (
	kTitle     = "title"
	kMood      = "mood"
	kWeather   = "weather"
	kEnergy    = "energy"
	kSleep     = "sleep"
	kWater     = "water"
	kScales    = "scales"
	kHabits    = "habits"
	kGratitude = "gratitude"
	kHighlight = "highlight"
	kPrompts   = "prompts"
	kBody      = "body"
	kPhotos    = "photos"
	kTags      = "tags"
	kPlace     = "place"
	kStar      = "star"
)

var blockKinds = []string{kTitle, kMood, kWeather, kEnergy, kSleep, kWater, kScales, kHabits,
	kGratitude, kHighlight, kPrompts, kBody, kPhotos, kTags, kPlace, kStar}

var blockInfo = map[string]struct{ Label, Help string }{
	kTitle:     {"Title", "A short name for the day."},
	kMood:      {"Mood", "How the day felt, from your mood list."},
	kWeather:   {"Weather", "The sky, from your weather list."},
	kEnergy:    {"Energy", "How much energy you had, 1 to 5."},
	kSleep:     {"Sleep", "Hours slept last night."},
	kWater:     {"Water", "Glasses of water today."},
	kScales:    {"Scales", "Numbers you rate each day, from your scales."},
	kHabits:    {"Habits", "Tick what you did today."},
	kGratitude: {"Gratitude", "Up to three things you are thankful for."},
	kHighlight: {"Highlight", "The best part of the day, in a line."},
	kPrompts:   {"Prompts", "Questions from your prompt list."},
	kBody:      {"Journal", "The free-writing page."},
	kPhotos:    {"Photos", "Pictures kept encrypted with the entry."},
	kTags:      {"Tags", "Comma-separated words to find the day later."},
	kPlace:     {"Place", "Where you were."},
	kStar:      {"Favourite day", "Mark a day to find it fast."},
}

// preset builds a layout with the blocks in on shown first, in that order,
// and every other block off.
func preset(id, name string, on ...string) Layout {
	set := map[string]bool{}
	for _, k := range on {
		set[k] = true
	}
	l := Layout{ID: id, Name: name}
	for _, k := range on {
		l.Blocks = append(l.Blocks, Block{Kind: k, On: true})
	}
	for _, k := range blockKinds {
		if !set[k] {
			l.Blocks = append(l.Blocks, Block{Kind: k})
		}
	}
	return l
}

// presets are the layouts a journal starts with. Each can be copied, changed
// and deleted (one layout always remains).
func presets() []Layout {
	return []Layout{
		preset("free", "Free writing", kTitle, kMood, kWeather, kBody, kPhotos, kTags, kPlace, kStar),
		preset("guided", "Guided prompts", kMood, kPrompts, kBody, kTags, kStar),
		preset("gratitude", "Gratitude and highlight", kMood, kGratitude, kHighlight, kBody, kTags),
		preset("tracker", "Daily tracker", kMood, kEnergy, kSleep, kWater, kHabits, kScales, kWeather, kTags),
		preset("photo", "Photo diary", kTitle, kPhotos, kMood, kBody, kPlace),
		preset("review", "Weekly review", kMood, kScales, kHabits, kHighlight, kPrompts, kBody, kStar),
		preset("everything", "Everything", blockKinds...),
	}
}

// defaultData is a new journal: the presets, a mood list, weather, a few
// habits, two scales and four prompts. Everything can be changed.
func defaultData() *Data {
	return &Data{
		Version: 1,
		Settings: Settings{
			Name:      "My journal",
			WaterGoal: 8,
			Layouts:   presets(),
			Default:   "free",
			Moods: []Option{
				{ID: "great", Emoji: "😄", Label: "Great", Score: 5},
				{ID: "good", Emoji: "🙂", Label: "Good", Score: 4},
				{ID: "okay", Emoji: "😐", Label: "Okay", Score: 3},
				{ID: "low", Emoji: "😔", Label: "Low", Score: 2},
				{ID: "rough", Emoji: "😣", Label: "Rough", Score: 1},
			},
			Weather: []Option{
				{ID: "sunny", Emoji: "☀️", Label: "Sunny"},
				{ID: "cloudy", Emoji: "⛅", Label: "Cloudy"},
				{ID: "rain", Emoji: "🌧️", Label: "Rain"},
				{ID: "snow", Emoji: "❄️", Label: "Snow"},
				{ID: "storm", Emoji: "⛈️", Label: "Storm"},
				{ID: "fog", Emoji: "🌫️", Label: "Fog"},
				{ID: "wind", Emoji: "💨", Label: "Windy"},
			},
			Habits: []Habit{{ID: "exercise", Name: "Exercise"}, {ID: "read", Name: "Read"}, {ID: "outside", Name: "Time outside"}},
			Scales: []Scale{{ID: "focus", Name: "Focus", Min: 1, Max: 10}, {ID: "calm", Name: "Calm", Min: 1, Max: 10}},
			Prompts: []Prompt{
				{ID: "different", Text: "What made today different?"},
				{ID: "remember", Text: "One thing I want to remember"},
				{ID: "drained", Text: "What took my energy?"},
				{ID: "looking", Text: "What am I looking forward to?"},
			},
		},
		Entries: map[string]*Entry{},
	}
}

// layout returns the layout with id, or false.
func (s *Settings) layout(id string) (Layout, bool) {
	for _, l := range s.Layouts {
		if l.ID == id {
			return l, true
		}
	}
	return Layout{}, false
}

// layoutFor picks the layout for a day: the entry's own choice when it still
// exists, else the weekday's layout, else the default, else the first.
func (s *Settings) layoutFor(day time.Time, chosen string) Layout {
	if l, ok := s.layout(chosen); ok && chosen != "" {
		return l
	}
	if l, ok := s.layout(s.Weekdays[day.Weekday()]); ok && s.Weekdays[day.Weekday()] != "" {
		return l
	}
	if l, ok := s.layout(s.Default); ok {
		return l
	}
	if len(s.Layouts) > 0 {
		return s.Layouts[0]
	}
	return preset("free", "Free writing", kBody)
}

// on reports whether the layout shows kind.
func (l Layout) on(kind string) bool {
	for _, b := range l.Blocks {
		if b.Kind == kind {
			return b.On
		}
	}
	return false
}

// Visible returns the blocks that are on, in order.
func (l Layout) Visible() []Block {
	var out []Block
	for _, b := range l.Blocks {
		if b.On {
			out = append(out, b)
		}
	}
	return out
}

// Words counts the words written in an entry, across every text field.
func (e *Entry) Words() int {
	n := len(strings.Fields(e.Title + " " + e.Body + " " + e.Highlight + " " + strings.Join(e.Gratitude, " ")))
	for _, p := range e.Prompts {
		n += len(strings.Fields(p))
	}
	return n
}

// Empty reports whether nothing is recorded for the day; such an entry is
// removed on save rather than kept as a blank page.
func (e *Entry) Empty() bool {
	return e.Title == "" && e.Mood == "" && e.Weather == "" && e.Energy == 0 && e.Sleep == 0 &&
		e.Water == 0 && len(e.Scales) == 0 && !anyTrue(e.Habits) && len(e.Gratitude) == 0 &&
		e.Highlight == "" && len(e.Prompts) == 0 && e.Body == "" && len(e.Photos) == 0 &&
		len(e.Tags) == 0 && e.Place == "" && !e.Star
}

func anyTrue(m map[string]bool) bool {
	for _, v := range m {
		if v {
			return true
		}
	}
	return false
}

// Stats summarises every entry for the statistics page.
type Stats struct {
	Entries    int
	Words      int
	AvgWords   int
	Photos     int
	Streak     int
	Longest    int
	Last30     int
	MoodAvg    float64
	HasMood    bool
	Moods      []Count
	Tags       []Count
	Habits     []HabitStat
	EnergyAvg  float64
	WaterAvg   float64
	SleepAvg   float64
	Favourites int
	WaterGoal  int
}

// Count is a labelled total, with its share of the biggest total for a bar.
type Count struct {
	Name  string
	Emoji string
	N     int
	Pct   int
}

// HabitStat is how often a habit was done in the last 30 days, and its
// current streak.
type HabitStat struct {
	Name   string
	Done   int
	Pct    int
	Streak int
}

// dayKey is the stored form of a date.
func dayKey(t time.Time) string { return t.Format("2006-01-02") }

// ComputeStats works out the statistics as of today.
func ComputeStats(d *Data, today time.Time) Stats {
	s := Stats{WaterGoal: d.Settings.WaterGoal}
	keys := make([]string, 0, len(d.Entries))
	for k := range d.Entries {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	moodN := map[string]int{}
	tagN := map[string]int{}
	var energy, water, sleep []float64
	var moodSum float64
	var moodCount int
	cut := dayKey(today.AddDate(0, 0, -29))
	for _, k := range keys {
		e := d.Entries[k]
		s.Entries++
		s.Words += e.Words()
		s.Photos += len(e.Photos)
		if e.Star {
			s.Favourites++
		}
		if e.Mood != "" {
			moodN[e.Mood]++
		}
		for _, t := range e.Tags {
			tagN[strings.ToLower(t)]++
		}
		if k >= cut {
			s.Last30++
			if sc, ok := moodScore(d.Settings.Moods, e.Mood); ok {
				moodSum += float64(sc)
				moodCount++
			}
			if e.Energy > 0 {
				energy = append(energy, float64(e.Energy))
			}
			if e.Water > 0 {
				water = append(water, float64(e.Water))
			}
			if e.Sleep > 0 {
				sleep = append(sleep, e.Sleep)
			}
		}
	}
	if s.Entries > 0 {
		s.AvgWords = s.Words / s.Entries
	}
	s.Streak, s.Longest = streaks(d.Entries, today, func(*Entry) bool { return true })
	if moodCount > 0 {
		s.MoodAvg = moodSum / float64(moodCount)
		s.HasMood = true
	}
	s.EnergyAvg = avg(energy)
	s.WaterAvg = avg(water)
	s.SleepAvg = avg(sleep)

	for _, o := range d.Settings.Moods {
		if n := moodN[o.ID]; n > 0 {
			s.Moods = append(s.Moods, Count{Name: o.Label, Emoji: o.Emoji, N: n})
		}
	}
	sort.SliceStable(s.Moods, func(i, j int) bool { return s.Moods[i].N > s.Moods[j].N })
	s.Moods = percent(s.Moods)

	for name, n := range tagN {
		s.Tags = append(s.Tags, Count{Name: name, N: n})
	}
	sort.Slice(s.Tags, func(i, j int) bool {
		if s.Tags[i].N != s.Tags[j].N {
			return s.Tags[i].N > s.Tags[j].N
		}
		return s.Tags[i].Name < s.Tags[j].Name
	})
	if len(s.Tags) > 12 {
		s.Tags = s.Tags[:12]
	}
	s.Tags = percent(s.Tags)

	for _, h := range d.Settings.Habits {
		hs := HabitStat{Name: h.Name}
		for _, k := range keys {
			if k >= cut && d.Entries[k].Habits[h.ID] {
				hs.Done++
			}
		}
		hs.Pct = hs.Done * 100 / 30
		hs.Streak, _ = streaks(d.Entries, today, func(e *Entry) bool { return e.Habits[h.ID] })
		s.Habits = append(s.Habits, hs)
	}
	return s
}

// streaks counts the run of days ending today (or yesterday, if today is not
// yet written) that match, and the longest run ever.
func streaks(entries map[string]*Entry, today time.Time, ok func(*Entry) bool) (current, longest int) {
	match := func(day time.Time) bool {
		e, found := entries[dayKey(day)]
		return found && ok(e)
	}
	day := today
	if !match(day) {
		day = day.AddDate(0, 0, -1)
	}
	for match(day) {
		current++
		day = day.AddDate(0, 0, -1)
	}
	// Longest run across all dates.
	keys := make([]string, 0, len(entries))
	for k, e := range entries {
		if ok(e) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	run := 0
	var prev time.Time
	for i, k := range keys {
		t, err := time.ParseInLocation("2006-01-02", k, time.Local)
		if err != nil {
			continue
		}
		if i > 0 && k == dayKey(prev.AddDate(0, 0, 1)) {
			run++
		} else {
			run = 1
		}
		if run > longest {
			longest = run
		}
		prev = t
	}
	return current, longest
}

func moodScore(opts []Option, id string) (int, bool) {
	for _, o := range opts {
		if o.ID == id && o.Score > 0 {
			return o.Score, true
		}
	}
	return 0, false
}

func avg(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	var sum float64
	for _, x := range v {
		sum += x
	}
	return sum / float64(len(v))
}

func percent(cs []Count) []Count {
	max := 0
	for _, c := range cs {
		if c.N > max {
			max = c.N
		}
	}
	for i := range cs {
		if max > 0 {
			cs[i].Pct = cs[i].N * 100 / max
		}
	}
	return cs
}
