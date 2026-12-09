#!/usr/bin/env python3
"""Bundle Octave's own .m library plus Math Desk's shims for the engine.

  build_bundle.py <octave-7.2.0/scripts> ../static/vendor/octave/mfiles.json.gz

Keys are paths under the engine's /usr/src/octave/m. The shims go into
mathdesk/, which the engine puts first on the load path.
"""
import gzip, json, os, sys

scripts, out = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.abspath(__file__))
bundle = {}
for d, _, files in os.walk(scripts):
    for f in sorted(files):
        if f.endswith(".m"):
            p = os.path.join(d, f)
            with open(p, encoding="utf-8", errors="replace") as h:
                bundle[os.path.relpath(p, scripts)] = h.read()
for f in sorted(os.listdir(os.path.join(here, "shim"))):
    with open(os.path.join(here, "shim", f), encoding="utf-8") as h:
        bundle["mathdesk/" + f] = h.read()
with gzip.GzipFile(out, "wb", 9, mtime=0) as g:
    g.write(json.dumps(bundle, separators=(",", ":")).encode())
print(len(bundle), "files ->", out, os.path.getsize(out), "bytes")
