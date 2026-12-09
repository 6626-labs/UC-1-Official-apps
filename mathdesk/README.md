# Math Desk

Technical computing in the browser: matrices, scripts, plots and the Octave
(MATLAB-style) language. Calculations run in your computer's browser, in a
worker, so the Stop button always works. The UC-1 stores projects (scripts,
data files, the last 20 saved versions) and nothing is calculated on it.
No network, no AI.

Math Desk is **not** MATLAB and does not claim to run all `.m` files. The name
MATLAB belongs to MathWorks.

## What is in it

- **Workspace:** editor with tabs, command window with history, variables list
  with an inspector, files, resizable plot panel (design: `UI.md` section 15).
- **Language and maths:** GNU Octave 7.2: matrices, complex numbers, linear
  algebra, statistics, polynomials, root finding (`fzero`), optimisation
  (`fminsearch`), integration (`quad`), differential equations (`ode45`),
  FFT (our own `fft`, `ifft`, `fft2`, `ifft2`: the engine has no FFTW), CSV
  (`csvread`, `csvwrite`) and the old `.mat` formats (`-mat`, `-v6`).
- **Plots:** `plot`, `semilogx/y`, `loglog`, `scatter`, `bar`, `hist`,
  `histogram`, `surf`, `mesh`, `contour`, `title`, `xlabel`, `ylabel`,
  `zlabel`, `legend`, `grid`, `axis`, `xlim`, `ylim`, `hold`, `figure`, `clf`,
  `close`. One plot at a time (`subplot` says so). Zoom, turn a surface by
  dragging, export PNG or SVG.
- **Errors:** messages carry the line and column.

## What is not built yet

- Built-in help for every function (`help sin`): Octave's help needs
  `makeinfo`; we will generate our own help text.
- Reading compressed `-v7` `.mat` files (the MATLAB default).
- The signal and control toolkits (`butter`), symbolic maths, units, notebook
  view, several plots (`subplot`), serial data from hardware.
- Output without a final newline appears with the next line.

## How it works

`main.go` and `store.go` are a small Go server (projects as folders of JSON and
SHA-256 named data files, as in Audio Editor). Everything else is in `static/`:

| File | What |
|---|---|
| `workspace.js`, `app.js` | the screens |
| `engine-worker.js`, `engine.js` | the Octave engine in a worker; Stop ends the worker and starts a new one |
| `plotview.js` | draws the figure the engine sends, as SVG |
| `vendor/octave/` | the engine: `octave.wasm.gz` (WebAssembly), `octave.js` (glue), `octave.data`, `mfiles.json.gz` (Octave's .m library plus `engine/shim`) |

`engine/shim/*.m` are our own Octave files, first on the load path: variables
list, plotting (`plot.m` and the others send a JSON line the page draws),
`fft`. `engine/build_bundle.py` packs them with Octave 7.2.0's `scripts/`
directory; `engine/patch_glue.py` removes the one thing the glue needs that the
page policy forbids (JavaScript eval).

The page policy allows WebAssembly (`'wasm-unsafe-eval'`, approved for this app
and for PDF Editor) but not JavaScript eval, and no network. A script from
someone else cannot reach the page, other apps or the network.

## Licence and source

The app is under the GNU GPL because it contains GNU Octave. Octave 7.2.0
(https://octave.org) was compiled to WebAssembly by the `octave-wasm` build
recipe of Richard Lincoln (npm `@liudonghua123/octave-wasm` 0.0.1, BSD-3-Clause
for the recipe; Octave itself is GPL-3.0-or-later). The Octave source for the
.m files is https://ftp.gnu.org/gnu/octave/octave-7.2.0.tar.xz. A Corresponding
Source offer for the compiled engine: build it from that recipe and tarball.

## Build and test

```
go test ./mathdesk
node --test mathdesk/plot.test.mjs
podman build --platform linux/arm64 -f mathdesk/Containerfile -t uc1-mathdesk .
```

Memory budget on the device: idle under 15 MB, limit 64 MB (the server only).
