// Builds the browser bundle into ../static: slides.js (entry, ES module),
// slides.css and lazily loaded chunks/ (editor, presenter, .pptx import
// and export with JSZip and PptxGenJS). Then collects the licences.
import { build } from "esbuild";
import { rmSync, mkdirSync, readdirSync, renameSync, existsSync } from "node:fs";

const out = "../static";
rmSync(out + "/chunks", { recursive: true, force: true });
for (const f of ["slides.js", "slides.css"]) rmSync(out + "/" + f, { force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { slides: "src/main.js" },
  bundle: true,
  splitting: true,
  format: "esm",
  minify: true,
  target: "es2021",
  platform: "browser",
  legalComments: "none",
  outdir: out,
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  assetNames: "chunks/[name]-[hash]",
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  logLevel: "warning",
});
// esbuild names the entry's CSS after the entry.
if (!existsSync(out + "/slides.css")) {
  const css = readdirSync(out).find((f) => f.endsWith(".css"));
  if (css) renameSync(out + "/" + css, out + "/slides.css");
}
await import("./licenses.mjs");
