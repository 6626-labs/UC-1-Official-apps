package main

import (
	"html/template"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

type listView struct {
	ID   string
	Name string
	Left int
}

type taskView struct {
	task
	First, Last bool
	Overdue     bool
	Today       bool
	DueText     string
}

type page struct {
	Lists    []listView
	List     listView
	Filter   string
	Tasks    []taskView
	Total    int // tasks in the list, whatever the filter
	DoneN    int
	Edit     *task
	Err      string
	Notice   string
	Draft    string // task text to put back after an error
	NewName  string // list name to put back after an error
	Settings bool   // open the list settings
	Focus    bool   // focus the add field (right after adding a task)
}

func (page) Style() template.CSS { return web.Style }

func (p page) LeftText() string { return leftText(p.List.Left) }

// Back is the address of the current list and filter.
func (p page) Back() string { return listURL(p.List.ID, p.Filter, "") }

func leftText(n int) string {
	switch n {
	case 0:
		return "Nothing left"
	case 1:
		return "1 left"
	}
	return strconv.Itoa(n) + " left"
}

// page builds the view of list id (the first list when id is unknown)
// under filter f.
func (a *app) page(id, f string) page {
	if f != "active" && f != "done" {
		f = "all"
	}
	p := page{Filter: f}
	today := a.now().Format(time.DateOnly)
	year := a.now().Format("2006")
	a.st.view(func(d *data) {
		cur := d.Lists[0]
		for _, l := range d.Lists {
			if l.ID == id {
				cur = l
			}
			p.Lists = append(p.Lists, listView{ID: l.ID, Name: l.Name, Left: l.left()})
		}
		p.List = listView{ID: cur.ID, Name: cur.Name, Left: cur.left()}
		p.Total = len(cur.Tasks)
		p.DoneN = p.Total - p.List.Left
		for _, t := range cur.Tasks {
			if !shows(f, t) {
				continue
			}
			v := taskView{task: t}
			if t.Due != "" {
				v.Overdue = !t.Done && t.Due < today
				v.Today = t.Due == today
				v.DueText = dueText(t.Due, year)
			}
			p.Tasks = append(p.Tasks, v)
		}
	})
	if n := len(p.Tasks); n > 0 {
		p.Tasks[0].First = true
		p.Tasks[n-1].Last = true
	}
	return p
}

func dueText(due, year string) string {
	d, err := time.Parse(time.DateOnly, due)
	if err != nil {
		return due
	}
	if due[:4] == year {
		return d.Format("Mon 2 Jan")
	}
	return d.Format("2 Jan 2006")
}

func render(w http.ResponseWriter, p page) {
	web.Headers(w, web.SelfScript)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := tmpl.Execute(w, p); err != nil {
		log.Printf("render: %v", err)
	}
}

var tmpl = template.Must(template.New("page").Funcs(web.Funcs()).Parse(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.List.Name}} · To-do</title>
<style>{{.Style}}
.layout { display: grid; grid-template-columns: minmax(180px, 240px) minmax(0, 1fr); gap: 0 24px; align-items: start; }
@media (max-width: 800px) { .layout { grid-template-columns: minmax(0, 1fr); } }
.lists { display: flex; flex-direction: column; gap: 2px; margin: 0 -10px; }
.lists a { display: flex; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: var(--radius-sm); color: var(--text); }
.lists a:hover { background: var(--fill); text-decoration: none; }
.lists a.on { background: var(--fill); font-weight: 600; }
.lists a span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inline-form { display: flex; gap: 8px; margin-top: 14px; }
.inline-form input { flex: 1; min-width: 0; }
.inline-form.flush { margin-top: 0; }
.head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.head h2 { margin: 0; overflow-wrap: anywhere; }
ul.tasks { list-style: none; margin: 8px 0 0; padding: 0; }
li.task { border-bottom: 1px solid var(--separator); }
li.task:last-child { border-bottom: 0; }
li.task form { display: flex; gap: 12px; align-items: flex-start; padding: 10px 0; margin: 0; }
li.task:target { background: color-mix(in srgb, var(--accent) 6%, transparent); }
button.check { flex: none; width: 22px; height: 22px; padding: 0; margin-top: 1px; border-radius: 50%; background: transparent; border: 2px solid var(--muted); }
button.check:not([aria-checked=true]):hover { background: var(--fill); }
button.check svg { width: 12px; height: 12px; fill: none; stroke: var(--accent-text); stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; visibility: hidden; }
button.check[aria-checked=true] { background: var(--accent); border-color: var(--accent); }
button.check[aria-checked=true] svg { visibility: visible; }
.body { flex: 1; min-width: 0; overflow-wrap: anywhere; }
li.done .text { text-decoration: line-through; color: var(--muted); }
.meta { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.tag.today { color: var(--warn); }
li.overdue .text { color: var(--bad); }
.note { white-space: pre-line; margin-top: 4px; }
.tools { display: flex; gap: 4px; flex: none; }
.tools button, .tools .button { padding: 3px 10px; font-size: 13px; }
@media (max-width: 640px) { li.task form { flex-wrap: wrap; } .tools { width: 100%; padding-left: 34px; } }
</style>
<script src="static/todo.js" defer></script>
</head>
<body>
{{bar "To-do" "./"}}{{barEnd}}
<main class="wrap">
{{if .Err}}<p class="err" role="alert">{{.Err}}</p>{{end}}
{{if .Notice}}<p class="ok" role="status">{{.Notice}}</p>{{end}}
<div class="layout">
<aside class="card">
  <h2>Lists</h2>
  <nav class="lists" aria-label="Lists">{{$cur := .List.ID}}{{$f := .Filter}}
  {{range .Lists}}<a href="./?l={{.ID}}"{{if eq .ID $cur}} class="on" aria-current="page"{{end}}><span>{{.Name}}</span><span class="muted" data-count="{{.ID}}">{{if .Left}}{{.Left}}{{end}}</span></a>
  {{end}}</nav>
  <form class="inline-form" method="post" action="newlist">
    <input name="name" value="{{.NewName}}" maxlength="60" placeholder="New list" aria-label="New list name" required autocomplete="off">
    <button class="quiet" type="submit">Add</button>
  </form>
</aside>

<section>
{{with .Edit}}
<section class="card">
  <h2>Edit task</h2>
  <form method="post" action="edit">
    <input type="hidden" name="l" value="{{$.List.ID}}"><input type="hidden" name="t" value="{{.ID}}"><input type="hidden" name="f" value="{{$.Filter}}">
    <label for="et">Task</label><input id="et" name="text" value="{{.Text}}" maxlength="500" required>
    <label for="ed">Due date (optional)</label><input id="ed" type="date" name="due" value="{{.Due}}">
    <label for="en">Note (optional)</label><textarea id="en" name="note" rows="4" maxlength="2000">{{.Note}}</textarea>
    <div class="actions"><button type="submit">Save</button><a href="{{$.Back}}#t-{{.ID}}">Cancel</a></div>
  </form>
</section>
{{else}}
<nav class="tabs" aria-label="Show">
  <a href="./?l={{.List.ID}}"{{if eq .Filter "all"}} class="on" aria-current="page"{{end}}>All</a>
  <a href="./?l={{.List.ID}}&amp;f=active"{{if eq .Filter "active"}} class="on" aria-current="page"{{end}}>Active</a>
  <a href="./?l={{.List.ID}}&amp;f=done"{{if eq .Filter "done"}} class="on" aria-current="page"{{end}}>Done</a>
</nav>
<section class="card">
  <div class="head"><h2>{{.List.Name}}</h2><span class="muted small" id="left" aria-live="polite">{{.LeftText}}</span></div>
  <form class="inline-form" id="add" method="post" action="add">
    <input type="hidden" name="l" value="{{.List.ID}}"><input type="hidden" name="f" value="{{.Filter}}">
    <input name="text" value="{{.Draft}}" maxlength="500" placeholder="Add a task" aria-label="New task" required autocomplete="off" {{if or .Focus (eq .Total 0)}}autofocus{{end}}>
    <button type="submit">Add</button>
  </form>
  {{if .Tasks}}
  <ul class="tasks">
  {{range .Tasks}}<li id="t-{{.ID}}" class="task{{if .Done}} done{{end}}{{if .Overdue}} overdue{{end}}">
    <form method="post" action="task">
      <input type="hidden" name="l" value="{{$cur}}"><input type="hidden" name="t" value="{{.ID}}"><input type="hidden" name="f" value="{{$f}}">
      <button class="check" type="submit" name="op" value="toggle" role="checkbox" aria-checked="{{.Done}}" aria-label="Done: {{.Text}}"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.5l4.5-5"/></svg></button>
      <div class="body"><span class="text">{{.Text}}</span>
        {{if .Due}}<div class="meta">{{if .Overdue}}<span class="tag err">Overdue · {{.DueText}}</span>{{else if .Today}}<span class="tag today">Due today</span>{{else}}<span class="tag">Due {{.DueText}}</span>{{end}}</div>{{end}}
        {{if .Note}}<div class="note muted small">{{.Note}}</div>{{end}}
      </div>
      <div class="tools">
        <button class="quiet" type="submit" name="op" value="up" aria-label="Move up: {{.Text}}" title="Move up"{{if .First}} disabled{{end}}>↑</button>
        <button class="quiet" type="submit" name="op" value="down" aria-label="Move down: {{.Text}}" title="Move down"{{if .Last}} disabled{{end}}>↓</button>
        <a class="button quiet" href="edit?l={{$cur}}&amp;t={{.ID}}&amp;f={{$f}}" aria-label="Edit: {{.Text}}">Edit</a>
        <button class="quiet" type="submit" name="op" value="delete" aria-label="Delete: {{.Text}}">Delete</button>
      </div>
    </form>
  </li>
  {{end}}</ul>
  {{else if eq .Total 0}}<p class="muted">No tasks yet. Type one above and press Enter.</p>
  {{else if eq .Filter "active"}}<p class="muted">All done. Switch to Done to see finished tasks.</p>
  {{else}}<p class="muted">Nothing done yet. Tick a task when you finish it.</p>{{end}}
  {{if .DoneN}}
  <form class="actions" method="post" action="clear">
    <input type="hidden" name="l" value="{{.List.ID}}"><input type="hidden" name="f" value="{{.Filter}}">
    <button class="quiet" type="submit">Clear done ({{.DoneN}})</button>
  </form>{{end}}
</section>

<details class="card"{{if .Settings}} open{{end}}><summary>List settings</summary>
  <form method="post" action="renamelist">
    <input type="hidden" name="l" value="{{.List.ID}}"><input type="hidden" name="f" value="{{.Filter}}">
    <label for="rn">Name</label>
    <div class="inline-form flush"><input id="rn" name="name" value="{{.List.Name}}" maxlength="60" required autocomplete="off"><button class="quiet" type="submit">Rename</button></div>
  </form>
  {{if gt (len .Lists) 1}}
  <form method="post" action="deletelist">
    <input type="hidden" name="l" value="{{.List.ID}}">
    <p class="muted small">Deleting the list also deletes its {{.Total}} task{{if ne .Total 1}}s{{end}}. This cannot be undone.</p>
    <div class="actions"><button class="danger" type="submit">Delete list</button></div>
  </form>
  {{else}}<p class="muted small">This is your only list, so it cannot be deleted.</p>{{end}}
</details>
{{end}}
</section>
</div>
<p class="muted small">Lists are kept on the UC-1. Nothing leaves the device.</p>
</main>
</body>
</html>
`))
