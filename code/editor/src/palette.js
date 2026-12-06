// Quick open (Ctrl+P) and its modes: ">" commands, ":" go to line,
// "?" help. Also the pickers the status bar opens.
import { h, icon, fuzzy, basename, dirname } from "./dom.js";
import { api, q } from "./api.js";
import { app, rel } from "./state.js";
import { store } from "./settings.js";
import { quickPick } from "./ui.js";
import { allCommands } from "./commands.js";
import { recent, openFile, activeText, activeView, goTo, setLanguage, setIndent, setEol, fileIconEl } from "./editors.js";
import { LANGS } from "./langs.js";

let fileList = null, fileListFor = "";

async function files() {
  if (fileList && fileListFor === app.project) return fileList;
  try {
    const res = await api("GET", "files?" + q({ path: app.project }));
    fileList = res.files;
    fileListFor = app.project;
  } catch { fileList = []; }
  setTimeout(() => { fileList = null; }, 30000);
  return fileList;
}
export function invalidateFiles() { fileList = null; }

const HELP = [
  { label: "…", description: "Go to File", prefix: "" },
  { label: ">", description: "Show and Run Commands", prefix: ">" },
  { label: ":", description: "Go to Line/Column", prefix: ":" },
];

export function quickOpen(prefix = "") {
  const picker = quickPick({
    value: prefix,
    placeholder: "Search files by name (append : to go to a line, or start with > for commands)",
    source: async (v) => {
      if (v.startsWith(">")) return commandItems(v.slice(1).trim());
      if (v.startsWith(":")) return lineItems(v.slice(1));
      if (v.startsWith("?")) return { items: HELP.map((x) => ({ ...x, help: true })) };
      return fileItems(v.trim());
    },
    accept: (it, v) => {
      if (!it) {
        if (v.startsWith(":")) return lineAccept(v.slice(1));
        return true;
      }
      if (it.help) { picker.setValue(it.prefix); return true; }
      if (it.cmd) { remember(it.cmd.id); setTimeout(() => it.cmd.run()); return false; }
      if (it.line) { lineAccept(v.slice(1)); return false; }
      if (it.path) openFile(it.path, { line: it.goLine, col: it.goCol });
      return false;
    },
  });
}

// ---- files ---------------------------------------------------------------------------

async function fileItems(v) {
  if (!app.project) return { items: [], message: "Open a project first." };
  let goLine, goCol;
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(v);
  if (m) { v = m[1]; goLine = +m[2]; goCol = m[3] ? +m[3] : undefined; }
  if (!v) {
    const items = recent().slice(0, 20).map((p, i) => fileItem(p, null, i === 0 ? "recently opened" : ""));
    return { items, message: items.length ? "" : "Type a file name to search." };
  }
  const all = await files();
  const needle = v.replace(/\s+/g, "");
  const scored = [];
  for (const p of all) {
    const r = rel(p), b = basename(p);
    const fb = fuzzy(needle, b);
    if (fb) { scored.push([fb.score, p, fb.idx, null]); continue; }
    const fr = fuzzy(needle, r);
    if (fr) {
      const off = r.length - b.length;
      scored.push([fr.score + 50, p, fr.idx.filter((i) => i >= off).map((i) => i - off), fr.idx.filter((i) => i < off)]);
    }
  }
  scored.sort((a, b) => a[0] - b[0]);
  const items = scored.slice(0, 100).map(([, p, idx, didx]) => ({ ...fileItem(p), idx, didx, goLine, goCol }));
  return { items, message: items.length ? "" : "No matching results" };
}

function fileItem(p, _, group = "") {
  const r = rel(p);
  return { path: p, label: basename(p), description: rel(dirname(p)) === app.project ? "" : dirname(r), icon: fileIconEl(basename(p)), group };
}

// ---- commands ----------------------------------------------------------------------------

function remember(id) {
  const list = store.get("recentCommands", []).filter((x) => x !== id);
  list.unshift(id);
  store.set("recentCommands", list.slice(0, 8));
}

