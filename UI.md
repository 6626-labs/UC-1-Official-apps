# UC-1 app UI standard

Every official app follows this document. It records the design approved on
2026-12-08. A change to the design is a change to this file, approved first
from a mockup; code never gets ahead of it.

The words **must** and **never** are rules. `internal/uicheck` enforces the
ones a program can check (see [Enforcement](#enforcement)); the rest are
checked by looking at the screen.

## 1. Where things live

| What | Where |
|---|---|
| Colours, fonts, radii, shared classes | `internal/web/style.go` (`web.CSS`) |
| Fonts and shared icons | `internal/web/ui.go`, `internal/web/fonts/` |
| Top bar | `web.Bar` / `{{bar "Name" "./"}}…{{barEnd}}` / `web.BarHTML` |

Every app **must** load `web.CSS` and **never** redefines a token it provides.

## 2. Tokens

Use the variable, never the value. Dark mode then works by itself.

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#f5f5f7` | `#000000` | Page background |
| `--surface` | `#ffffff` | `#1c1c1e` | Cards, popovers, panels |
| `--surface-2` | `#f2f2f7` | `#2c2c2e` | Side menu |
| `--text` | `#1d1d1f` | `#f5f5f7` | Text |
| `--muted` | `#6e6e73` | `#98989d` | Secondary text, empty screens |
| `--accent` | `#0071e3` | `#0a84ff` | Main button, links, selection |
| `--accent-hover` | `#0077ed` | `#409cff` | Hover on the main button |
| `--accent-text` | `#ffffff` | `#ffffff` | Text on accent |
| `--tint` | accent at 14 % | accent at 14 % | Selected tab or menu entry |
| `--fill` | grey at 12 % | grey at 24 % | Secondary button, filled field |
| `--fill-hover` | grey at 20 % | grey at 34 % | Hover on grey |
| `--border`, `--separator` | | | Card edges, dividing lines |
| `--good`, `--bad`, `--warn` | | | Status only, never decoration |

A literal colour is allowed only for content that has its own colour (a
document page, a canvas, a chart series, syntax highlighting).

### Type

| Token | Face | Use |
|---|---|---|
| `--sans` | Instrument Sans | Everything by default |
| `--display` | Archivo, stretched 125 % | App name, dialog and section headings |
| `--mono` | system monospace | Code, fingerprints, codes, tool badges |

Sizes: body 15px, buttons 14px, tabs and side menu 13px (weight 600), small
text 13px, section labels 11px uppercase with letter spacing. A status bar
uses `--sans`, not monospace.

Apps **never** add a typeface or write a font name; use the tokens.

### Colour schemes

The dashboard offers five schemes (Settings > Colour scheme): **light**,
**dark**, and three themed ones. Apps show the scheme the dashboard chose:
`internal/web` reads the `uc_scheme` cookie the dashboard sets and puts it on
`<html data-scheme="…">` for every page (`Guard`, `schemes.go`).

| Scheme | Look | Text fonts |
|---|---|---|
| `light` (default) | Apple-like light grey | Instrument Sans, Archivo |
| `dark` | Apple-like black | Instrument Sans, Archivo |
| `sage` | Relaxing: warm paper, sage green | UC Plex Serif |
| `dusk` | Relaxing: dark plum, soft lavender | UC Open Sans |
| `terminal` | Techy: phosphor green on black | UC Plex Mono body, UC Space Grotesk headings |

- A UI file **never** uses `prefers-color-scheme`. Dark mode is the scheme's
  tokens, which is what the `prefers-color-scheme` rule in `uicheck` checks.
- Every scheme sets every colour token of the light `:root`, and the themed
  schemes also set `--sans`, `--display` and `--mono`. A token added to the
  base needs a value in each scheme in `schemes.go`; `TestEverySchemeDefinesEveryToken`
  fails otherwise.
- New fonts are bundled in `internal/web/fonts`, named in `schemes.go`, and
  licensed in `LICENSE-schemes.txt`. They are subset to Latin.

### Shape

- Buttons: fully rounded (`border-radius: 999px`).
- Fields, tabs, side menu entries, editor tool buttons: 8–10px.
- Cards: `var(--radius)`; small template cards 12px.

## 3. Page structure

Top to bottom:

1. **Top bar** — Dashboard button, then the app name. Nothing else, except an
   app-wide security action such as Lock.
2. **Toolbar** — search and actions.
3. **Content**, with a side menu on the left if the app has folders or lists.

Pages fill the width. Never a narrow centred column for a list screen. The
side gutter is 28px (12px on narrow screens).

### Titles

There is **no page title** under the top bar: no large app name, no tagline,
and no heading that repeats the current view ("All workbooks"). The top bar
names the app and the side menu or tab shows the view.

A heading that names a particular thing is fine: a tool, a repository, a
document, a dialog, a section within a page.

## 4. Toolbar

```
[ search 280px ]                     [ sort ] [ grid|list ] [ Import ] [ + New thing ]
```

- 8px 28px padding, at least 53px high, one separator line below.
- Search on the left, filled grey. Only when there is a search that works;
  never a box that does nothing.
- On the right, in this order: sort, view switch, secondary buttons, **main
  button last**.
- Exactly one main (blue) button.
- Secondary buttons are grey with blue text, with the import or upload icon.
- The main button has the plus icon and says what it makes: "New workbook",
  "New pad", "Add account".
- Actions never sit in the top bar or in forms at the bottom of the list.

Server-rendered apps use `<div class="uc-tool">` with a `<div class="r">` for
the right side. A button that needs a small form (Upload, New document with a
format) uses `<details class="uc-pop">`, which needs no script.

## 5. Empty screens

Centred, about 64px from the toolbar:

1. A 36px outline icon in `--muted`.
2. One line: **"No &lt;things&gt; here yet."**
3. The same actions as the toolbar, **main button first**, no icons.

An extra hint line (such as which files can be dropped) is allowed below.
A search with no match and an empty "Recently deleted" show one muted line and
no buttons.

Server-rendered apps use `<div class="uc-blank">{{ico "box"}}<p>…</p><div class="actions">…</div></div>`.

## 6. Buttons

| Kind | Class | Look |
|---|---|---|
| Main | `button` | Accent fill, white text |
| Secondary | `button.quiet` | Grey fill, accent text |
| Destructive | `button.danger` | Red fill, white text |
| In a menu bar | | No fill, `--text` |

Icons: 14px, 1.6 stroke, round caps, `currentColor`. Shared names are `new`,
`import` and `box` (`{{ico "new"}}`). Export uses an upward arrow. Never emoji.

## 7. Hover, focus, motion

- Grey gets `--fill-hover`; blue gets `--accent-hover`.
- Cards and rows get an accent border.
- Nothing moves, grows, shrinks or lifts on hover or press.
- Focus shows the shared accent ring; never remove it.
- Transitions are short colour fades only, and none with reduced motion.

## 8. Tabs

One style: a row with a line under it; each tab 13px/600, muted, 8px corners;
the selected one `--tint` background with accent text. Use `nav.tabs`. No
pill-shaped segmented tab bars for navigation. (A two-option view switch such
as grid or list is a segmented control, not tabs.)

## 9. Side menu

220px, `--surface-2`, separator on the right. Entries 13px/600 with 8px
corners; selected entry `--tint` with accent text. Group labels 11px uppercase
muted. Trash, settings or a storage meter sit at the bottom. Server-rendered
apps use `uc-shell` > `uc-side` + `uc-main`.

## 10. Forms, setup and unlock screens

- Fields are filled grey; focus gives a surface background and accent ring.
- Setup and unlock screens are one centred card, about 440px wide, with no
  large icon and no heading: one explaining line, the fields, one main button.
  Use `section.card.uc-gate`.

## 11. Card choosers

A page that is a choice (File Tools, Toolbox, Diagrams templates) shows cards
instead of an empty screen. Compact chooser (Diagrams): cards at least 132px
wide, 4px column gap, 8px row gap, 10px padding, 24px icon tile, name 13px,
description 12px, grouped under 11px section labels.

## 12. Editor screens

The screen where one file is edited, as in Audio and Vector Editor.

```
[ ‹ Library ] [ file name ]  menus…            Saved [ Search commands ] [ ↑ Export ]
```

- One row under the top bar: 8px 28px padding, at least 53px high.
- Order: ‹ Library, name field (200px, filled), menus, space, save state,
  Search commands, Export.
- Library, Search commands are secondary buttons; Export is the only main one.
- Menu names have no fill until hovered.
- Right panel 300px; its headings 11px uppercase; its tabs as in section 8.
- Status bar 12px `--sans`, muted.
- Tool rail buttons are rounded squares (8px), not pills.
- On screens under 720px wide the right panel moves under the model, and the
  model keeps a fixed 300px height. Approved with the Model Library mockups
  (2026-12-09).

Library and Export are required wherever the app has a file list and an export.
Shortcuts go in the button's tooltip, not in its label.

## 13. Writing

Short, plain, from the user's side. A button says what happens. Empty screens
say what is missing. Errors say what to do. Sentence case everywhere.

## 14. Adding or changing a screen

1. Use the shared classes. If you need a pattern this file does not cover,
   show a mockup and get it approved, then add it here.
2. Run the app and look at it: empty, with content, light, dark, and about
   400px wide.
3. `go test ./...` (includes the UI check).

## 15. Workspace screens

The screen where a project with scripts, results and a plot is worked on, as in
Math Desk (approved from mockups on 2026-12-08). It is an editor screen
(section 12) with these parts:

```
[ ‹ Library ] [ name ]  File Edit View Help       Saved [ Search commands ] [ ↑ Export ]
┌ files 220px ┬ editor tabs + Run, Stop ─────────────┬ Plot | History ┐
│ Scripts     │ line numbers, text                    │ plot           │
│ Data        ├───────────────────────────────────────┤ Zoom PNG SVG   │
│             │ COMMAND WINDOW  >> input              │ Variables      │
└─────────────┴───────────────────────────────────────┴────────────────┘
Status bar: state, last run, engine memory, line and column
```

- Left: side menu (section 9) with Scripts and Data groups, size in muted text.
- Middle: editor tabs (section 8) with **Run** and **Stop** as secondary
  buttons at the right of the tab row (Export stays the one main button). Under
  it the command window: output in `--mono`, prompt `--accent`, errors `--bad`,
  warnings `--warn`, notes `--muted`.
- Right panel: 300px by default, resizable by a 6px handle on its left edge
  (240px up to 60% of the window; arrow keys when focused; double-click resets;
  the width is kept on the device). The handle shows the accent colour on hover
  and focus, nothing moves. Tabs as in section 8. Plots are redrawn at the new
  size and keep their text size.
- Menus under the menu names use one style: `--surface`, 10px corners,
  `--shadow-pop`, entries 13px, shortcuts in `--mono` muted at the right.
  "Search commands" opens the same menu with a search field.
- Plot colours come from `--plot-1` to `--plot-7` (accent, warn, good, bad and
  mixes of the tokens); never literal colours.
- Under 720px the file list is hidden and the right panel moves below the
  command window so plots stay visible.
- Names of things that need a text box (a script name) are edited in place, not
  in a dialog.

## Photo patterns (approved 2026-12-08)

Approved with the Photos mockups. Use these where a photo app needs them:

- **Photo tiles.** Square thumbnails in a grid with 4px gaps, a small
  checkbox at the top left that appears on every tile, and a heart at the
  bottom right for favourites. Day labels are 11px uppercase section labels.
- **Selection bar.** Under the toolbar, a row of buttons that act on the
  ticked photos: grey Export, the album picker and Add to album, Favourite,
  and the one red Delete. The main blue button stays in the toolbar.
- **Viewer.** The editor row from section 12 for one photo: a back button,
  the name, the date, a favourite toggle, a details button and the main
  Export. A status line at the bottom gives the position, camera and size.
  Previous and next are round buttons on the photo's edges.
- **Dialogs.** The space warning ("Not enough space") and the export choice
  are centred cards over a dimmed page, with the main button first. A
  details page is a centred card, not a dialog.
- **Unfinished panel.** A card at the top of the timeline, shown until the
  files are chosen again or discarded.

## Music patterns (approved 2026-12-08)

Approved with the Music mockups. Use these where a music or audio library needs them:

- **Player bar.** Fixed to the bottom of the window, above the content. Left:
  the cover and title. Centre: shuffle, previous, the one blue round play
  button, next, repeat; under them the position, a seek bar and the length.
  Right: volume, the queue and a secondary "Pop out" button. Its state text
  (playing in another window) is accent colour.
- **Album covers.** Cover grid with 4px gaps; an album page shows the cover
  large, its title, artist, year and length, and a grey Play button.
- **Song table.** Title with a small cover, artist, album, length and a row
  menu. The playing row's title is accent colour. A song this computer cannot
  play says so in a red line under its title.
- **Shuffle all.** A grey toolbar button with the shuffle icon, beside the blue
  "Add music". Not the main button.
- **Selection bar.** Under the toolbar when songs are ticked: the count, then
  grey buttons, with the one red Delete.
- **Side menu playlists.** Playlists are listed in the side menu with their
  counts; "New playlist" is the last entry of that group, in accent colour.
- **Dialogs.** Details, New playlist, Add to playlist and the import summary
  are centred cards over a dimmed page, with the main button first. A
  duplicate song asks "Add again" or "Skip".
- **Pop-out window.** The player only, without the top bar; it is a player,
  not a page to leave from.
- **Storage meter.** At the foot of the side menu, under Recently deleted: a
  thin bar and one line of used and free space.
- **Narrow screens.** The side menu entries wrap into rows; the player bar
  shrinks to cover, title and three buttons.

## 16. Data workspaces

The screen of an app that opens a database or a list of records (Database).
It uses the editor row of section 12 and adds these patterns; approved from
mockups on 2026-12-08.

**Layout.** Editor row, then three columns that fill the height: the schema
tree (the side menu of section 9, 220px, with a search field and group labels
Tables, Views, Indexes, Triggers), the content (tabs of section 8, then the
data), and the cell panel (the 300px right panel of section 12, tabs Value
and Row, hidden with View > Cell panel). A status bar (section 12) closes the
content column. The editor row menus are plain text buttons with no fill until
hovered; their commands are also found with Search commands (Ctrl+K).

**One main button.** Export is the main button, as in section 12. Run, Apply
filter, Cancel and the like are grey. A dialog may have one main button.

**Data grid.**
- Sticky header: the name in 12px/600, the type under it in 11px muted; click
  sorts, with an arrow. A row-number column in `--surface-2`.
- Numbers (and columns declared numeric) are right-aligned.
- NULL is a small grey italic tag, so it differs from the text "NULL" (plain
  text) and from an empty string ("empty", muted). A cut value ends in "…"
  and its size; a value too big to read shows "Text · 3 MB". A blob shows its
  kind and size ("PNG · 18 KB").
- A foreign key value is a link to the referenced row.
- Selection is an accent outline on the cell and `--tint` on a range. Arrow
  keys move, Shift extends, Ctrl+C copies tab-separated text.
- Staged edits (write mode): edited `--warn` text with a 3px `--warn-dot`
  edge on the row number, added `--good` text with a `--good-dot` edge (row
  number "+"), deleted `--bad` struck through with a `--bad-dot` edge. A cell
  is changed by Enter or F2 (Escape drops the text), Delete sets NULL.
- Everything from a file is placed as text. Never as markup.

**Write mode banner.** Under the editor row, full width, `--surface-2`, a 4px
`--warn-dot` edge on the left, shown only while write mode is on. Read only
is the default and says so in the editor row.

**Staged bar.** Above the grid, under the filter chips, shown only when
changes are staged: "N changes staged", then Discard and Review changes
(both grey). Review opens a dialog that lists the SQL that will run; its one
main button is Save changes, and a failed save keeps the dialog open with the
reason in `--bad`.

**Server connections.** A PostgreSQL or MySQL connection opens with the same
workspace. A production connection shows a red "Production" tag after its
name (`--bad-dot`, white text) and a red-edged banner under the editor row
that says it is read only until write mode is on. Turning write mode on for a
production connection asks for its name to be typed; the server checks it
too. The vault unlock and the connection form are dialogs (section 16 rules):
the form's one main button is Save, Test connection is grey, Delete is the
danger button. A weaker encryption choice shows a warning (`--warn`) in the
form. A failed test names the step (DNS, TCP, SSH, host key, TLS, login,
database) in `--bad` text; a host key that is not trusted yet is shown with
its fingerprint and a grey "Trust this host key" button.

**Filter chips.** Under the tabs: chips (`--tint`, 12px/600, a × to remove),
"Add filter" (grey) which opens an inline row of column, condition and value
fields, Columns (grey), then the pager on the right: ‹ Rows 1–200 of N ›.

**Menu popover.** A white `--surface` card with `--shadow-pop`, 8px corners,
13px entries, hover and selected `--tint`; checkable entries; a rule between
groups. Closes with Esc or a click outside.

**Dialog.** `--surface`, `--radius`, `--shadow-pop`, 17px display heading, a
body, and a footer with a rule above: the main button, then the others; the
main button is red (`button.danger`) when it destroys something. Esc and a
click outside close it. Fields are filled grey (section 10).

**Messages.** A line under the toolbar using `p.err[role=alert]` or
`p.ok[role=status]`; plain, from the user's side (section 13).

**Syntax colours.** Code in a definition or editor uses `--tk-keyword`,
`--tk-string`, `--tk-number`, `--tk-comment`, `--tk-function` from `web.CSS`.
No other literal colour.

**Narrow screens (about 400px).** The schema tree becomes a button next to the
tabs that opens the list of tables in a dialog. The editor row keeps Library,
the name and Export; the menus and Search commands are hidden and "Read only"
moves to the status bar. The cell panel is hidden.

## Pixel patterns (approved 2026-12-09)

Approved with the Pixel Editor mockups. Use these where a drawing or
animation app needs them:

- **Tool rail.** A narrow column at the left of the canvas, 56 px wide, with
  36 px rounded squares (8px corners), no labels. The active tool is
  `--tint` with accent icon. Groups are split by a short separator line. Under
  720px it becomes a row that wraps.
- **Canvas.** Pixels are drawn at a whole-number zoom with nearest-neighbour
  scaling; the canvas sits on a checkerboard drawn from `--fill` and
  `--surface`, so transparency shows. The pixel grid is a 1 px line in
  `--separator`, shown from 4× zoom. A selection is a dashed `--accent` box.
- **Palette.** A grid of eight square swatches per row, 6px apart; the chosen
  swatch has a 2px accent ring. The colour in use shows as a large square
  beside its hex field.
- **Timeline strip.** Under the canvas, one row of frame cards: a small
  picture of the frame, its number beneath, the selected card with a 2px
  accent border on a `--surface` card. A grey "Frame" button follows the last
  card. Play, speed, loop and onion skin sit on one row above it, with the
  duration in muted text at the right.
- **Export choice.** Formats are radio cards (section 10 fields), one per
  format, each with a line of plain description. The chosen card has the tint
  and an accent ring.
- **Command search.** "Search commands" opens a centred card with a search
  field and a list; Enter runs the top match, Escape closes it.

## Enforcement

`internal/uicheck` runs with `go test ./...`, so CI fails when:

- an app with a manifest does not use the shared top bar;
- a UI file gains a literal font family or `@font-face`;
- a UI file gains a literal colour;
- a UI file gains movement on hover or press;
- a UI file gains an `h1`, or a hero title.

Older files already contain some of these (mostly document and canvas
colours). `internal/uicheck/baseline.json` records their number per file. A
number may go down, never up, and a new file or new app starts at zero. Never
raise a number to make the test pass without the owner's approval.

The check reads source text. It cannot see layout, order or wording.

## Known differences still to fix

- Photo Editor, PDF Editor and Diagrams editor screens predate section 12.
- Key Vault's unlocked view has its own toolbar and a view heading.
- Docs, Sheets, Slides, Mail, Audio and Vector Editor carry their own copies of
  the toolbar and empty-screen styles instead of the shared classes.
- To-do keeps its task field and list settings in cards.
- Dialogs, menus and messages are standardised for data workspaces only (section 16); toasts and tooltips are not.
- Database: the menus Database, Edit and View, and the narrow-screen menu, hold only a few commands so far.
- Dialogs, menus, toasts and tooltips are not standardised yet (Photos has
  the patterns above).
- Dark mode and narrow screens have not been reviewed since the change.
- Colour schemes: the pages built from `internal/web` follow the dashboard's
  scheme. The stylesheets of the bundled editors (Sheets, Slides, Docs, Code,
  Email) and of Key Vault, Audio Editor, Vector Editor and Math Desk still
  read `prefers-color-scheme` and their own colours. They follow the system,
  not the chosen scheme, until they use the tokens. The `scheme` rule in
  `uicheck` records them; lower the count as each one moves over.
- Database, server connections: saved queries and history for a server are
  kept on the device with the library, not in the vault; SQL writes on a
  server are refused in the SQL tab (changes go through the grid); no CSV import
  into a server; only the public schema of PostgreSQL is listed.
