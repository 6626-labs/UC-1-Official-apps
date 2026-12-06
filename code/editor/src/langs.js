// Languages the editor highlights, and the small coloured labels the file
// tree shows for each kind of file.
import { StreamLanguage } from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { go } from "@codemirror/lang-go";
import { rust } from "@codemirror/lang-rust";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { cpp } from "@codemirror/lang-cpp";
import { java } from "@codemirror/lang-java";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { diff } from "@codemirror/legacy-modes/mode/diff";

const legacy = (mode) => () => StreamLanguage.define(mode);

// [id, name, filename pattern, extension factory]
export const LANGS = [
  ["javascript", "JavaScript", /\.(m?js|cjs)$/i, () => javascript()],
  ["jsx", "JavaScript JSX", /\.jsx$/i, () => javascript({ jsx: true })],
  ["typescript", "TypeScript", /\.(ts|mts|cts)$/i, () => javascript({ typescript: true })],
  ["tsx", "TypeScript JSX", /\.tsx$/i, () => javascript({ typescript: true, jsx: true })],
  ["python", "Python", /\.(py|pyw|pyi)$/i, () => python()],
  ["go", "Go", /\.go$/i, () => go()],
  ["rust", "Rust", /\.rs$/i, () => rust()],
  ["html", "HTML", /\.(html?|vue|svelte|tmpl|gohtml)$/i, () => html()],
  ["css", "CSS", /\.(css|scss|less)$/i, () => css()],
  ["json", "JSON", /(\.(json|jsonc|json5|webmanifest)|^\.?(babelrc|eslintrc|prettierrc))$/i, () => json()],
  ["markdown", "Markdown", /\.(md|markdown|mdx)$/i, () => markdown()],
  ["yaml", "YAML", /\.(ya?ml)$/i, () => yaml()],
  ["cpp", "C/C++", /\.(c|h|cc|cpp|cxx|hpp|hh|ino)$/i, () => cpp()],
  ["java", "Java", /\.(java|kt|kts)$/i, () => java()],
  ["sql", "SQL", /\.sql$/i, () => sql()],
  ["xml", "XML", /\.(xml|svg|plist|xsd|csproj)$/i, () => xml()],
  ["shell", "Shell Script", /(\.(sh|bash|zsh)|^\.?(bash|zsh)rc|\.profile)$/i, legacy(shell)],
  ["toml", "TOML", /\.toml$/i, legacy(toml)],
  ["dockerfile", "Dockerfile", /^(Dockerfile|Containerfile)(\..*)?$|\.dockerfile$/i, legacy(dockerFile)],
  ["lua", "Lua", /\.lua$/i, legacy(lua)],
  ["ruby", "Ruby", /(\.rb|^Gemfile|^Rakefile)$/i, legacy(ruby)],
  ["properties", "Properties", /\.(ini|conf|cfg|properties)$|^\.env(\..*)?$|^\.(gitignore|gitattributes|editorconfig)$/i, legacy(properties)],
  ["diff", "Diff", /\.(diff|patch)$/i, legacy(diff)],
  ["plaintext", "Plain Text", /$^/, () => []],
];

const byId = new Map(LANGS.map((l) => [l[0], l]));

export function languageFor(path) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  for (const l of LANGS) if (l[2].test(name)) return l[0];
  return "plaintext";
}
export const languageName = (id) => (byId.get(id) || byId.get("plaintext"))[1];
export const languageExt = (id) => (byId.get(id) || byId.get("plaintext"))[3]();

// [label, colour] by file name pattern, Seti-style.
const ICONS = [
  [/\.(m?js|cjs)$/i, "JS", "#cbcb41"],
  [/\.jsx$/i, "JSX", "#519aba"],
  [/\.(ts|mts|cts)$/i, "TS", "#519aba"],
  [/\.tsx$/i, "TSX", "#519aba"],
  [/\.(py|pyw|pyi)$/i, "PY", "#3b8bd0"],
  [/^go\.(mod|sum)$/i, "GO", "#8b8b8b"],
  [/\.go$/i, "GO", "#519aba"],
  [/\.rs$/i, "RS", "#d38b4f"],
  [/\.(html?|tmpl|gohtml)$/i, "<>", "#e37933"],
  [/\.vue$/i, "V", "#8dc149"],
  [/\.svelte$/i, "S", "#e37933"],
  [/\.(css|less)$/i, "#", "#519aba"],
  [/\.scss$/i, "#", "#f55385"],
  [/\.(json|jsonc|json5|webmanifest)$/i, "{}", "#cbcb41"],
  [/\.(md|markdown|mdx)$/i, "M↓", "#519aba"],
  [/\.(ya?ml)$/i, "Y", "#a074c4"],
  [/\.(c|h)$/i, "C", "#519aba"],
  [/\.(cc|cpp|cxx|hpp|hh|ino)$/i, "C++", "#a074c4"],
  [/\.(java)$/i, "J", "#cc3e44"],
  [/\.(kt|kts)$/i, "K", "#a074c4"],
  [/\.sql$/i, "SQL", "#f55385"],
  [/\.(xml|plist|xsd|csproj)$/i, "<>", "#e37933"],
  [/\.(sh|bash|zsh)$|^\.?(bash|zsh)rc$|\.profile$/i, "$", "#8dc149"],
  [/\.toml$/i, "T", "#8b8b8b"],
  [/^(Dockerfile|Containerfile)(\..*)?$/i, "D", "#519aba"],
  [/\.lua$/i, "L", "#519aba"],
  [/\.rb$|^Gemfile$/i, "RB", "#cc3e44"],
  [/^\.env(\..*)?$|\.(ini|conf|cfg|properties)$/i, "⚙", "#8b8b8b"],
  [/^\.git(ignore|attributes|modules)$/i, "G", "#e37933"],
  [/\.(diff|patch)$/i, "±", "#8dc149"],
  [/\.(txt|log)$/i, "≡", "#8b8b8b"],
  [/^(LICENSE|LICENCE|COPYING)(\..*)?$/i, "§", "#cbcb41"],
  [/^Makefile$|\.mk$/i, "M", "#e37933"],
  [/\.(zip|tar|gz|tgz|bz2|xz|7z)$/i, "ZIP", "#8b8b8b"],
  [/\.pdf$/i, "PDF", "#cc3e44"],
];
export const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i;

export function fileIcon(name) {
  if (IMAGE_RE.test(name)) return { img: true, color: "#a074c4" };
  for (const [re, label, color] of ICONS) if (re.test(name)) return { label, color };
  return { label: "", color: "#8b8b8b" };
}