function commandItems(v) {
  const cmds = allCommands();
  const title = (c) => (c.category ? c.category + ": " : "") + c.title;
  if (!v) {
    const rec = store.get("recentCommands", []).map((id) => cmds.find((c) => c.id === id)).filter(Boolean);
    const rest = cmds.filter((c) => !rec.includes(c)).sort((a, b) => title(a).localeCompare(title(b)));
    return {
      items: [
        ...rec.map((c, i) => ({ cmd: c, label: title(c), key: c.key, group: i === 0 ? "recently used" : "" })),
        ...rest.map((c, i) => ({ cmd: c, label: title(c), key: c.key, group: i === 0 && rec.length ? "other commands" : "", separator: i === 0 && rec.length })),
      ],
    };
  }
  const scored = [];
  for (const c of cmds) {
    const f = fuzzy(v, title(c), true);
    if (f) scored.push([f.score, c, f.idx]);
  }
  scored.sort((a, b) => a[0] - b[0]);
  const items = scored.map(([, c, idx]) => ({ cmd: c, label: title(c), key: c.key, idx }));
  return { items, message: items.length ? "" : "No matching commands" };
}

export const commandPalette = () => quickOpen(">");

// ---- go to line --------------------------------------------------------------------------

function lineItems(v) {
  const view = activeView();
  if (!view) return { items: [], message: "Open a text editor first to go to a line." };
  const doc = view.state.doc;
  const cur = doc.lineAt(view.state.selection.main.head);
  const m = /^\s*(\d+)?\s*(?:[:,]\s*(\d+))?\s*$/.exec(v);
  if (!v.trim() || !m || !m[1]) {
    return { items: [], message: `Current Line: ${cur.number}, Character: ${view.state.selection.main.head - cur.from + 1}. Type a line number between 1 and ${doc.lines} to navigate to.` };
  }
  const line = Math.min(+m[1], doc.lines);
  return { items: [{ line: true, label: m[2] ? `Go to line ${line}, character ${m[2]}.` : `Go to line ${line}.` }] };
}

function lineAccept(v) {
  const view = activeView();
  const m = /^\s*(\d+)\s*(?:[:,]\s*(\d+))?/.exec(v);
  if (view && m) goTo(view, +m[1], m[2] ? +m[2] : 1);
  return false;
}

export const goToLine = () => quickOpen(":");

// ---- status bar pickers --------------------------------------------------------------------

export function pickLanguage() {
  const t = activeText();
  if (!t) return;
  const langs = LANGS.map(([id, name]) => ({ id, label: name, description: id === t.lang ? "(current)" : "" })).sort((a, b) => a.label.localeCompare(b.label));
  quickPick({
    placeholder: "Select Language Mode",
    source: (v) => ({ items: langs.map((l) => ({ ...l, f: fuzzy(v, l.label) })).filter((l) => l.f).map((l) => ({ ...l, idx: l.f.idx })) }),
    accept: (it) => { if (it) setLanguage(t, it.id); },
  });
}

export function pickIndent() {
  const t = activeText();
  if (!t) return;
  quickPick({
    placeholder: "Select Action",
    source: () => ({ items: [
      { label: "Indent Using Spaces", act: "spaces" },
      { label: "Indent Using Tabs", act: "tabs" },
    ] }),
    accept: (it) => {
      if (!it) return;
      setTimeout(() => quickPick({
        placeholder: "Select Tab Size for the Current File",
        source: () => ({ items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ label: String(n), n, description: n === t.indent.size ? "Configured Tab Size" : "" })), selected: t.indent.size - 1 }),
        accept: (s) => { if (s) setIndent(t, { spaces: it.act === "spaces", size: s.n }); },
      }));
    },
  });
}

export function pickEol() {
  const t = activeText();
  if (!t) return;
  quickPick({
    placeholder: "Select End of Line Sequence",
    source: () => ({ items: [{ label: "LF", eol: "\n" }, { label: "CRLF", eol: "\r\n" }], selected: t.eol === "\n" ? 0 : 1 }),
    accept: (it) => { if (it) setEol(t, it.eol); },
  });
}

// pickProject lists projects with a New Project… entry.
export function pickProject(open, create) {
  quickPick({
    placeholder: "Select a project to open",
    source: (v) => {
      const items = app.projects.map((p) => ({ project: p, label: p, description: p === app.project ? "current" : "", icon: icon("project"), f: fuzzy(v, p) }))
        .filter((x) => x.f).map((x) => ({ ...x, idx: x.f.idx }));
      items.push({ create: true, label: "New Project…", icon: icon("newFolder"), separator: items.length > 0 });
      return { items };
    },
    accept: (it) => {
      if (!it) return;
      if (it.create) setTimeout(create);
      else if (it.project !== app.project) open(it.project);
    },
  });
}
