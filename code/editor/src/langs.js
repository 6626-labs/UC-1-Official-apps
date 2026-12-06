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

export const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i;

