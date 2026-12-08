# Vector Editor

A vector drawing app. All drawing happens in the browser; the device stores
documents, the last 20 saved versions and uploaded fonts. No network, no AI.

## What is in it

- **Draw:** pen (add, delete, convert and continue), curvature, pencil, brush
  (round, calligraphic, pattern, pen pressure), blob brush, eraser, rectangle,
  rounded rectangle, ellipse, polygon, star, line, arc, spiral, grid.
- **Edit:** selection, points, lasso, select same, move, scale, rotate,
  reflect, shear, distort, perspective, warp, transform again and each, group,
  isolate, lock, hide, align, distribute, smart guides, shape builder,
  scissors, knife, join, smooth, simplify, outline stroke, offset path.
- **Combine:** unite, subtract, intersect, exclude, divide, trim, merge, live
  boolean groups, compound paths, clipping masks, blends.
- **Appearance:** several fills and strokes, caps, joins, dashes, arrowheads,
  inside and outside strokes, width profiles, linear and radial gradients,
  patterns, opacity, blend modes, shadow, glow, blur, round corners.
- **Type:** point, area and linked boxes, text on a path, kerning, ligatures,
  tracking, leading, outlines. Noto Sans, Serif and Mono, plus your own fonts.
- **Organise:** artboards, layers and sublayers, symbols, global colours,
  graphic styles, templates, rulers, guides, grid, pixel preview, measure,
  history, command search, remappable shortcuts, folders.
- **Also:** icon sets and favicon bundle, charts from CSV, picture tracing.
- **Files:** opens SVG, PDF (and AI files holding PDF data), DXF, PNG, JPEG,
  WebP and its own `.vec`; writes SVG, PNG, JPEG, WebP, PDF, DXF and `.vec`.

Imported SVG is parsed into an inert document and only known shapes and values
are copied out.

## Not built

CMYK and colour profiles, gradient mesh and freeform gradients, perspective
grid, layout constraints, EPS, OpenType features beyond ligatures and kerning,
complex-script shaping, an on-canvas width tool, 3D.

Simpler than the usual:

- PDF export leaves out shadows, glows and blurs, and applies a group's opacity
  to each member. PDF import reads paths only: no text, pictures, gradients or
  clipping.
- SVG import approximates stretched radial gradients and skips patterns,
  filters and masks.
- SVG and PDF export text as outlines. DXF export turns curves into polylines.
- Linked text boxes and text on a path have no on-canvas handles.
- Undo keeps whole-document snapshots.
- The file library is this app's own; apps do not share storage.

Nothing has been measured on UC-1 hardware, or tried with a drawing tablet.

## Libraries and fonts

See `static/vendor/SOURCE.txt`. Fonts under `static/faces` and `static/fonts`
carry their licences beside them.

    go test ./vectoreditor && (cd vectoreditor && node --test model.test.mjs)
