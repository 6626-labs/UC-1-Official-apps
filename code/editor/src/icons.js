// File and folder icons, one per kind of file, in the spirit of VS Code's
// Material icon theme. Drawn for this app as 16×16 SVG; nothing is loaded
// from elsewhere.

const F = 'font-family="system-ui,-apple-system,Segoe UI,Arial,sans-serif" font-weight="800" text-anchor="middle"';

// badge: a rounded tile with a short label.
const badge = (bg, fg, label, size = 6.6, y = 10.6) =>
  `<rect x="1" y="2" width="14" height="12" rx="2.2" fill="${bg}"/><text x="8" y="${y}" ${F} font-size="${size}" fill="${fg}">${label}</text>`;
// glyph: a bare coloured label, no tile.
const glyph = (fg, label, size = 9, y = 11.8) => `<text x="8" y="${y}" ${F} font-size="${size}" fill="${fg}">${label}</text>`;
// doc: a page with a folded corner and something inside.
const doc = (stroke, inner = "") =>
  `<path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"/><path d="M9.5 1.5v3h3" fill="none" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"/>${inner}`;

const I = {
  js: badge("#f1dd35", "#1e1e1e", "JS"),
  mjs: badge("#f1dd35", "#1e1e1e", "JS"),
  ts: badge("#3178c6", "#ffffff", "TS"),
  dts: badge("#3178c6", "#ffffff", "D", 7.5),
  react: '<g fill="none" stroke="#00bcd4" stroke-width="1"><ellipse cx="8" cy="8" rx="6.6" ry="2.6"/><ellipse cx="8" cy="8" rx="6.6" ry="2.6" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.6" ry="2.6" transform="rotate(120 8 8)"/></g><circle cx="8" cy="8" r="1.4" fill="#00bcd4"/>',
  go: glyph("#00add8", "GO", 7.4, 10.6) + '<path d="M1.5 12.5h13" stroke="#00add8" stroke-width="1.2" stroke-linecap="round"/>',
  gomod: glyph("#8a8a8a", "GO", 7.4, 10.6) + '<path d="M1.5 12.5h13" stroke="#8a8a8a" stroke-width="1.2" stroke-linecap="round"/>',
  python: '<path d="M8 1.5c-3 0-3 1.3-3 2.4V5.5h3.2v.6H3.6C2.3 6.1 1.5 7.2 1.5 9s.8 2.9 2 2.9H5V9.9c0-1.2 1-2.1 2.2-2.1h3c1 0 1.8-.8 1.8-1.8V3.9c0-1.2-1-2.4-4-2.4z" fill="#3a75b0"/><path d="M8 14.5c3 0 3-1.3 3-2.4V10.5H7.8v-.6h4.6c1.3 0 2.1-1.1 2.1-2.9s-.8-2.9-2-2.9H11v2c0 1.2-1 2.1-2.2 2.1h-3c-1 0-1.8.8-1.8 1.8v2.1c0 1.2 1 2.4 4 2.4z" fill="#f7c948"/><circle cx="6.3" cy="3.4" r=".6" fill="#fff"/><circle cx="9.7" cy="12.6" r=".6" fill="#fff"/>',
  rust: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="#dea584" stroke-width="1.6" stroke-dasharray="1.6 1.1"/>' + glyph("#dea584", "R", 7.6, 10.7),
  html: '<path d="M2.5 1.5h11l-1 11.2L8 14.5l-4.5-1.8z" fill="#e44d26"/><path d="M8 2.6v10.8l3.6-1.4.8-9.4z" fill="#f16529"/>' + glyph("#fff", "5", 7.5, 10.4),
  css: '<path d="M2.5 1.5h11l-1 11.2L8 14.5l-4.5-1.8z" fill="#1572b6"/><path d="M8 2.6v10.8l3.6-1.4.8-9.4z" fill="#33a9dc"/>' + glyph("#fff", "3", 7.5, 10.4),
  scss: '<circle cx="8" cy="8" r="6.5" fill="#cd6799"/>' + glyph("#fff", "S", 8, 10.9),
  less: badge("#1d365d", "#fff", "LESS", 4.6, 9.9),
  json: glyph("#f5b800", "{ }", 8.6, 11.2),
  markdown: '<rect x="1" y="3.5" width="14" height="9" rx="1.6" fill="none" stroke="#42a5f5" stroke-width="1.2"/><path d="M3.3 10.3V5.8l1.7 2 1.7-2v4.5M10.6 5.8v4.2M9 8.7l1.6 1.6 1.6-1.6" fill="none" stroke="#42a5f5" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>',
  yaml: glyph("#cb171e", "Y", 10, 12.5) + '<circle cx="12.6" cy="12" r="1.1" fill="#cb171e"/>',
  toml: '<rect x="2" y="2" width="12" height="12" rx="1.5" fill="none" stroke="#9c4221" stroke-width="1.2"/>' + glyph("#9c4221", "T", 8, 10.9),
  c: '<path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" fill="#3d6fb4"/>' + glyph("#fff", "C", 7.4, 10.6),
  cpp: '<path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" fill="#00599c"/>' + glyph("#fff", "C++", 5, 10.1),
  h: '<path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" fill="#a074c4"/>' + glyph("#fff", "H", 7.4, 10.6),
  java: '<path d="M4 7.5h7v3.3c0 2-1.6 3.2-3.5 3.2S4 12.8 4 10.8z" fill="#e76f00"/><path d="M11 8.3h1.2a1.6 1.6 0 0 1 0 3.2H11" fill="none" stroke="#e76f00" stroke-width="1.1"/><path d="M6 6c-.8-1 .8-1.6 0-3M8.4 6c-.8-1 .8-1.6 0-3" fill="none" stroke="#5382a1" stroke-width="1" stroke-linecap="round"/>',
  kotlin: '<path d="M2 2h12L8 8l6 6H2z" fill="#7f52ff"/>',
  sql: '<ellipse cx="8" cy="4" rx="5" ry="2" fill="#ffca28"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4c0 1.1-2.2 2-5 2S3 5.1 3 4z" fill="#f9a825"/><path d="M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" fill="none" stroke="#ffca28" stroke-width=".9"/>',
  xml: glyph("#ff6d00", "&lt;/&gt;", 7, 10.6),
  svg: '<path d="M8 1.5 14.5 8 8 14.5 1.5 8z" fill="#ffb13b"/>' + glyph("#fff", "S", 6.6, 10.4),
  shell: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.6" fill="#4caf50"/><path d="m4 6 2 2-2 2M7.6 10.5H11" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
  docker: '<path d="M1.5 8.5h11.4c.5-.9 1.3-1.3 2.1-1.1-.3 3.6-3.2 6.1-7.5 6.1-3.6 0-5.4-2-6-5z" fill="#2496ed"/><g fill="#2496ed"><rect x="3" y="6" width="2" height="2"/><rect x="5.4" y="6" width="2" height="2"/><rect x="7.8" y="6" width="2" height="2"/><rect x="5.4" y="3.6" width="2" height="2"/><rect x="7.8" y="3.6" width="2" height="2"/></g>',
  lua: '<circle cx="7.4" cy="8.6" r="5.6" fill="#000080"/><circle cx="9.4" cy="6.6" r="1.7" fill="#fff"/><circle cx="13.4" cy="2.6" r="1.6" fill="#000080"/>',
  ruby: '<path d="M4 2h8l2.5 3.5L8 14.5 1.5 5.5z" fill="#cc342d"/><path d="M1.5 5.5h13M4 2l4 3.5L12 2M8 5.5v9" fill="none" stroke="#f9a19a" stroke-width=".8"/>',
  php: '<ellipse cx="8" cy="8" rx="7" ry="4.6" fill="#777bb3"/>' + glyph("#fff", "php", 5.4, 9.9),
  swift: '<path d="M13.6 10.6c.6-2.3-.4-5.4-3.5-7.6 1.6 2.2 2 4.4 1.4 6C9 7.4 5.6 5 3 3c1.8 2.1 3.6 4 5.4 5.6C6.4 7.9 4 6.2 2.6 5c1.5 2.6 4 5.4 7.4 6.5-2 .9-4.4.8-7 0 2.5 2 6.8 3.4 9.6.9.9-.2 1.7.4 2 1-.1-.9-.5-1.7-1-2.8z" fill="#fa7343"/>',
  env: '<path d="M8 1.5 9.3 3l1.9-.4.4 1.9 1.8.8-.6 1.8L14 8.5l-1.6 1 .2 1.9-1.9.2-.8 1.8L8 12.7l-1.8.8-.9-1.7-1.9-.2.2-1.9L2 8.5l1.2-1.4-.6-1.8 1.8-.8.4-1.9L6.7 3z" fill="#fbc02d"/><circle cx="8" cy="7.9" r="2" fill="#fff"/>',
  config: '<path d="M8 1.5 9.3 3l1.9-.4.4 1.9 1.8.8-.6 1.8L14 8.5l-1.6 1 .2 1.9-1.9.2-.8 1.8L8 12.7l-1.8.8-.9-1.7-1.9-.2.2-1.9L2 8.5l1.2-1.4-.6-1.8 1.8-.8.4-1.9L6.7 3z" fill="#8f8f8f"/><circle cx="8" cy="7.9" r="2" fill="#fff"/>',
  git: '<path d="M8 1.2 14.8 8 8 14.8 1.2 8z" fill="#f05033"/><path d="M6 4.5v7M6 6.5 10 8.5" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/><circle cx="6" cy="11.3" r="1.1" fill="#fff"/><circle cx="10.2" cy="8.7" r="1.1" fill="#fff"/>',
  diff: glyph("#4caf50", "+", 9, 8.6) + glyph("#e53935", "−", 9, 14.6),
  text: doc("#9e9e9e", '<path d="M5.5 7.5h5M5.5 9.5h5M5.5 11.5h3.5" stroke="#9e9e9e" stroke-width="1" stroke-linecap="round"/>'),
  log: doc("#90a4ae", '<path d="M5.5 7.5h5M5.5 9.5h5M5.5 11.5h5" stroke="#90a4ae" stroke-width="1" stroke-linecap="round" stroke-dasharray="1 1"/>'),
  license: '<rect x="2" y="2.5" width="12" height="9" rx="1" fill="none" stroke="#e8b007" stroke-width="1.2"/><circle cx="11" cy="11.2" r="2" fill="#e8b007"/><path d="M10 12.8 9.6 15l1.4-.8 1.4.8-.4-2.2" fill="#e8b007"/><path d="M4.5 5.5h6M4.5 7.8h3.5" stroke="#e8b007" stroke-width="1" stroke-linecap="round"/>',
  readme: '<circle cx="8" cy="8" r="6.5" fill="#42a5f5"/><path d="M8 7v4.5M8 4.6v.3" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>',
  make: badge("#e37933", "#fff", "M", 8, 11.2),
  zip: doc("#afb42b", '<path d="M7.5 3v1h1v1h-1v1h1v1h-1v1" stroke="#afb42b" stroke-width="1"/><rect x="6.8" y="8.6" width="2.4" height="2.8" rx=".6" fill="#afb42b"/>'),
  pdf: badge("#e53935", "#fff", "PDF", 4.8, 10),
  image: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.6" fill="#26a69a"/><circle cx="5.3" cy="6" r="1.4" fill="#fff"/><path d="m2.5 12.5 4-4.2 2.8 2.8 1.6-1.6 2.6 3" fill="#e0f2f1"/>',
  font: glyph("#e53935", "Aa", 8, 11.4),
  lock: '<rect x="3" y="7" width="10" height="7.5" rx="1.4" fill="#78909c"/><path d="M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7" fill="none" stroke="#78909c" stroke-width="1.4"/>',
  npm: badge("#cb3837", "#fff", "npm", 4.8, 10),
  vue: '<path d="M1 2.5h3.2L8 9l3.8-6.5H15L8 14.5z" fill="#41b883"/><path d="M4.2 2.5h2.3L8 5.1l1.5-2.6h2.3L8 9z" fill="#35495e"/>',
  svelte: '<path d="M11.8 2.7c-1.4-2-4.2-2.5-6.2-1.2L3.4 3a3.5 3.5 0 0 0-1.6 2.4c-.1.9.1 1.7.6 2.4-.4.5-.6 1-.7 1.6-.2 1 .1 2.1.7 3 1.4 2 4.2 2.5 6.2 1.2L10.8 12a3.5 3.5 0 0 0 1.6-2.4c.1-.9-.1-1.7-.6-2.4.4-.5.6-1 .7-1.6.2-1-.1-2.1-.7-3z" fill="#ff3e00"/>',
  file: doc("#9e9e9e"),
};

