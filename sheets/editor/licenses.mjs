// Collects the license texts of the packages bundled into static/*.js.
// Only fflate is bundled (into xlsx.js); everything else is our own code.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const bundled = ['node_modules/fflate'];
let out = 'Third-party software bundled in Sheets (static/xlsx.js)\n======================================================\n';
for (const d of bundled) {
  const pkg = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'));
  const file = readdirSync(d).find((f) => /^licen[cs]e/i.test(f));
  out += `\n--- ${pkg.name} ${pkg.version} (${pkg.license}) ---\n`;
  if (file) out += readFileSync(join(d, file), 'utf8').trim() + '\n';
}
writeFileSync('../static/LICENSES.txt', out);
