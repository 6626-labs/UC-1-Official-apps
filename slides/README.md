# Slides

The presentation app of the UC-1 office suite: a Keynote-like editor with
themes, layouts, charts, tables, transitions, builds, a presenter view and
PowerPoint import and export.

The UC-1 only stores and serves bytes: the deck library, each deck's JSON,
its pictures and videos, library thumbnails and version snapshots. Editing,
presenting, rendering thumbnails and converting `.pptx` files all run in the
browser of the computer the UC-1 is plugged into. The app has no network
access.

## Features

- **Library**: a grid of deck cards (first-slide thumbnails rendered in the
  browser and uploaded as small JPEGs), folders, search over titles and deck
  text, sort, rename, duplicate, move (menu or drag onto a folder), delete to
  Recently deleted (kept 30 days), restore, delete for good.
- **New deck** from templates (Blank, Pitch deck, Project update, Quarterly
  business review, Lesson, Portfolio, Report) in any of 10 themes (White,
  Black, Gradient, Minimal serif, Bold colour, Corporate blue, Warm, Dark
  tech, Slate, Fresh), 16:9 or 4:3.
- **Editor**: navigator with lazily drawn thumbnails, multi-select,
  drag-to-reorder, duplicate, delete, skip, sections; light table; canvas with
  text boxes (font, size, bold/italic/underline/strike, colour, highlight,
  alignment, line spacing, bullets and numbering with levels, shrink-to-fit
  and grow-to-fit), 37 shapes with solid or gradient fill, border, shadow,
  opacity and corner radius, lines and arrows (straight, elbow, curved), icons
  and emoji, pictures (upload, paste, drag; crop, mask to a shape, replace),
  short videos, tables (rows/columns, merge, styles), charts (column, bar,
  line, area, pie, doughnut; editable data, paste from a spreadsheet).
- **Object handling**: select, shift/marquee multi-select, move, resize
  (Shift keeps proportions), rotate, smart guides and snapping to objects and
  the slide, align and distribute, group, lock, z-order, copy and paste (also
  between decks), Alt-drag to copy, arrow-key nudge, deep undo and redo.
- **Themes**: change the theme of the whole deck (placeholders move into the
  new layouts), edit the theme's 10 colours and heading/body fonts, 10 layouts
  per theme, per-slide backgrounds (colour, gradient, picture), slide size
  16:9, 4:3 or custom.
- **Animation**: transitions (fade, dissolve, push, move in, zoom) and builds
  (appear, fade, fly, scale; in and out) with order, on click / with previous /
  after previous, delay and duration, with preview.
- **Present**: full-screen slideshow with keyboard and clicker keys (arrows,
  Space, PageUp/PageDown, B/W black and white screen, number + Enter to jump,
  Esc), presenter view in a second window (current and next slide, notes,
  elapsed timer, clock, slide count) synced over a BroadcastChannel, rehearse
  mode that records per-slide timings.
- Speaker notes, find and replace across the deck (and notes), spell check
  by the browser, zoom and fit.
- **Import**: `.pptx`, pictures as a new deck, `.uc1slides`. **Export**:
  `.pptx`, PDF through the print dialog (slides, notes pages, handouts with 3
  or 6 per page), PNG of the current slide, `.uc1slides`.
- Autosave with a "Saved on this UC-1" indicator, retries and a warning when
  saving fails, conflict detection between windows, versions (an automatic
  snapshot every 10 minutes of editing, last 20 kept, plus up to 30 named
  ones; restore).

## Run locally

```sh
go run ./slides -listen 127.0.0.1:8314 -state /tmp/slides
```

Open http://127.0.0.1:8314/.

| Flag | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `-listen` | `SLIDES_LISTEN` | `127.0.0.1:8314` | Listen address |
| `-state` | `SLIDES_STATE` | `slidesdata` | Data directory |
| `--health` | | | Exit 0 when `/healthz` answers |