// [pattern on the file name, icon]
const BY_NAME = [
  [/^readme(\..*)?$/i, "readme"],
  [/^(license|licence|copying)(\..*)?$/i, "license"],
  [/^(dockerfile|containerfile)(\..*)?$|\.dockerfile$|^\.dockerignore$|^(docker-)?compose\.ya?ml$/i, "docker"],
  [/^(makefile|gnumakefile)$|\.mk$/i, "make"],
  [/^\.git(ignore|attributes|modules|keep)$/i, "git"],
  [/^package\.json$/i, "npm"],
  [/^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.lock|poetry\.lock|composer\.lock|gemfile\.lock)$/i, "lock"],
  [/^go\.(mod|sum|work)$/i, "gomod"],
  [/^\.env(\..*)?$|\.env$/i, "env"],
  [/^\.(editorconfig|prettierrc|eslintrc|npmrc|babelrc)(\..*)?$/i, "config"],
  [/^tsconfig.*\.json$|^jsconfig.*\.json$/i, "ts"],
  [/^gemfile$|^rakefile$/i, "ruby"],
  [/\.d\.ts$/i, "dts"],
];
const BY_EXT = {
  js: "js", cjs: "js", mjs: "mjs", ts: "ts", mts: "ts", cts: "ts", jsx: "react", tsx: "react",
  go: "go", py: "python", pyw: "python", pyi: "python", rs: "rust",
  html: "html", htm: "html", tmpl: "html", gohtml: "html", css: "css", scss: "scss", sass: "scss", less: "less",
  json: "json", jsonc: "json", json5: "json", webmanifest: "json",
  md: "markdown", markdown: "markdown", mdx: "markdown", yml: "yaml", yaml: "yaml", toml: "toml",
  c: "c", h: "h", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "h", hh: "h", ino: "cpp",
  java: "java", kt: "kotlin", kts: "kotlin", sql: "sql", db: "sql", sqlite: "sql",
  xml: "xml", plist: "xml", xsd: "xml", csproj: "xml", svg: "svg",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell", ps1: "shell", bat: "shell", cmd: "shell",
  lua: "lua", rb: "ruby", php: "php", swift: "swift", vue: "vue", svelte: "svelte",
  ini: "config", conf: "config", cfg: "config", properties: "config",
  diff: "diff", patch: "diff", txt: "text", log: "log", csv: "text", tsv: "text",
  zip: "zip", tar: "zip", gz: "zip", tgz: "zip", bz2: "zip", xz: "zip", "7z": "zip", rar: "zip",
  pdf: "pdf", png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", bmp: "image", ico: "image", avif: "image",
  ttf: "font", otf: "font", woff: "font", woff2: "font",
  lock: "lock",
};

