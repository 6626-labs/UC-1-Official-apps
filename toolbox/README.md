# Toolbox

Offline tools for data, security, barcodes, legal, accounting, journalism and
more. Most run in the host browser; cryptography, certificates, barcodes,
regular expressions and a few formats run on the device. Only what you
explicitly save is stored: favourites, recents, saved items, the custody log
and the receipt key.

The plan is in [DESIGN.md](DESIGN.md).

Add a tool: one `tool(...)` entry (or `{id, group, name, render}`) in a
`static/g-*.js` file, with test vectors in a `*.test.mjs` file.

    go test ./toolbox && (cd toolbox && node --test *.test.mjs tools_test.mjs)

Not included, because each needs a library that is not vendored:
signature checking of `.p7s`/`.p7m` files and RFC 3161 tokens, drawing PDF417
and Aztec codes, `.msg` files, CVSS 4.0, and modern (AES) PKCS#12 files.
