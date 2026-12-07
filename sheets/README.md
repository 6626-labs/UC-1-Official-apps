# Sheets

The spreadsheet of the UC-1 office suite. Workbooks, their versions and
Recently deleted are kept on the device; everything else (the grid, the
formula engine, charts, Excel import and export) runs in the host
computer's browser from a bundle embedded in the app. No network.

## What it does

- **Library**: workbook cards with previews, grid or list view, search,
  sort by date or name, one level of folders, rename, duplicate, move,
  download as Excel, Recently deleted (restore, delete permanently; purged
  after 30 days), drag a file onto the library to import it.
- **Templates** for a new workbook: Blank, Budget, Invoice, Expense report,
  Project tracker, Loan calculator, Sales dashboard.
- **Grid**: a canvas grid over a native scroll area that draws only what is
  visible (100,000 rows scroll at well under a millisecond per frame).
  Frozen rows and columns, merged cells, hidden and filtered rows, row and
  column resizing and auto-fit, zoom (25–400 %), gridlines on or off.
- **Formulas**: own parser and evaluator with a dependency graph and
  incremental recalculation, A1 and absolute references, ranges, whole
  rows and columns, cross-sheet references (`'Sheet 2'!A1`), defined names,
  dynamic arrays that spill (`FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`, …,
  `#SPILL!` when blocked), `LET` and `LAMBDA` (`MAP`, `REDUCE`, `SCAN`,
  `BYROW`, `BYCOL`, `MAKEARRAY`), circular reference detection (`#CIRC!`).
  About 435 functions: math, statistics and distributions, text (with
  `TEXTSPLIT`, `TEXTBEFORE/AFTER`, `REGEX*`), date and time, lookup
  (`VLOOKUP`, `HLOOKUP`, `XLOOKUP`, `INDEX`, `MATCH`, `XMATCH`, `OFFSET`,
  `INDIRECT`), financial (`PMT`, `NPV`, `IRR`, `XNPV`, `XIRR`, `RATE`,
  depreciation, …), information, logical, engineering and database
  functions.
- **Editing**: in-cell editor and formula bar with coloured references,
  point-and-click references (mouse and arrow keys), function autocomplete
  and argument hints, F4 to cycle `$`, auto-closing parentheses; Excel
  keyboard navigation; fill handle (numbers, dates, weekdays, months, text
  with numbers, formulas); copy, cut and paste within Sheets (formulas move
  like Excel) and to/from Excel, Google Sheets and Numbers (TSV plus an HTML
  table with formatting); paste special (values, formulas, formats,
  transpose, skip blanks); drag the selection border to move cells; insert,
  delete, hide and unhide rows and columns; deep undo and redo (500 steps).
- **Formatting**: number formats (general, number, currency with symbol
  choice, accounting, percent, scientific, fraction, dates, times,
  durations, any custom Excel code such as `#,##0.00;[Red](#,##0.00)`),
  font, size, bold, italic, underline, strikethrough, colours, borders (all
  styles), alignment, wrap, rotation, indent, format painter, clear
  formats, cell styles, table styles with banded rows.
- **Data**: multi-level sort, filters (value checklist with search, and
  conditions), find and replace (regular expressions, in formulas or
  values, one sheet or all), conditional formatting (highlight rules,
  top/bottom, above/below average, duplicates, dates, formulas, colour
  scales, data bars, icon sets), data validation (lists with an in-cell
  dropdown, numbers, dates, times, text length, custom formulas, input and
  error messages), remove duplicates, text to columns, pivot tables (rows,
  a second row field, columns, one or two values with sum, count,
  average, min or max; refreshable), notes.
- **Charts** (SVG): column, bar, line, area, pie, donut, scatter (with
  trendline) and column-and-line combo; title, legend position, data
  labels, stacking, axis range and titles, series colours; move and resize
  on the sheet; they redraw when the data changes.
- **Import**: .xlsx (values, formulas with shared formulas expanded, styles,
  number formats, merges, column widths, row heights, frozen panes, hidden
  rows, columns and sheets, tab colours, defined names, print area,
  validation, conditional formatting, notes, filters, charts best effort),
  .csv/.tsv (encoding and delimiter detection), .ods (values, formulas,
  merges, basic formats).
- **Export**: .xlsx with the same features (newer functions get Excel's
  `_xlfn.` prefix), CSV of a sheet, and print or PDF through the browser's
  print window (print area, orientation, fit to width, gridlines, headings,
  repeated header rows, charts).
- **Saving**: autosave a second after a change, shown as “Saved on this
  UC-1”, with a warning and retries when it fails. Versions: an automatic
  one when editing starts (at most every 15 minutes, last 20 kept) and
  named ones; restoring keeps the current state as a version first.

## How workbooks are stored

Per person (`X-Platform-User-Id`), under `users/<hash>/`:

```
index.json                         folders and the workbook list (format 1)
books/<id>/snap-<rev>.gz           gzipped JSON snapshot of the workbook
books/<id>/journal.ndjson          autosave patches since the snapshot
books/<id>/thumb.png               library preview
books/<id>/versions/<vid>.gz       saved versions (snapshot + journal)
books/<id>/versions/<vid>.ndjson
```

Autosave sends only the cells and settings that changed as a small JSON
patch, appended to the journal with `fsync` (one line per patch, numbered
by revision). When the journal passes 4 MB, or after structural changes
(row insertion, sorting), the browser sends a new gzipped snapshot in
pieces of at most 3.5 MB (the platform proxy caps requests at 8 MB); the
device swaps it in and drops the journal lines it covers. Every request
carries the revision and generation it is based on, so a second window
cannot silently overwrite the first. A torn last journal line after a
power cut is ignored; leftover temporary files are removed at start. The
device never parses workbooks: it stores and serves bytes.

Limits: 64 MB per compressed snapshot, 1 MB per patch, 16 MB journal,
2,000 workbooks and 200 folders per person, 20 automatic and 30 named
versions per workbook.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `SHEETS_LISTEN` | `0.0.0.0:8080` | Listen address |
| `SHEETS_STATE` | `/data` | Data directory (the `workbooks` volume) |

## Run locally

```sh
go run ./sheets -listen 127.0.0.1:8313 -state /tmp/sheets
```

Then open http://127.0.0.1:8313/.

## Browser bundle

The source is in `editor/`; `npm run build` writes `static/sheets.js`,
`static/sheets.css`, the lazily loaded converter `static/xlsx.js` (fflate,
.xlsx and .ods) and `static/LICENSES.txt`. The build output is committed.

```sh
cd sheets/editor && npm ci && npm run build   # rebuild the bundle
npm test                                      # node --test: engine, formats, xlsx round trip
```

The tests use ExcelJS (a dev dependency, not bundled) to write workbooks
that Sheets imports, exports and imports again, and to read what Sheets
writes.

## Known limits

- One person editing a workbook at a time (a second window is told to
  reload); no live collaboration.
- Custom data validation formulas see the cell's previous value.
- Dynamic-array formulas are exported as array formulas (`{=…}` in older
  Excel); structured table references (`Table1[Col]`), 3-D references
  (`Sheet1:Sheet3!A1`), R1C1 entry, sparklines, images and macros are not
  supported. Charts from Excel import as the closest Sheets chart type.
- Whole-column references are evaluated over the used rows.
