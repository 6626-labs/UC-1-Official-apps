// Builds the editor into ../static: app.js and app.css (entry, loaded with
// a ?v=hash URL) and chunks/*.js (lazily loaded, content-hashed names).
import { build } from "esbuild";
import { rmSync, mkdirSync } from "node:fs";

rmSync("../static/chunks", { recursive: true, force: true });
mkdirSync("../static", { recursive: true });
await build({
  entryPoints: { app: "src/main.js" },
  bundle: true,
  splitting: true,
  format: "esm",
  minify: true,
  target: "es2022",
  legalComments: "none",
  outdir: "../static",
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  metafile: false,
  logLevel: "warning",
});
await import("./licenses.mjs");