## Browser bundle

The source is in `editor/src` (vanilla JS, no framework). `npm run build`
bundles it with esbuild into `static/`: `slides.js` (entry, ES module),
`slides.css` and `chunks/` (the editor, presenter, `.pptx` import and export,
loaded only when used), and writes `static/LICENSES.txt`. The output is
committed; `npm ci && npm run build` reproduces it exactly.

```sh
cd slides/editor
npm ci
npm run build
npm test        # node --test: model, themes and layouts, pptx round trip
```

Bundled third-party code (in the lazily loaded `.pptx` export chunk):
PptxGenJS (MIT) and JSZip (dual MIT/GPL-3.0, used under MIT) with its
dependencies pako (MIT and Zlib), lie, immediate, setimmediate,
readable-stream, safe-buffer, string_decoder, core-util-is, isarray,
process-nextick-args, util-deprecate (MIT) and inherits (ISC). The `.pptx`
importer is our own reader over JSZip and a small XML parser.

## HTTP API

All JSON writes require `Content-Type: application/json`; cross-site writes
are refused. Decks are kept per platform user (`X-Platform-User-Id`).

| Method and path | Does |
| --- | --- |
| `GET api/library` | Folders and deck entries (also deleted ones) |
| `POST api/decks?folder=` | New deck; body is the deck JSON, `X-Deck-Meta` header holds URL-encoded `{title, slides, text}` |
| `GET api/decks/{id}` | Deck JSON; `X-Revision` header |
| `PUT api/decks/{id}?rev=&force=` | Save; 409 if another window saved since `rev` |
| `POST api/decks/{id}/update` | `{title?, folder?}` |
| `POST api/decks/{id}/duplicate`, `/delete`, `/restore`, `/purge` | Library actions |
| `POST api/trash/empty` | Empty Recently deleted |
| `PUT/GET api/decks/{id}/thumb` | Library thumbnail (PNG/JPEG/WebP, 512 KB) |
| `PUT api/decks/{id}/media/{name}?offset=&size=` | Media upload in chunks of up to 4 MB |
| `GET api/decks/{id}/media/{name}` | Media, with Range support |
| `GET/POST api/decks/{id}/versions`, `GET …/versions/{vid}`, `POST …/{vid}/restore`, `…/{vid}/delete` | Versions |
| `GET api/decks/{id}/export` | `.uc1slides` archive (streamed ZIP) |
| `POST api/import`, `PUT api/import/{token}?offset=&size=`, `POST api/import/{token}/done` | Import a `.uc1slides` archive in chunks |
| `POST api/folders`, `…/{id}/rename`, `…/{id}/delete` | Folders |

Limits: deck JSON 6 MB, a picture 16 MB, a video 64 MB, media per deck
320 MB, archive 400 MB, 2000 decks and 200 folders per person.

## Data on the device

```
<state>/users/<sha256(user id)[:24]>/
  library.json                 {format:1, folders:[…], decks:{id: entry}}
  decks/<id>/deck.json         the deck (format below)
  decks/<id>/thumb.jpg         library thumbnail
  decks/<id>/media/<name>      pictures and videos, immutable, named <random>.<ext>
  decks/<id>/versions/         versions.json and <vid>.json snapshots
  uploads/<token>.part         an archive being imported
```

Every write is atomic (temporary file, fsync, rename, fsync of the folder);
`*.tmp` and `*.part` leftovers are removed at start. Media nobody references
any more (deck or snapshot) are removed an hour after upload, when an
automatic snapshot is taken.

## Deck format (version 1)

Positions and sizes are stage units, 144 per inch (16:9 is 1920 × 1080 =
13.333 × 7.5 in); font sizes and line widths are points (2 units each).
Colours are `#RRGGBB` or a theme key (`bg`, `bg2`, `tx`, `tx2`, `a1`…`a6`),
so a theme change recolours the deck. Fonts are a name or `+h`/`+b` (theme
heading/body font).