export function fileIconName(name) {
  for (const [re, id] of BY_NAME) if (re.test(name)) return id;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return BY_EXT[ext] || "file";
}

// ---- folders -----------------------------------------------------------------------

const folder = (color, open) => (open
  ? `<path d="M1.5 4a1 1 0 0 1 1-1h3.7l1.4 1.5h5.9a1 1 0 0 1 1 1V6H4.3a1 1 0 0 0-.95.68L1.5 12.5z" fill="${color}" opacity=".75"/><path d="M3.4 6.7a1 1 0 0 1 .95-.7h10.4a.6.6 0 0 1 .57.79l-1.8 5.3a1 1 0 0 1-.95.68H1.5z" fill="${color}"/>`
  : `<path d="M1.5 4a1 1 0 0 1 1-1h3.7l1.4 1.5h5.9a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="${color}"/>`);

const FOLDERS = [
  [/^(src|source|lib|app|pkg|internal|cmd)$/i, "#4caf50"],
  [/^(docs?|documentation)$/i, "#42a5f5"],
  [/^(tests?|__tests__|spec|e2e)$/i, "#26a69a"],
  [/^\.git$/i, "#f05033"],
  [/^\.github$/i, "#546e7a"],
  [/^(node_modules|vendor)$/i, "#8bc34a"],
  [/^(assets|images?|img|icons|public|static|media)$/i, "#ab47bc"],
  [/^(dist|build|out|target|bin)$/i, "#e57373"],
  [/^(config|configs|\.vscode|\.config|etc)$/i, "#78909c"],
  [/^(scripts?|tools)$/i, "#fbc02d"],
  [/^(components|views|pages|ui)$/i, "#ffa726"],
];

function folderSVG(name, open) {
  for (const [re, color] of FOLDERS) if (re.test(name)) return folder(color, open);
  return folder("#90a4ae", open);
}

function svg(inner, cls) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("class", cls);
  s.innerHTML = inner;
  return s;
}

export const fileIconSVG = (name) => svg(I[fileIconName(name)] || I.file, "fi");
export const folderIconSVG = (name, open) => svg(folderSVG(name, open), "fi");
