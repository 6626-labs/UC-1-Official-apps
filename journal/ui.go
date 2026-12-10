package main

import (
	"html/template"
	"log"
	"net/http"
	"strings"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// page is everything a template may show. Mode is setup, unlock or app.
type page struct {
	Mode           string
	Tab            string
	SetTab         string
	Tabs           []struct{ ID, Name string }
	Presets        []Layout
	Name           string
	Settings       *Settings
	Day            *dayView
	List           *listView
	Cal            *calView
	Stats          *Stats
	Today          string
	Err            string
	Notice         string
	Confirm        string
	ConfirmHeading string
}

func (*page) Style() template.CSS { return web.Style }

// Extra is the journal's own stylesheet. It uses only the shared tokens.
func (*page) Extra() template.CSS { return template.CSS(journalCSS) }

func (a *app) render(w http.ResponseWriter, status int, p *page) {
	if p.Name == "" {
		p.Name = "Journal"
	}
	if p.Mode == "app" && p.Settings != nil && p.Settings.Name != "" {
		p.Name = p.Settings.Name
	}
	if p.Tab == "settings" && p.SetTab == "layouts" {
		p.Presets = presets()
	}
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := tmpl.ExecuteTemplate(w, p.Mode, p); err != nil {
		log.Printf("render: %v", err)
	}
}

// blockLabel and blockHelp describe a block kind for the layout editor.
func blockLabel(kind string) string { return blockInfo[kind].Label }
func blockHelp(kind string) string  { return blockInfo[kind].Help }

// joinTags writes tags as they are typed in the tag field.
func joinTags(tags []string) string { return strings.Join(tags, ", ") }

// ints lists the numbers 0 to n for select boxes.
func ints(lo, hi int) []int {
	var out []int
	for i := lo; i <= hi; i++ {
		out = append(out, i)
	}
	return out
}

var tmpl = template.Must(template.New("journal").Funcs(web.Funcs()).Funcs(template.FuncMap{
	"blockLabel": blockLabel,
	"blockHelp":  blockHelp,
	"join":       joinTags,
	"ints":       ints,
	"blockKinds": func() []string { return blockKinds },
	"weekdays": func() []string {
		return []string{"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"}
	},
}).Parse(templates))

const templates = `
{{define "head"}}<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>{{.Name}}</title>
<style>{{.Style}}</style>
<style>{{.Extra}}</style>
</head>
<body>{{end}}

{{define "setup"}}{{template "head" .}}
{{bar "Journal" "./"}}{{barEnd}}
<main class="wrap">
  <section class="card uc-gate">
    <p class="muted">Your journal is encrypted on this UC-1 with a passphrase. Nothing can be read without it, and it cannot be recovered, so keep it somewhere safe.</p>
    {{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
    <form method="post" action="setup">
      <label for="p1">Passphrase</label>
      <input id="p1" type="password" name="passphrase" minlength="8" autocomplete="new-password" required autofocus>
      <label for="p2">Repeat passphrase</label>
      <input id="p2" type="password" name="confirm" minlength="8" autocomplete="new-password" required>
      <p class="muted small">At least 8 characters. A few random words are easy to type and hard to guess.</p>
      <div class="actions"><button type="submit">Create journal</button></div>
    </form>
  </section>
</main>
</body>
</html>{{end}}

{{define "unlock"}}{{template "head" .}}
{{bar "Journal" "./"}}{{barEnd}}
<main class="wrap">
  <section class="card uc-gate">
    <p class="muted">Type the passphrase to open your journal on this UC-1.</p>
    {{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}
    {{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
    <form method="post" action="unlock">
      <label for="p">Passphrase</label>
      <input id="p" type="password" name="passphrase" autocomplete="current-password" required autofocus>
      <div class="actions"><button type="submit">Unlock</button></div>
    </form>
    <details class="forgot">
      <summary class="small">Forgot the passphrase?</summary>
      <p class="muted small">Nothing in the journal can be read without it. You can erase the journal and start again, or restore a backup after setting up a new one.</p>
      <form method="post" action="erase">
        <label for="c">Type ERASE to delete every entry and photo</label>
        <input id="c" name="confirm" autocomplete="off" required>
        <div class="actions"><button class="danger" type="submit">Erase journal</button></div>
      </form>
    </details>
  </section>
  <p class="muted small gate-foot">Saved on this UC-1. Nothing leaves it unless you export it.</p>
</main>
</body>
</html>{{end}}

{{define "app"}}{{template "head" .}}
{{bar .Name "./"}}<form method="post" action="lock" class="barform"><button type="submit" class="quiet">Lock</button></form>{{barEnd}}
<div class="uc-shell">
  <nav class="uc-side" aria-label="Journal">
    <a href="day?d={{.Today}}"{{if eq .Tab "today"}} class="on" aria-current="page"{{end}}>Today</a>
    <a href="entries"{{if eq .Tab "entries"}} class="on" aria-current="page"{{end}}>Entries</a>
    <a href="calendar"{{if eq .Tab "calendar"}} class="on" aria-current="page"{{end}}>Calendar</a>
    <a href="stats"{{if eq .Tab "stats"}} class="on" aria-current="page"{{end}}>Statistics</a>
    <h2>Setup</h2>
    <a href="settings"{{if eq .Tab "settings"}} class="on" aria-current="page"{{end}}>Settings</a>
    <p class="end small muted sidefoot">Encrypted on this UC-1.</p>
  </nav>
  <div class="uc-main">
    {{if eq .Tab "today"}}{{template "today" .}}{{end}}
    {{if eq .Tab "entries"}}{{template "entries" .}}{{end}}
    {{if eq .Tab "calendar"}}{{template "calendar" .}}{{end}}
    {{if eq .Tab "stats"}}{{template "stats" .}}{{end}}
    {{if eq .Tab "settings"}}{{template "settings" .}}{{end}}
  </div>
</div>
</body>
</html>{{end}}

{{define "today"}}
{{if .Confirm}}
<main class="wrap">
  <section class="card">
    <h2>Delete the entry for {{.ConfirmHeading}}?</h2>
    <p>Its text, moods and photos are deleted. This cannot be undone.</p>
    <form method="post" action="day/delete">
      <input type="hidden" name="d" value="{{.Confirm}}">
      <div class="actions"><button class="danger" type="submit">Delete entry</button><a class="button quiet" href="day?d={{.Confirm}}">Cancel</a></div>
    </form>
  </section>
</main>
{{else}}
{{with .Day}}
{{$e := .Entry}}{{$s := $.Settings}}
<div class="uc-tool">
  <div class="datenav">
    <a class="button quiet" href="day?d={{.Prev}}">‹ Previous</a>
    <span class="datename">{{.Heading}}{{if .Today}} · today{{end}}</span>
    <a class="button quiet" href="day?d={{.Next}}">Next ›</a>
  </div>
  <div class="r">
    <form method="get" action="day" class="jump">
      <input type="date" name="d" value="{{.Date}}" aria-label="Go to a date">
      <button type="submit" class="quiet">Go</button>
    </form>
    <button type="submit" form="dayform">Save entry</button>
  </div>
</div>
<main class="wrap">
  {{if $.Err}}<p class="err" role="alert">{{$.Err}}</p>{{end}}
  {{if $.Notice}}<p class="ok" role="status">{{$.Notice}}</p>{{end}}
  <form id="dayform" method="post" action="day" enctype="multipart/form-data">
    <button type="submit" class="sr-only" tabindex="-1" aria-hidden="true">Save entry</button>
    <input type="hidden" name="d" value="{{.Date}}">
    <input type="hidden" name="was" value="{{.Layout.ID}}">

    <section class="card blk">
      <div class="blkhead"><span class="lbl">Layout</span><span class="muted small">{{.Layout.Name}}. Choose another layout for this day, then save.</span></div>
      <label class="inlinesel" for="layout">Use layout
        <select id="layout" name="layout">{{range $s.Layouts}}<option value="{{.ID}}"{{if eq .ID $.Day.Layout.ID}} selected{{end}}>{{.Name}}</option>{{end}}</select>
      </label>
    </section>

    {{range .Blocks}}
    <section class="card blk" aria-label="{{.Label}}">
      <div class="blkhead"><span class="lbl">{{.Label}}</span><span class="muted small">{{.Help}}</span></div>

      {{if eq .Kind "title"}}
        <input name="title" value="{{$e.Title}}" maxlength="200" placeholder="Give the day a name" aria-label="Title">

      {{else if eq .Kind "mood"}}
        <div class="pickrow">
          <label class="pick"><input type="radio" name="mood" value=""{{if eq $e.Mood ""}} checked{{end}}><span>None</span></label>
          {{range $s.Moods}}<label class="pick big"><input type="radio" name="mood" value="{{.ID}}"{{if eq .ID $e.Mood}} checked{{end}}><span><span class="emo" aria-hidden="true">{{.Emoji}}</span>{{.Label}}</span></label>{{end}}
        </div>

      {{else if eq .Kind "weather"}}
        <div class="pickrow">
          <label class="pick"><input type="radio" name="weather" value=""{{if eq $e.Weather ""}} checked{{end}}><span>None</span></label>
          {{range $s.Weather}}<label class="pick"><input type="radio" name="weather" value="{{.ID}}"{{if eq .ID $e.Weather}} checked{{end}}><span><span class="emo" aria-hidden="true">{{.Emoji}}</span>{{.Label}}</span></label>{{end}}
        </div>

      {{else if eq .Kind "energy"}}
        <div class="pickrow">
          <label class="pick"><input type="radio" name="energy" value=""{{if eq $e.Energy 0}} checked{{end}}><span>None</span></label>
          <label class="pick"><input type="radio" name="energy" value="1"{{if eq $e.Energy 1}} checked{{end}}><span>1 · Empty</span></label>
          <label class="pick"><input type="radio" name="energy" value="2"{{if eq $e.Energy 2}} checked{{end}}><span>2 · Low</span></label>
          <label class="pick"><input type="radio" name="energy" value="3"{{if eq $e.Energy 3}} checked{{end}}><span>3 · Steady</span></label>
          <label class="pick"><input type="radio" name="energy" value="4"{{if eq $e.Energy 4}} checked{{end}}><span>4 · Good</span></label>
          <label class="pick"><input type="radio" name="energy" value="5"{{if eq $e.Energy 5}} checked{{end}}><span>5 · Full</span></label>
        </div>

      {{else if eq .Kind "sleep"}}
        <div class="inlinefield">
          <input type="number" name="sleep" min="0" max="24" step="0.5" value="{{$e.SleepText}}" aria-label="Hours of sleep">
          <span class="muted">hours last night</span>
        </div>

      {{else if eq .Kind "water"}}
        <div class="inlinefield">
          <input type="number" name="water" min="0" max="50" value="{{$e.WaterText}}" aria-label="Glasses of water">
          <span class="muted">glasses of {{$s.WaterGoal}}</span>
        </div>

      {{else if eq .Kind "scales"}}
        {{range $s.Scales}}
        <label class="scalefield">
          <span>{{.Name}} <span class="muted small">{{.Min}} to {{.Max}}</span></span>
          <input type="number" name="scale_{{.ID}}" min="{{.Min}}" max="{{.Max}}" value="{{$e.ScaleText .ID}}">
        </label>
        {{else}}<p class="muted small">No scales yet. Add some in Settings.</p>{{end}}

      {{else if eq .Kind "habits"}}
        <div class="pickrow">
          {{range $s.Habits}}<label class="pick"><input type="checkbox" name="habit_{{.ID}}" value="1"{{if index $e.Habits .ID}} checked{{end}}><span>{{.Name}}</span></label>{{else}}<p class="muted small">No habits yet. Add some in Settings.</p>{{end}}
        </div>

      {{else if eq .Kind "gratitude"}}
        <input name="gratitude" value="{{$e.GratLine 0}}" maxlength="300" placeholder="First thing" aria-label="Gratitude 1">
        <input name="gratitude" value="{{$e.GratLine 1}}" maxlength="300" placeholder="Second thing" aria-label="Gratitude 2">
        <input name="gratitude" value="{{$e.GratLine 2}}" maxlength="300" placeholder="Third thing" aria-label="Gratitude 3">

      {{else if eq .Kind "highlight"}}
        <input name="highlight" value="{{$e.Highlight}}" maxlength="300" placeholder="The best part of the day" aria-label="Highlight">

      {{else if eq .Kind "prompts"}}
        {{range $s.Prompts}}
        <label class="prompt" for="p_{{.ID}}">{{.Text}}</label>
        <textarea id="p_{{.ID}}" name="prompt_{{.ID}}" rows="3">
{{index $e.Prompts .ID}}</textarea>
        {{else}}<p class="muted small">No prompts yet. Add some in Settings.</p>{{end}}

      {{else if eq .Kind "body"}}
        <textarea id="body" name="body" rows="16" placeholder="Write freely. Nothing here leaves this UC-1." aria-label="Journal text">
{{$e.Body}}</textarea>
        <p class="muted small">{{$e.Words}} words in this entry</p>

      {{else if eq .Kind "photos"}}
        <div class="photos">
          {{range $e.Photos}}
          <figure class="photo">
            <img src="photo?d={{$e.Date}}&amp;id={{.ID}}" alt="{{.Caption}}" loading="lazy">
            <figcaption><span>{{.Caption}}</span><button type="submit" class="quiet small" name="remove" value="{{.ID}}" formaction="photo/delete">Remove</button></figcaption>
          </figure>
          {{else}}<p class="muted small">No pictures yet.</p>{{end}}
        </div>
        <div class="uploadrow">
          <input type="file" name="file" accept="image/jpeg,image/png,image/gif,image/webp" aria-label="Picture">
          <input name="caption" maxlength="200" placeholder="Caption (optional)" aria-label="Caption">
          <button type="submit" class="quiet" formaction="photo">Add picture</button>
        </div>
        <p class="muted small">JPEG, PNG, GIF or WebP, up to 10 MB each. Pictures are encrypted with the journal.</p>

      {{else if eq .Kind "tags"}}
        <input name="tags" value="{{join $e.Tags}}" maxlength="400" placeholder="work, family, travel" aria-label="Tags">
        {{if $e.Tags}}<div class="chips" style="margin-top:8px">{{range $e.Tags}}<span class="tag">{{.}}</span>{{end}}</div>{{end}}

      {{else if eq .Kind "place"}}
        <input name="place" value="{{$e.Place}}" maxlength="120" placeholder="Home, the lake, the office" aria-label="Place">

      {{else if eq .Kind "star"}}
        <label class="pick"><input type="checkbox" name="star" value="1"{{if $e.Star}} checked{{end}}><span>★ Favourite day</span></label>
      {{end}}
    </section>
    {{end}}
  </form>

  <p class="muted small">{{if .Exists}}Last saved {{$e.Updated.Format "2 January 2006, 15:04"}}. <a href="day/delete?d={{.Date}}">Delete this entry</a>{{else}}Nothing saved for this day yet.{{end}}</p>
</main>
{{end}}
{{end}}
{{end}}

{{define "entries"}}
<div class="uc-tool">
  <form method="get" action="entries" role="search" class="searchform">
    <input type="search" name="q" value="{{.List.Query}}" placeholder="Search entries" aria-label="Search entries">
    <select name="mood" aria-label="Mood">
      <option value="">Any mood</option>
      {{range .List.Moods}}<option value="{{.ID}}"{{if eq .ID $.List.Mood}} selected{{end}}>{{.Emoji}} {{.Label}}</option>{{end}}
    </select>
    <select name="tag" aria-label="Tag">
      <option value="">Any tag</option>
      {{range .List.Tags}}<option value="{{.}}"{{if eq . $.List.Tag}} selected{{end}}>{{.}}</option>{{end}}
    </select>
    <label class="inline"><input type="checkbox" name="star" value="1"{{if .List.Star}} checked{{end}}> Favourites</label>
    <button type="submit" class="quiet">Filter</button>
  </form>
  <div class="r"><a class="button" href="day?d={{.Today}}">{{ico "new"}}New entry</a></div>
</div>
<main class="wrap">
  {{if .List.Rows}}
    {{range .List.Rows}}
    <a class="card rowcard" href="day?d={{.Date}}">
      <span class="rowdate">{{.Long}}{{if .Star}} · ★{{end}}</span>
      <strong>{{if .Emoji}}<span class="emo" aria-hidden="true">{{.Emoji}}</span> {{end}}{{if .Title}}{{.Title}}{{else}}Untitled{{end}}</strong>
      {{if .Excerpt}}<p class="excerpt muted">{{.Excerpt}}</p>{{end}}
      <span class="muted small">{{.Words}} words{{if .Photos}} · {{.Photos}} pictures{{end}}</span>
      {{if .Tags}}<span class="chips">{{range .Tags}}<span class="tag">{{.}}</span>{{end}}</span>{{end}}
    </a>
    {{end}}
  {{else if .List.Filters}}
    <p class="muted">Nothing found. Try another word, or clear the filters.</p>
  {{else}}
    <div class="uc-blank">{{ico "box"}}<p>No entries here yet.</p><div class="actions"><a class="button" href="day?d={{.Today}}">Write today's entry</a></div></div>
  {{end}}
</main>
{{end}}

{{define "calendar"}}
<div class="uc-tool">
  <div class="datenav">
    <a class="button quiet" href="calendar?m={{.Cal.Prev}}">‹ Previous</a>
    <span class="datename">{{.Cal.Title}}</span>
    <a class="button quiet" href="calendar?m={{.Cal.Next}}">Next ›</a>
  </div>
  <div class="r">
    <a class="button quiet" href="calendar">This month</a>
    <a class="button" href="day?d={{.Today}}">Today</a>
  </div>
</div>
<main class="wrap">
  <div class="weekhead"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
  <div class="cal">
    {{range .Cal.Cells}}{{if .Pad}}<div class="cell pad" aria-hidden="true"></div>{{else}}
    <a class="cell s{{.Score}}{{if .Today}} today{{end}}" href="day?d={{.Key}}" aria-label="{{.Key}}{{if .Emoji}}, {{.Emoji}}{{end}}">
      <span class="dnum">{{.Day}}</span>
      {{if .Emoji}}<span class="emo" aria-hidden="true">{{.Emoji}}</span>{{end}}
      {{if .Star}}<span class="small" aria-hidden="true">★</span>{{end}}
      {{if .Words}}<span class="muted small">{{.Words}} words</span>{{end}}
    </a>
    {{end}}{{end}}
  </div>
  <p class="muted small">{{.Cal.Count}} {{if eq .Cal.Count 1}}entry{{else}}entries{{end}} this month. The shading follows each day's mood: the greener, the better.</p>
</main>
{{end}}

{{define "stats"}}
<main class="wrap">
  <div class="statgrid">
    <div class="stat"><span class="lbl">Entries</span><strong>{{.Stats.Entries}}</strong><span class="muted small">{{.Stats.Last30}} in the last 30 days</span></div>
    <div class="stat"><span class="lbl">Current streak</span><strong>{{.Stats.Streak}}</strong><span class="muted small">days in a row</span></div>
    <div class="stat"><span class="lbl">Longest streak</span><strong>{{.Stats.Longest}}</strong><span class="muted small">days in a row</span></div>
    <div class="stat"><span class="lbl">Words</span><strong>{{.Stats.Words}}</strong><span class="muted small">about {{.Stats.AvgWords}} per entry</span></div>
    <div class="stat"><span class="lbl">Mood, last 30 days</span><strong>{{if .Stats.HasMood}}{{printf "%.1f" .Stats.MoodAvg}}{{else}}–{{end}}</strong><span class="muted small">average out of 5</span></div>
    <div class="stat"><span class="lbl">Pictures</span><strong>{{.Stats.Photos}}</strong><span class="muted small">{{.Stats.Favourites}} favourite days</span></div>
  </div>

  <section class="card">
    <h2>Moods</h2>
    {{if .Stats.Moods}}<div class="bars">{{range .Stats.Moods}}
      <div class="barrow"><span><span class="emo" aria-hidden="true">{{.Emoji}}</span> {{.Name}}</span><span class="bar"><i style="width:{{.Pct}}%"></i></span><span class="muted small">{{.N}} {{if eq .N 1}}day{{else}}days{{end}}</span></div>
    {{end}}</div>{{else}}<p class="muted">No moods recorded yet. Pick one on a day to see the spread.</p>{{end}}
  </section>

  <section class="card">
    <h2>Averages, last 30 days</h2>
    <div class="statgrid">
      <div class="stat"><span class="lbl">Energy</span><strong>{{printf "%.1f" .Stats.EnergyAvg}}</strong><span class="muted small">out of 5</span></div>
      <div class="stat"><span class="lbl">Water</span><strong>{{printf "%.1f" .Stats.WaterAvg}}</strong><span class="muted small">glasses, goal {{.Stats.WaterGoal}}</span></div>
      <div class="stat"><span class="lbl">Sleep</span><strong>{{printf "%.1f" .Stats.SleepAvg}}</strong><span class="muted small">hours</span></div>
    </div>
  </section>

  <section class="card">
    <h2>Habits, last 30 days</h2>
    {{if .Stats.Habits}}<div class="bars">{{range .Stats.Habits}}
      <div class="barrow"><span>{{.Name}}</span><span class="bar"><i style="width:{{.Pct}}%"></i></span><span class="muted small">{{.Done}} of 30 · streak {{.Streak}} {{if eq .Streak 1}}day{{else}}days{{end}}</span></div>
    {{end}}</div>{{else}}<p class="muted">No habits yet. Add them in Settings.</p>{{end}}
  </section>

  <section class="card">
    <h2>Tags</h2>
    {{if .Stats.Tags}}<div class="chips">{{range .Stats.Tags}}<a class="tag" href="entries?tag={{.Name}}">{{.Name}} · {{.N}}</a>{{end}}</div>{{else}}<p class="muted">No tags yet.</p>{{end}}
  </section>
</main>
{{end}}

{{define "settings"}}
<nav class="tabs" aria-label="Settings sections">
  {{range .Tabs}}<a href="settings?tab={{.ID}}"{{if eq .ID $.SetTab}} class="on" aria-current="page"{{end}}>{{.Name}}</a>{{end}}
</nav>
<main class="wrap">
  {{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
  {{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}

  {{if eq .SetTab "layouts"}}
    <p class="muted">A layout picks the blocks a day shows and their order. Each day can use a different layout. Tick the blocks to show, move them with Up and Down, then save.</p>
    {{range $l := .Settings.Layouts}}
    <details class="card"{{if eq $l.ID $.Settings.Default}} open{{end}}>
      <summary>{{$l.Name}}{{if eq $l.ID $.Settings.Default}} <span class="tag">Default</span>{{end}}</summary>
      <form method="post" action="settings/layout">
        <input type="hidden" name="id" value="{{$l.ID}}">
        <label for="ln{{$l.ID}}">Name</label>
        <input id="ln{{$l.ID}}" name="name" value="{{$l.Name}}" maxlength="40">
        <span class="lbl">Blocks, top to bottom</span>
        {{range $j, $b := $l.Blocks}}
        <div class="blockrow">
          <label class="blockpick"><input type="checkbox" name="on" value="{{$b.Kind}}"{{if $b.On}} checked{{end}}><span>{{blockLabel $b.Kind}} <span class="muted small">{{blockHelp $b.Kind}}</span></span></label>
          <span class="moves">
            <button type="submit" class="quiet small" name="op" value="up:{{$j}}"{{if not $j}} disabled{{end}} aria-label="Move {{blockLabel $b.Kind}} up">Up</button>
            <button type="submit" class="quiet small" name="op" value="down:{{$j}}" aria-label="Move {{blockLabel $b.Kind}} down">Down</button>
          </span>
        </div>
        {{end}}
        <div class="actions">
          <button type="submit" name="op" value="save">Save layout</button>
          <button type="submit" class="quiet" name="op" value="default">Use as default</button>
          <button type="submit" class="quiet" name="op" value="copy">Copy</button>
          <button type="submit" class="danger" name="op" value="delete">Delete</button>
        </div>
      </form>
    </details>
    {{end}}
    <section class="card">
      <span class="lbl">New layout</span>
      <form method="post" action="settings/layout" class="newlayout">
        <label for="preset">Start from</label>
        <select id="preset" name="preset">{{range .Presets}}<option value="{{.ID}}">{{.Name}}</option>{{end}}</select>
        <label for="newname">Name (optional)</label>
        <input id="newname" name="name" maxlength="40">
        <div class="actions"><button type="submit" name="op" value="new">Create layout</button></div>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "moods"}}
    <p class="muted">Moods are the faces you pick from each day. Each one scores from 1 (rough) to 5 (great) for the statistics.</p>
    <section class="card">
      <form method="post" action="settings/items">
        <input type="hidden" name="list" value="moods">
        {{range $o := .Settings.Moods}}
        <div class="itemrow">
          <input class="emojiin" name="emoji_{{$o.ID}}" value="{{$o.Emoji}}" maxlength="16" aria-label="Emoji">
          <input name="label_{{$o.ID}}" value="{{$o.Label}}" maxlength="40" aria-label="Label">
          <select name="score_{{$o.ID}}" aria-label="Score out of 5">{{range ints 1 5}}<option value="{{.}}"{{if eq . $o.Score}} selected{{end}}>{{.}}</option>{{end}}</select>
          <span class="moves">
            <button type="submit" class="quiet small" name="op" value="up:{{$o.ID}}">Up</button>
            <button type="submit" class="quiet small" name="op" value="down:{{$o.ID}}">Down</button>
            <button type="submit" class="quiet small danger" name="op" value="del:{{$o.ID}}">Delete</button>
          </span>
        </div>
        {{end}}
        <div class="actions"><button type="submit" name="op" value="save">Save moods</button></div>
      </form>
      <form method="post" action="settings/items" class="addrow">
        <input type="hidden" name="list" value="moods">
        <input name="emoji_new" maxlength="16" placeholder="Emoji" aria-label="New emoji">
        <input name="label_new" maxlength="40" placeholder="Label" aria-label="New label">
        <select name="score_new" aria-label="New score">{{range ints 1 5}}<option value="{{.}}">{{.}}</option>{{end}}</select>
        <button type="submit" class="quiet" name="op" value="add">Add mood</button>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "weather"}}
    <p class="muted">The sky options for the Weather block.</p>
    <section class="card">
      <form method="post" action="settings/items">
        <input type="hidden" name="list" value="weather">
        {{range .Settings.Weather}}
        <div class="itemrow">
          <input class="emojiin" name="emoji_{{.ID}}" value="{{.Emoji}}" maxlength="16" aria-label="Emoji">
          <input name="label_{{.ID}}" value="{{.Label}}" maxlength="40" aria-label="Label">
          <span class="moves">
            <button type="submit" class="quiet small" name="op" value="up:{{.ID}}">Up</button>
            <button type="submit" class="quiet small" name="op" value="down:{{.ID}}">Down</button>
            <button type="submit" class="quiet small danger" name="op" value="del:{{.ID}}">Delete</button>
          </span>
        </div>
        {{end}}
        <div class="actions"><button type="submit" name="op" value="save">Save weather</button></div>
      </form>
      <form method="post" action="settings/items" class="addrow">
        <input type="hidden" name="list" value="weather">
        <input name="emoji_new" maxlength="16" placeholder="Emoji" aria-label="New emoji">
        <input name="label_new" maxlength="40" placeholder="Label" aria-label="New label">
        <button type="submit" class="quiet" name="op" value="add">Add weather</button>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "habits"}}
    <p class="muted">Things you did or did not do each day. The statistics show how often and the streak.</p>
    <section class="card">
      <form method="post" action="settings/items">
        <input type="hidden" name="list" value="habits">
        {{range .Settings.Habits}}
        <div class="itemrow">
          <input name="name_{{.ID}}" value="{{.Name}}" maxlength="40" aria-label="Habit name">
          <span class="moves">
            <button type="submit" class="quiet small" name="op" value="up:{{.ID}}">Up</button>
            <button type="submit" class="quiet small" name="op" value="down:{{.ID}}">Down</button>
            <button type="submit" class="quiet small danger" name="op" value="del:{{.ID}}">Delete</button>
          </span>
        </div>
        {{else}}<p class="muted small">No habits yet.</p>{{end}}
        <div class="actions"><button type="submit" name="op" value="save">Save habits</button></div>
      </form>
      <form method="post" action="settings/items" class="addrow">
        <input type="hidden" name="list" value="habits">
        <input name="name_new" maxlength="40" placeholder="New habit, e.g. Stretch" aria-label="New habit">
        <button type="submit" class="quiet" name="op" value="add">Add habit</button>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "scales"}}
    <p class="muted">Numbers you rate each day, such as focus or calm. Each has its own range.</p>
    <section class="card">
      <form method="post" action="settings/items">
        <input type="hidden" name="list" value="scales">
        {{range .Settings.Scales}}
        <div class="itemrow">
          <input name="name_{{.ID}}" value="{{.Name}}" maxlength="40" aria-label="Scale name">
          <input class="smallnum" type="number" name="min_{{.ID}}" value="{{.Min}}" min="0" max="99" aria-label="Lowest value">
          <input class="smallnum" type="number" name="max_{{.ID}}" value="{{.Max}}" min="1" max="100" aria-label="Highest value">
          <span class="moves">
            <button type="submit" class="quiet small" name="op" value="up:{{.ID}}">Up</button>
            <button type="submit" class="quiet small" name="op" value="down:{{.ID}}">Down</button>
            <button type="submit" class="quiet small danger" name="op" value="del:{{.ID}}">Delete</button>
          </span>
        </div>
        {{else}}<p class="muted small">No scales yet.</p>{{end}}
        <div class="actions"><button type="submit" name="op" value="save">Save scales</button></div>
      </form>
      <form method="post" action="settings/items" class="addrow">
        <input type="hidden" name="list" value="scales">
        <input name="name_new" maxlength="40" placeholder="Name, e.g. Creativity" aria-label="New scale name">
        <input class="smallnum" type="number" name="min_new" value="1" min="0" max="99" aria-label="Lowest value">
        <input class="smallnum" type="number" name="max_new" value="10" min="1" max="100" aria-label="Highest value">
        <button type="submit" class="quiet" name="op" value="add">Add scale</button>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "prompts"}}
    <p class="muted">Questions for the Prompts block. Each one gets its own answer box.</p>
    <section class="card">
      <form method="post" action="settings/items">
        <input type="hidden" name="list" value="prompts">
        {{range .Settings.Prompts}}
        <div class="itemrow">
          <input name="text_{{.ID}}" value="{{.Text}}" maxlength="200" aria-label="Prompt">
          <span class="moves">
            <button type="submit" class="quiet small" name="op" value="up:{{.ID}}">Up</button>
            <button type="submit" class="quiet small" name="op" value="down:{{.ID}}">Down</button>
            <button type="submit" class="quiet small danger" name="op" value="del:{{.ID}}">Delete</button>
          </span>
        </div>
        {{else}}<p class="muted small">No prompts yet.</p>{{end}}
        <div class="actions"><button type="submit" name="op" value="save">Save prompts</button></div>
      </form>
      <form method="post" action="settings/items" class="addrow">
        <input type="hidden" name="list" value="prompts">
        <input name="text_new" maxlength="200" placeholder="New question" aria-label="New prompt">
        <button type="submit" class="quiet" name="op" value="add">Add prompt</button>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "journal"}}
    <section class="card">
      <form method="post" action="settings/journal">
        <label for="jname">Journal name</label>
        <input id="jname" name="name" value="{{.Settings.Name}}" maxlength="40">
        <label for="jwater">Water goal, glasses a day</label>
        <input id="jwater" name="water" type="number" min="1" max="30" value="{{.Settings.WaterGoal}}">
        <label for="jdefault">Default layout</label>
        <select id="jdefault" name="default">{{range .Settings.Layouts}}<option value="{{.ID}}"{{if eq .ID $.Settings.Default}} selected{{end}}>{{.Name}}</option>{{end}}</select>
        <span class="lbl">Layout for each weekday</span>
        <p class="muted small">Leave a day on Default to use the default layout. Use this for different days, such as a review on Sunday.</p>
        {{range $i, $wd := weekdays}}
        <label for="wd{{$i}}">{{$wd}}</label>
        <select id="wd{{$i}}" name="wd{{$i}}">
          <option value="">Default</option>
          {{range $.Settings.Layouts}}<option value="{{.ID}}"{{if eq .ID (index $.Settings.Weekdays $i)}} selected{{end}}>{{.Name}}</option>{{end}}
        </select>
        {{end}}
        <div class="actions"><button type="submit">Save journal settings</button></div>
      </form>
    </section>
  {{end}}

  {{if eq .SetTab "security"}}
    <section class="card">
      <span class="lbl">Change passphrase</span>
      <p class="muted small">Every entry and picture is re-sealed with the new passphrase. You are locked out afterwards and unlock with the new one.</p>
      <form method="post" action="settings/passphrase">
        <label for="cur">Current passphrase</label>
        <input id="cur" type="password" name="current" autocomplete="current-password" required>
        <label for="new">New passphrase</label>
        <input id="new" type="password" name="new" minlength="8" autocomplete="new-password" required>
        <label for="conf">Repeat new passphrase</label>
        <input id="conf" type="password" name="confirm" minlength="8" autocomplete="new-password" required>
        <div class="actions"><button type="submit">Change passphrase</button></div>
      </form>
    </section>

    <section class="card">
      <span class="lbl">Export</span>
      <p class="muted small">An export is <strong>not encrypted</strong>: anyone who opens the file can read it. Keep it somewhere safe or delete it when you are done.</p>
      <div class="actions">
        <a class="button quiet" href="export/markdown">Download as Markdown</a>
        <a class="button quiet" href="export/zip">Download as ZIP with pictures</a>
      </div>
      <span class="lbl">Encrypted backup</span>
      <p class="muted small">Stays sealed with this passphrase. Restore it on any UC-1 with this app.</p>
      <div class="actions"><a class="button" href="export/backup">Download encrypted backup</a></div>
    </section>

    <section class="card">
      <span class="lbl">Restore a backup</span>
      <p class="muted small">Replaces the journal on this UC-1 with the backup. Use the passphrase the backup was made with.</p>
      <form method="post" action="settings/restore" enctype="multipart/form-data">
        <label for="rpass">Backup passphrase</label>
        <input id="rpass" type="password" name="passphrase" autocomplete="off" required>
        <label for="rfile">Backup file</label>
        <input id="rfile" type="file" name="backup" accept=".zip,application/zip" required>
        <label class="inline"><input type="checkbox" name="confirm" value="yes" required> Replace the journal on this UC-1 with this backup</label>
        <div class="actions"><button class="danger" type="submit">Restore backup</button></div>
      </form>
    </section>

    <section class="card">
      <span class="lbl">Erase</span>
      <p class="muted small">Deletes every entry, picture and setting on this UC-1. It cannot be undone.</p>
      <form method="post" action="settings/erase">
        <label for="ec">Type ERASE to confirm</label>
        <input id="ec" name="confirm" autocomplete="off" required>
        <div class="actions"><button class="danger" type="submit">Erase journal</button></div>
      </form>
    </section>
  {{end}}
</main>
{{end}}

`
