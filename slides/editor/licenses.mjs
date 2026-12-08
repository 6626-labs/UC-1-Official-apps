// Collects the licence texts of the packages bundled into the chunks.
// JSZip is dual licensed (MIT or GPL-3.0); Slides uses it under MIT.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const bundled = ["pptxgenjs", "jszip", "pako", "lie", "immediate", "readable-stream", "core-util-is", "inherits", "isarray", "process-nextick-args", "safe-buffer", "string_decoder", "util-deprecate", "setimmediate"];
let out = "Third-party software bundled in Slides (static/chunks)\n=====================================================\n";
out += "\nJSZip is offered under MIT or GPL-3.0-or-later; Slides uses it under the MIT licence.\npako is MIT and Zlib licensed.\n";
for (const name of bundled) {
  const d = join("node_modules", name);
  if (!existsSync(d)) continue;
  const pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
  const file = readdirSync(d).find((f) => /^licen[cs]e/i.test(f));
  out += `\n--- ${pkg.name} ${pkg.version} (${pkg.license}) ---\n`;
  if (file) out += readFileSync(join(d, file), "utf8").trim() + "\n";
  else out += `License: ${pkg.license}. Copyright: ${typeof pkg.author === "string" ? pkg.author : (pkg.author && pkg.author.name) || "the authors"}.\n`;
}
writeFileSync("../static/LICENSES.txt", out);
