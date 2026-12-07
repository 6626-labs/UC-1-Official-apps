# Docs

The word processor of the UC-1 office suite. Write letters, reports,
essays, contracts and notes on real pages, with styles, lists, tables,
pictures, footnotes, comments and track changes, and exchange them with
Word. Documents are saved on the UC-1; all editing, page layout, import and
export run in the browser of the computer the UC-1 is plugged into, so the
device only stores and serves files. No network.

## What it does

- **Library**: a grid (or list) of document cards with page previews,
  folders, sort by date edited, date created or name, search across titles
  and text, rename, duplicate, move (menu or drag onto a folder), delete to
  *Recently deleted* (restore, delete now, empty; kept 30 days), download
  as Word, Markdown, HTML or text, import by button or by dropping files.
- **New document** from templates: Blank, Letter, Resume, Report, Memo,
  Meeting notes, Essay (MLA), Invoice.
- **Pages**: Letter, A4, Legal and A5, portrait or landscape, margins;
  automatic page breaks (paragraphs split between lines, tables between
  rows, headings kept with the next paragraph), manual page breaks, zoom
  50–200 % and fit width, and a focus mode without pages.
- **Text**: paragraph styles (Title, Subtitle, Heading 1–4, Body, Quote,
  Code, Caption), fonts, sizes, bold, italic, underline, strikethrough,
  superscript, subscript, text colour, highlight, clear formatting and a
  format painter.
- **Paragraphs**: alignment, line spacing (Word multiples), space before
  and after, left and first-line indents, bulleted, numbered and checklist
  lists with nine levels, restart or continue numbering.
- **Insert**: tables (size picker, rows and columns, merge and split, header
  row and column, cell shading, column resizing), pictures (upload, paste,
  drop; resize handles; in line, wrapped left or right, centred), links,
  horizontal lines, page breaks, footnotes (at the foot of their page),
  special characters, emoji, dates, a table of contents with page numbers
  (Update button), comments with replies, resolve and delete.
- **Headers and footers** with left, centre and right parts, page number,
  page count, title and date fields, and a different first page.
- **Find and replace** (match case, whole words, regular expressions with
  `$1` groups), word, character and paragraph counts with reading time, an
  outline of the headings, spelling by the browser.
- **Track changes**: suggestions with accept and reject, one by one or all.
- **Versions**: an automatic version every ten minutes of editing (last 20
  kept), named versions (up to 50), preview and restore.
- Undo and redo, Word/Pages keyboard shortcuts (⌘/ or Ctrl+/ lists them),
  Markdown-style typing (`# `, `- `, `1. `, `[ ] `, `> `, `**bold**`,
  `*italic*`, `` `code` ``, `---`), smart quotes and dashes, autosave with
  "Saved on this UC-1" in the status bar and a clear warning when a save
  fails.
- **Import**: .docx, .odt, .md, .html, .rtf, .txt. **Export**: .docx, PDF
  (the print dialog, with pages exactly as shown), .md (a .zip with an
  images folder when there are pictures), .html (pictures embedded), .txt.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `DOCS_LISTEN` | `0.0.0.0:8080` | Listen address |
| `DOCS_STATE` | `/data` | Documents directory (the `documents` volume) |

## Run locally

```sh
go run ./docs -listen 127.0.0.1:8312 -state /tmp/docs
```

Then open http://127.0.0.1:8312/.

The editor bundle is committed in `static/` and embedded in the binary.
After changing `editor/`:

```sh
cd docs/editor
npm ci
npm run build   # writes ../static/app.js, app.css, chunks/, LICENSES.txt
npm test        # converter, track changes and search tests (node --test)
```

`app.js` and `app.css` are served with `?v=<hash>` URLs and chunks have
content-hashed names, all with `Cache-Control: immutable`, so they cross
the USB link once. Import and export code (the `docx` library, Markdown
parser, ODT and RTF readers) is in lazily loaded chunks.

## Data format

```
<state>/folders.json                 {"format":1,"folders":[{id,name,created}]}
<state>/docs/<id>/meta.json          title, folder, dates, revision, size, words,
                                     page size, card preview, deleted time
<state>/docs/<id>/document.json      the document envelope (below)
<state>/docs/<id>/text.txt           plain text, for search
<state>/docs/<id>/img/<name>         pictures (PNG, JPEG, GIF, WebP, SVG)
<state>/docs/<id>/versions.json      [{id,time,name,auto,size}]
<state>/docs/<id>/versions/<v>.json  earlier envelopes
```

