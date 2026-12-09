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
- Dialogs, menus, toasts and tooltips are not standardised yet (Photos has
  the patterns above).
- Dark mode and narrow screens have not been reviewed since the change.
