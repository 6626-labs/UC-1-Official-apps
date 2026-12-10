package main

import (
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Field limits. They keep one entry small enough to save and load quickly.
const (
	maxTitle    = 200
	maxLine     = 300
	maxBody     = 200_000
	maxPrompt   = 4000
	maxTags     = 20
	maxTagLen   = 30
	maxPlace    = 120
	maxGratis   = 3
	maxListName = 40
)

// parseDay reads a YYYY-MM-DD date in the device's time zone.
func parseDay(s string) (time.Time, bool) {
	t, err := time.ParseInLocation("2006-01-02", s, time.Local)
	return t, err == nil
}

// clip shortens s to n characters, never cutting a character in half.
func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}

func atoi(s string) int {
	n, _ := strconv.Atoi(strings.TrimSpace(s))
	return n
}

func clampInt(n, lo, hi int) int {
	if n < lo {
		return lo
	}
	if n > hi {
		return hi
	}
	return n
}

// parseHours reads a sleep time such as 7.5, limited to 0 to 24 hours.
func parseHours(s string) float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(strings.ReplaceAll(s, ",", ".")), 64)
	if err != nil || v < 0 {
		return 0
	}
	if v > 24 {
		v = 24
	}
	return float64(int(v*2+0.5)) / 2
}

// knownID reports whether id is one of the options.
func knownID(id string, opts []Option) bool {
	for _, o := range opts {
		if o.ID == id {
			return true
		}
	}
	return false
}

// parseTags splits "work, #ideas,  family" into clean, unique tags.
func parseTags(s string) []string {
	var out []string
	seen := map[string]bool{}
	for _, part := range strings.Split(s, ",") {
		t := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(part), "#"))
		t = clip(strings.Join(strings.Fields(t), " "), maxTagLen)
		key := strings.ToLower(t)
		if t == "" || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, t)
		if len(out) == maxTags {
			break
		}
	}
	return out
}

// applyForm copies the fields of the blocks that the layout shows from a
// submitted day form into e. Blocks that are off keep what they had.
func applyForm(e *Entry, s *Settings, lay Layout, f url.Values) {
	get := func(name string) string { return f.Get(name) }
	if lay.on(kTitle) {
		e.Title = clip(strings.TrimSpace(get("title")), maxTitle)
	}
	if lay.on(kMood) {
		if id := get("mood"); id == "" || knownID(id, s.Moods) {
			e.Mood = id
		}
	}
	if lay.on(kWeather) {
		if id := get("weather"); id == "" || knownID(id, s.Weather) {
			e.Weather = id
		}
	}
	if lay.on(kEnergy) {
		e.Energy = clampInt(atoi(get("energy")), 0, 5)
	}
	if lay.on(kSleep) {
		e.Sleep = parseHours(get("sleep"))
	}
	if lay.on(kWater) {
		e.Water = clampInt(atoi(get("water")), 0, 50)
	}
	if lay.on(kScales) {
		e.Scales = map[string]int{}
		for _, sc := range s.Scales {
			raw := strings.TrimSpace(get("scale_" + sc.ID))
			if raw == "" {
				continue
			}
			v, err := strconv.Atoi(raw)
			if err == nil && v >= sc.Min && v <= sc.Max {
				e.Scales[sc.ID] = v
			}
		}
	}
	if lay.on(kHabits) {
		e.Habits = map[string]bool{}
		for _, h := range s.Habits {
			if get("habit_"+h.ID) == "1" {
				e.Habits[h.ID] = true
			}
		}
	}
	if lay.on(kGratitude) {
		var lines []string
		for _, line := range f["gratitude"] {
			if line = clip(strings.TrimSpace(line), maxLine); line != "" {
				lines = append(lines, line)
			}
			if len(lines) == maxGratis {
				break
			}
		}
		e.Gratitude = lines
	}
	if lay.on(kHighlight) {
		e.Highlight = clip(strings.TrimSpace(get("highlight")), maxLine)
	}
	if lay.on(kPrompts) {
		e.Prompts = map[string]string{}
		for _, p := range s.Prompts {
			if ans := strings.TrimSpace(clip(get("prompt_"+p.ID), maxPrompt)); ans != "" {
				e.Prompts[p.ID] = ans
			}
		}
	}
	if lay.on(kBody) {
		e.Body = strings.TrimRight(clip(strings.ReplaceAll(get("body"), "\r\n", "\n"), maxBody), " \t\r\n")
	}
	if lay.on(kTags) {
		e.Tags = parseTags(get("tags"))
	}
	if lay.on(kPlace) {
		e.Place = clip(strings.TrimSpace(get("place")), maxPlace)
	}
	if lay.on(kStar) {
		e.Star = get("star") == "1"
	}
}

// ScaleText is the scale's value as typed in a form, or blank when unset.
func (e *Entry) ScaleText(id string) string {
	if v, ok := e.Scales[id]; ok {
		return strconv.Itoa(v)
	}
	return ""
}

// GratLine is gratitude line i, or blank.
func (e *Entry) GratLine(i int) string {
	if i < len(e.Gratitude) {
		return e.Gratitude[i]
	}
	return ""
}

// SleepText is the sleep time as typed in a form, or blank when unset.
func (e *Entry) SleepText() string {
	if e.Sleep == 0 {
		return ""
	}
	return strconv.FormatFloat(e.Sleep, 'f', -1, 64)
}

// EnergyText is the energy level for a radio button value.
func (e *Entry) EnergyText() string {
	if e.Energy == 0 {
		return ""
	}
	return strconv.Itoa(e.Energy)
}

// WaterText is the glasses of water, or blank when unset.
func (e *Entry) WaterText() string {
	if e.Water == 0 {
		return ""
	}
	return strconv.Itoa(e.Water)
}