```js
{
  format: 1, title, created,
  size: { w, h },
  theme: { id, name, colors: { bg, bg2, tx, tx2, a1…a6 }, fonts: { h, b },
           style: { align, titleSize, heroSize, bodySize, titleBold, titleColor }, bg: Fill },
  slides: [{
    id, layout,             // title | titleContent | section | twoContent | comparison |
                            // titleOnly | bigNumber | quote | pictureCaption | blank
    hidden?, section?,      // skip when presenting; a section starts here
    notes, bg?: Fill, noDeco?, rehearsed?,
    transition: { type: none|fade|dissolve|push|move|zoom, dur, dir?: l|r|t|b },
    builds: [{ id, obj, kind: in|out, fx: appear|fade|fly|scale, start: click|with|after, dur, delay, dir }],
    objects: [Object]
  }]
}
Fill   = { type: "none" } | { type: "solid", color, alpha? }
       | { type: "grad", kind?: "radial", angle (CSS degrees), stops: [{ pos 0–1, color, alpha? }] }
       | { type: "image", media, fit: cover|contain|stretch }      // backgrounds
Line   = { color, w (pt), dash: solid|dash|dot|dashDot|longDash, head, tail, alpha? }
Shadow = { x, y, blur, color, alpha }
Text   = { paras: [Para], valign: t|m|b, fit: none|shrink|grow, scale?, inset: [l,t,r,b],
           defaults: { size, font, color, b?, i?, align? } }
Para   = { runs: [{ t, b?, i?, u?, s?, color?, hl?, font?, size?, sup? }], align?, list?: bullet|number, lvl?, lh?, sb?, sa? }

Object (all): { id, type, x, y, w, h, rot, flipH?, flipV?, opacity?, locked?, ph? }
  text   { text: Text, fill?, line? }
  shape  { shape (OOXML preset name), prst?, fill, line, shadow, radius?, adj?, text: Text }
  line   { a: {x,y}, b: {x,y}, line: Line, curve?: elbow|curved }
  image  { media, crop?: {l,t,r,b}, mask?: shape name, radius?, line?, shadow?, natural?, alt?, fit? }
  video  { media, autoplay?, loop?, muted?, fit? }
  table  { cols: [w], rows: [h], cells: [[{ paras, fill?, span?: [rows, cols], merged?, align?, valign? }]],
           style: { header, band, firstCol, accent, size, border?, borderW? } }
  chart  { chart: column|bar|line|area|pie|donut, data: { cats: [], series: [{ name, values, color? }] },
           title, legend: none|b|r, labels, grid, stacked, pointColors?, fontScale? }
  icon   { icon, color, strokeW?, filled? }
  group  { children: [Object] }       // children in slide coordinates
```

`ph` marks a layout placeholder (`title`, `subtitle`, `body`, `body2`,
`sub1`, `sub2`, `num`, `caption`, `quote`, `attrib`, `pic`). A newer format
number is refused with a message; older ones are migrated when opened.

## Known limits

- `.pptx` export: builds (animations) are not written; groups are flattened;
  SmartArt, WordArt and embedded fonts are not supported. Transitions, theme
  colours and fonts, gradients, crops, masks, tables, native charts, notes,
  sections and hidden slides are.
- `.pptx` import: custom geometry becomes a rectangle, EMF/WMF/TIFF pictures
  are skipped, animations are not read, theme decorations of other decks
  arrive as ordinary shapes. Placeholder styles inherited from the layout and
  master are resolved.
- PDF pages are made with the browser's print dialog ("Save as PDF").
  Importing PDF pages as pictures is not supported.
- Full screen needs the dashboard frame to allow it; otherwise the show fills
  the frame (open the app in its own tab for full screen).
- Library thumbnails need a browser that can draw SVG `foreignObject` on a
  canvas (Chrome, Edge, Firefox); without it the card shows the deck initial.
