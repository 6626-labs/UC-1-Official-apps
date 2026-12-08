# Toolbox

Offline utilities, run in the host browser. Nothing typed in is stored or sent.
The full plan is in [DESIGN.md](DESIGN.md).

Add a tool: one `tool(...)` entry in a `static/tools-*.js` file, with test
vectors in `tools_test.mjs`.

    go test ./toolbox && (cd toolbox && node --test tools_test.mjs)

Not done yet: device-side certificates, JWT verification and hashes, barcodes,
favourites and saved items, paste detection, catalog entry and `build.sh`.
