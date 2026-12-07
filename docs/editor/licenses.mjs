// Collects the licence texts of the packages bundled into ../static.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const pkgs = [
  "prosemirror-model", "prosemirror-state", "prosemirror-view", "prosemirror-transform", "prosemirror-commands",
  "prosemirror-keymap", "prosemirror-history", "prosemirror-inputrules", "prosemirror-tables", "prosemirror-dropcursor",
  "prosemirror-gapcursor", "orderedmap", "rope-sequence", "w3c-keyname", "docx", "fflate", "nanoid", "marked",
];
let out = "Third-party software bundled in the Docs editor (app.js and chunks/)\n===================================================================\n";
for (const name of pkgs) {
  const d = join("node_modules", name);
  if (!existsSync(d)) throw new Error("missing " + name);
  const pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
  const file = readdirSync(d).find((f) => /^licen[cs]e/i.test(f));
  out += `\n--- ${pkg.name} ${pkg.version} (${pkg.license}) ---\n`;
  if (file) out += readFileSync(join(d, file), "utf8").trim() + "\n";
  else out += `Licensed under ${pkg.license}. Copyright the ${pkg.name} authors.\n`;
}
writeFileSync("../static/LICENSES.txt", out);