Every file is written to a temporary file, synced and renamed. At start the
app removes leftover `.tmp` files, rebuilds a lost `meta.json` from its
document, drops half-created documents and empties documents deleted more
than 30 days ago.

`document.json` (format 1):

```json
{
  "format": 1,
  "page": { "size": "letter|a4|legal|a5|custom", "orientation": "portrait|landscape",
            "margins": { "top": 72, "right": 72, "bottom": 72, "left": 72 },
            "width": 612, "height": 792 },
  "font": "Helvetica Neue", "fontSize": 11,
  "header": { "left": "", "center": "", "right": "" },
  "footer": { "left": "", "center": "Page {page} of {pages}", "right": "" },
  "firstPage": { "different": false, "header": {…}, "footer": {…} },
  "comments": { "<id>": { "author": "", "time": 0, "text": "", "resolved": false,
                          "replies": [{ "author": "", "time": 0, "text": "" }] } },
  "settings": { "smartQuotes": true, "spellcheck": true, "track": false, "autoTitle": true },
  "content": { "type": "doc", "content": [ … ProseMirror nodes … ] }
}
```

Lengths are in points (1/72 in); `width`/`height` only for `custom` pages.
`content` is a ProseMirror document with these nodes:

- `paragraph` — attributes `style` (`title`, `subtitle`, `h1`–`h4`,
  `body`, `quote`, `code`, `caption`), `align`, `indent`, `first`,
  `before`, `after`, `line` (Word line-spacing multiple), `list`
  (`bullet`, `number`, `check`), `level` (0–8), `checked`, `start`
  (restart value; `-1` continues the previous list).
- `table`, `table_row`, `table_cell`, `table_header` (`colspan`,
  `rowspan`, `colwidth` in pixels, `background`).
- `image` (`src` = `img/<name>`, `alt`, `width`, `height` in pixels,
  `align`: `inline`, `left`, `right`, `center`), `footnote` (`text`),
  `hard_break`, `horizontal_rule`, `page_break`, `toc` (`entries`:
  level, text, page).
- Marks: `strong`, `em`, `underline`, `strike`, `sup`, `sub`, `code`,
  `link` (`href`), `color`, `highlight` (`color`), `font` (`family`),
  `size` (points), `comment` (`id`), `ins` and `del` (`id`, `author`,
  `time`).

## API

All JSON, relative to the app. Writes need `Content-Type:
application/json` (pictures: `image/*`) and are refused cross-site.

| Method and path | Does |
| --- | --- |
| `GET api/library` | folders, documents, recently deleted |
| `GET api/search?q=` | documents whose title or text match (50 at most) |
| `POST api/docs` | create from `{title, folder, doc, text, preview, words, page}` |
| `GET api/docs/{id}` | `{meta, doc}` |
| `PUT api/docs/{id}` | autosave; `base` must be the current revision unless `force` |
| `POST api/docs/{id}/rename`, `/move`, `/duplicate`, `/delete`, `/restore`, `/purge` | library actions |
| `POST api/trash/empty` | empty Recently deleted |
| `POST api/docs/{id}/images` | store a picture (raw body), returns `{src}` |
| `GET api/docs/{id}/img/{name}` | a picture (sandboxed) |
| `GET/POST api/docs/{id}/versions`, `GET …/versions/{v}`, `POST …/{v}/restore`, `POST …/{v}/delete` | versions |
| `POST api/folders`, `POST api/folders/{id}/rename`, `/delete` | folders |

## Limits

- A document holds up to 6 MB of JSON (text and structure; a 100-page
  report is under 1 MB), a picture up to 8 MB, 400 pictures per document,
  5000 documents, 200 folders.
- Pictures are not deleted when removed from a document (undo and versions
  may still need them); they go with the document when it is deleted.
- Track changes records text insertions and deletions; formatting changes,
  new paragraphs and joins are applied directly.
- Footnotes and comments are plain text. Headers and footers are text with
  fields (no pictures).
- Word import maps formatting onto the styles above; text boxes, shapes,
  charts, equations, columns, sections with different page setups, and
  endnotes (imported as footnotes) are not kept.
- If the same document is open in two windows, the second save is refused
  and the editor asks which version to keep.
