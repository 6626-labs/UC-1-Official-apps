# Model Library

Your 3D models on the UC-1, checked and measured before you print them.
Open STL and 3MF files to see their size and volume, check that they are
watertight and fit your printer's bed, measure distances on the surface, and
export a plain text report. No CAD program and no network.

**It must not be the only copy.** This UC-1 is not a backup. Keep another
copy of anything you cannot lose.

## What it does

- **Import:** choose files with Import, or drop them on the page. The browser
  reads each model, makes a preview and sends the file in parts. Interrupted
  imports continue where they stopped when you choose the same file again.
  Exact duplicates are skipped.
- **Folders:** group models into folders. A model is in one folder at a time.
  Deleting a folder keeps its models.
- **Viewer:** turn, zoom and reset the model; show it as a wireframe.
- **Info:** bounding box, volume, surface area, triangle and vertex counts,
  format and units.
- **Check:** whether the model is watertight, whether its faces point the
  right way, whether it has zero-area triangles, and whether it fits the
  chosen printer bed (Prusa MK4, Creality Ender 3 or Bambu Lab A1).
- **Measure:** click two points on the surface to get the distance and its
  X, Y and Z parts.
- **Report:** Export saves the Info, Check and measurements as a `.txt` file.
- **Recently deleted:** 30 days, then removed for good when the app next opens.

## Limits

- Models are drawn by the host computer's browser. Unplugging the UC-1 closes
  the viewer; the library stays on the device.
- The app checks and measures. It does not slice, repair, edit, scale or print.
- Only STL (binary and ASCII) and single 3MF files are read. Colour and
  texture in 3MF are ignored. OBJ, STEP and GCODE are refused.
- Files up to 200 MB.
- 3MF needs a browser with `DecompressionStream` (current Chrome, Edge,
  Firefox or Safari).
- STL files do not declare units. They are shown as millimetres and marked
  as assumed.
- Measurements are not saved with the model; export the report to keep them.

## For developers

- Go server in `models/*.go`; the browser code is in `models/static/`:
  `mesh.js` (parsing and maths, tested by `node --test models/mesh.test.js`),
  `render.js` (WebGL 2 view), `app.js` (library and viewer pages).
- Nothing is downloaded at run time; there are no third-party scripts.
- Tests: `go test ./models/`. The UI rules are checked by
  `go test ./internal/uicheck/`.
