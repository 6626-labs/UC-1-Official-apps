package main

// finding is one piece of metadata the inspector found or the scrubber
// removed, shown to the user in plain words.
type finding struct {
	Group string // e.g. "Camera", "Location", "Document"
	Key   string
	Value string
	Risk  bool // identifies a person, place, device or software
}

type report struct {
	Kind     string // human file type
	Findings []finding
	Notes    []string // things the tool could not or did not change
}

func (r *report) add(group, key, value string, risk bool) {
	if value == "" {
		return
	}
	if len(value) > 300 {
		value = value[:300] + "…"
	}
	r.Findings = append(r.Findings, finding{Group: group, Key: key, Value: value, Risk: risk})
}

func (r *report) note(s string) { r.Notes = append(r.Notes, s) }
