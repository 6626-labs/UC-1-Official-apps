// Collects the license texts of the packages bundled into editor.js.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const roots = ["node_modules/@codemirror", "node_modules/@lezer"];
const extra = ["node_modules/style-mod", "node_modules/w3c-keyname", "node_modules/crelt", "node_modules/@marijn/find-cluster-break"];
const dirs = [];
for (const r of roots) if (existsSync(r)) for (const d of readdirSync(r)) dirs.push(join(r, d));
for (const d of extra) if (existsSync(d)) dirs.push(d);
let out = "Third-party software bundled in editor.js\n=========================================\n";
for (const d of dirs.sort()) {
  const pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
  const file = readdirSync(d).find((f) => /^licen[cs]e/i.test(f));
  out += `\n--- ${pkg.name} ${pkg.version} (${pkg.license}) ---\n`;
  if (file) out += readFileSync(join(d, file), "utf8").trim() + "\n";
}
writeFileSync("../static/LICENSES.txt", out);
