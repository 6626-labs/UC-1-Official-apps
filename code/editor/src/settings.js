// Editor preferences, kept in this browser.

export const SETTINGS = [
  { key: "fontSize", group: "Text Editor", title: "Font Size", desc: "Font size of the editor, in pixels.", type: "number", min: 9, max: 32, def: 13 },
  { key: "tabSize", group: "Text Editor", title: "Tab Size", desc: "The number of spaces a tab equals, and the indent size for new files.", type: "number", min: 1, max: 8, def: 4 },
  { key: "insertSpaces", group: "Text Editor", title: "Insert Spaces", desc: "Insert spaces when pressing Tab.", type: "bool", def: true },
  { key: "detectIndentation", group: "Text Editor", title: "Detect Indentation", desc: "Use the indentation a file already has instead of the two settings above.", type: "bool", def: true },
  { key: "wordWrap", group: "Text Editor", title: "Word Wrap", desc: "Wrap long lines at the edge of the editor.", type: "bool", def: false },
  { key: "lineNumbers", group: "Text Editor", title: "Line Numbers", desc: "Show line numbers.", type: "bool", def: true },
  { key: "renderWhitespace", group: "Text Editor", title: "Render Whitespace", desc: "Show spaces and tabs as faint marks.", type: "bool", def: false },
  { key: "indentGuides", group: "Text Editor", title: "Indent Guides", desc: "Draw a faint line at each indentation level.", type: "bool", def: true },
  { key: "autoClosingBrackets", group: "Text Editor", title: "Auto Closing Brackets", desc: "Type the closing bracket or quote for you.", type: "bool", def: true },
  { key: "suggest", group: "Text Editor", title: "Suggestions", desc: "Suggest words and keywords while typing.", type: "bool", def: true },
  { key: "autoSave", group: "Files", title: "Auto Save", desc: "Save changed files automatically.", type: "select", def: "off",
    options: [["off", "Off"], ["afterDelay", "After a short delay"], ["onFocusChange", "When the editor loses focus"]] },
  { key: "gitName", group: "Git", title: "Author Name", desc: "Name on your commits. Empty uses your UC-1 user name.", type: "text", def: "" },
  { key: "gitEmail", group: "Git", title: "Author Email", desc: "Email on your commits. Empty uses <user>@uc-1.local.", type: "text", def: "" },
  { key: "trimTrailingWhitespace", group: "Files", title: "Trim Trailing Whitespace", desc: "Remove spaces at the end of lines when saving.", type: "bool", def: false },
  { key: "insertFinalNewline", group: "Files", title: "Insert Final Newline", desc: "End the file with a newline when saving.", type: "bool", def: true },
];

const KEY = "uc1-code:settings";
const listeners = new Set();
export const settings = {};

for (const s of SETTINGS) settings[s.key] = s.def;
try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { /* defaults */ }

export function setSetting(key, value) {
  const def = SETTINGS.find((s) => s.key === key);
  if (def && def.type === "number") value = Math.min(def.max, Math.max(def.min, Number(value) || def.def));
  settings[key] = value;
  const changed = {};
  for (const s of SETTINGS) if (settings[s.key] !== s.def) changed[s.key] = settings[s.key];
  localStorage.setItem(KEY, JSON.stringify(changed));
  for (const fn of listeners) fn(key, value);
}
export function onSettings(fn) { listeners.add(fn); }

// Small per-project memory (open editors, expanded folders, recent files).
export const store = {
  get(key, def) {
    try { const v = localStorage.getItem("uc1-code:" + key); return v === null ? def : JSON.parse(v); } catch { return def; }
  },
  set(key, value) {
    try { localStorage.setItem("uc1-code:" + key, JSON.stringify(value)); } catch { /* full */ }
  },
};
