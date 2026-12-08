# Toolbox

Offline utilities. Hashes, certificates and JWT verification run on the device;
the rest run in the host browser. Nothing typed in is stored.
The full plan is in [DESIGN.md](DESIGN.md).

Add a tool: one `tool(...)` entry in a `static/tools-*.js` file, with test
vectors in `tools_test.mjs`.

    go test ./toolbox && (cd toolbox && node --test tools_test.mjs)

Not done yet: file hashing, CSRs and key matching, barcodes,
favourites and saved items, paste detection, catalog entry and `build.sh`.
