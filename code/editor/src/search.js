// The Search view: find (and replace) across the project, with match case,
// whole word, regular expressions and include/exclude filters.
import { h, icon, iconButton, basename, dirname, debounce } from "./dom.js";
import { api, q } from "./api.js";
import { app, on, rel } from "./state.js";
import { dialog, toast } from "./ui.js";
import { ed, openFile, save, checkExternal, fileIconEl, activeView } from "./editors.js";

const s = {
  q: "", replace: "", case: false, word: false, regex: false, include: "", exclude: "",
  showReplace: false, showDetails: false,
  results: new Map(), // path → [{line, text}]
  collapsed: new Set(),
  truncated: false, error: "", busy: false, ctrl: null,
};
let ui = {};

export function initSearch(view) {
  const toggle = (label, title, key) => {
    const b = h("button", { type: "button", class: "ft", title, "aria-label": title, "aria-pressed": "false",
      onclick: () => { s[key] = !s[key]; b.setAttribute("aria-pressed", s[key]); go(); } }, label);
    return b;
  };
  ui.q = h("textarea", { class: "si", rows: 1, placeholder: "Search", "aria-label": "Search", spellcheck: "false" });
  ui.r = h("textarea", { class: "si", rows: 1, placeholder: "Replace", "aria-label": "Replace", spellcheck: "false" });
  ui.inc = h("input", { class: "si", placeholder: "e.g. *.go, src/", "aria-label": "Files to include", spellcheck: "false" });
  ui.exc = h("input", { class: "si", placeholder: "e.g. *.min.js, vendor", "aria-label": "Files to exclude", spellcheck: "false" });
  ui.chev = h("button", { type: "button", class: "ib schev", title: "Toggle Replace", "aria-label": "Toggle Replace", onclick: () => setReplace(!s.showReplace) }, icon("right"));
  ui.replAll = iconButton("replaceAll", "Replace All (Ctrl+Alt+Enter)", () => replaceAll());
  ui.replRow = h("div", { class: "srow", hidden: true }, h("div", { class: "sbox" }, ui.r), ui.replAll);
  ui.details = h("div", { class: "sdetails", hidden: true },
    h("label", {}, "files to include", ui.inc), h("label", {}, "files to exclude", ui.exc));
  ui.summary = h("div", { class: "ssum" });
  ui.list = h("div", { class: "sres", role: "tree", "aria-label": "Search results" });
  view.replaceChildren(
    h("div", { class: "vh" }, h("span", { class: "vt" }, "Search"),
      h("div", { class: "acts show" },
        iconButton("refresh", "Refresh", () => go()),
        iconButton("clear", "Clear Search Results", clear),
        iconButton("collapse", "Collapse All", () => { for (const p of s.results.keys()) s.collapsed.add(p); render(); }))),
    h("div", { class: "sform" },
      ui.chev,
      h("div", { class: "scol" },
        h("div", { class: "srow" }, h("div", { class: "sbox" }, ui.q, toggle("Aa", "Match Case (Alt+C)", "case"), toggle("ab", "Match Whole Word (Alt+W)", "word"), toggle(".*", "Use Regular Expression (Alt+R)", "regex"))),
        ui.replRow,
        h("div", { class: "smore" }, iconButton("more", "Toggle Search Details", () => { s.showDetails = !s.showDetails; ui.details.hidden = !s.showDetails; })),
        ui.details)),
    ui.summary, ui.list);

  const auto = debounce(go, 350);
  for (const [el, key] of [[ui.q, "q"], [ui.r, "replace"], [ui.inc, "include"], [ui.exc, "exclude"]]) {
    el.addEventListener("input", () => {
      s[key] = el.value;
      if (el.tagName === "TEXTAREA") fit(el);
      if (key === "replace") render(); else auto();
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (el === ui.r && (e.ctrlKey || e.metaKey) && e.altKey) replaceAll();
        else { auto.cancel(); go(); }
      } else if (e.altKey && ["c", "w", "r"].includes(e.key.toLowerCase())) {
        e.preventDefault();
        const k = { c: "case", w: "word", r: "regex" }[e.key.toLowerCase()];
        s[k] = !s[k];
        view.querySelectorAll(".ft")[["case", "word", "regex"].indexOf(k)].setAttribute("aria-pressed", s[k]);
        go();
      }
    });
  }
  on("project", clear);
}

// fit grows a search box with its text. A hidden view measures 0, so the
// box keeps at least one line.
function fit(el) {
  el.style.height = "auto";
  el.style.height = Math.max(20, Math.min(el.scrollHeight, 120)) + "px";
}

function setReplace(on) {
  s.showReplace = on;
  ui.replRow.hidden = !on;
  ui.chev.replaceChildren(icon(on ? "down" : "right"));
  render();
}

// focusSearch shows the view with the editor's selection as the query.
export function focusSearch({ replace = false } = {}) {
  const v = activeView();
  if (v) {
    const sel = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
    if (sel && !sel.includes("\n") && sel.length < 200) { ui.q.value = s.q = sel; fit(ui.q); go(); }
  }
  if (replace) setReplace(true);
  ui.q.focus();
  ui.q.select();
}

function clear() {
  s.ctrl?.abort();
  ui.q.value = s.q = "";
  s.results = new Map();
  s.error = "";
  s.truncated = false;
  fit(ui.q);
  render();
}

// jsRegExp mirrors the server's matching rules for highlighting and for
// replacing inside open editors.
function jsRegExp(global = true) {
  if (!s.q) return null;
  let src = s.regex ? s.q : s.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (s.word) src = `\\b(?:${src})\\b`;
  try { return new RegExp(src, (global ? "g" : "") + "m" + (s.case ? "" : "i")); } catch { return null; }
}

async function go() {
  s.ctrl?.abort();
  s.error = "";
  if (!s.q || !app.project) { s.results = new Map(); render(); return; }
  const ctrl = (s.ctrl = new AbortController());
  s.busy = true;
  render();
  try {
    const res = await api("GET", "search?" + q({
      path: app.project, q: s.q, case: s.case ? "1" : "0", word: s.word ? "1" : "0", regex: s.regex ? "1" : "0",
      include: s.include, exclude: s.exclude,
    }), undefined, ctrl.signal);
    const map = new Map();
    for (const m of res.matches) {
      if (!map.has(m.path)) map.set(m.path, []);
      map.get(m.path).push({ line: m.line, text: m.text });
    }
    s.results = map;
    s.truncated = res.truncated;
  } catch (e) {
    if (e.name === "AbortError") return;
    s.results = new Map();
    s.error = e.message;
  } finally {
    if (s.ctrl === ctrl) { s.busy = false; render(); }
  }
}

function countIn(text, re) {
  if (!re) return 1;
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text)) { n++; if (re.lastIndex === 0) break; }
  return Math.max(1, n);
}

function render() {
  if (!ui.list) return;
  const re = jsRegExp();
  let total = 0;
  for (const ms of s.results.values()) for (const m of ms) total += countIn(m.text, re);
  const files = s.results.size;
  ui.summary.className = "ssum" + (s.error ? " bad" : "");
  if (s.error) ui.summary.textContent = s.error;
  else if (s.busy) ui.summary.textContent = "Searching…";
  else if (!s.q) ui.summary.textContent = "";
  else if (!files) ui.summary.textContent = "No results found. Review your settings for configured exclusions.";
  else ui.summary.textContent = `${total} result${total === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}` + (s.truncated ? " — only the first results are shown" : "");
  ui.replAll.disabled = !files || !s.showReplace;
  const rows = [];
  for (const [path, ms] of s.results) {
    const open = !s.collapsed.has(path);
    const n = ms.reduce((a, m) => a + countIn(m.text, re), 0);
    rows.push(h("div", { class: "srfile", role: "treeitem", "aria-expanded": String(open), title: rel(path),
      onclick: () => { if (open) s.collapsed.add(path); else s.collapsed.delete(path); render(); } },
    h("span", { class: "tw" }, icon(open ? "down" : "right")),
    fileIconEl(basename(path)),
    h("span", { class: "nm" }, basename(path)),
    h("span", { class: "sdir" }, rel(dirname(path))),
    h("span", { class: "grow" }),
    h("span", { class: "acts" },
      s.showReplace ? iconButton("replaceAll", "Replace All in File", (e) => { e.stopPropagation(); replaceAll([path]); }) : null,
      iconButton("close", "Dismiss", (e) => { e.stopPropagation(); s.results.delete(path); render(); })),
    h("span", { class: "badge" }, String(n))));
    if (!open) continue;
    for (const m of ms) rows.push(matchRow(path, m, re));
  }
  ui.list.replaceChildren(...rows);
}

function matchRow(path, m, re) {
  let text = m.text.replace(/\s+$/, "");
  const lead = text.length - text.trimStart().length;
  text = text.slice(lead);
  let parts = [text];
  if (re) {
    re.lastIndex = 0;
    const hit = re.exec(text);
    if (hit) {
      let before = text.slice(0, hit.index);
      if (before.length > 40) before = "…" + before.slice(-32);
      const after = text.slice(hit.index + hit[0].length);
      const repl = s.showReplace && s.replace !== "" ? expand(s.replace, hit) : null;
      parts = [before,
        repl === null ? h("mark", {}, hit[0]) : [h("del", {}, hit[0]), h("ins", {}, repl)],
        after];
    }
  }
  const row = h("div", { class: "srmatch", role: "treeitem", title: `${rel(path)}:${m.line}`,
    onclick: () => openFile(path, { preview: true, line: m.line, re: jsRegExp(false) }),
    ondblclick: () => openFile(path, { preview: false, line: m.line, re: jsRegExp(false) }) },
  h("span", { class: "mt" }, parts),
  h("span", { class: "acts" }, iconButton("close", "Dismiss", (e) => {
    e.stopPropagation();
    const list = s.results.get(path).filter((x) => x !== m);
    if (list.length) s.results.set(path, list); else s.results.delete(path);
    render();
  })));
  return row;
}

// expand fills $1, ${1}, $<name>, $& and $$ in a regex replacement.
function expand(tpl, m) {
  if (!s.regex) return tpl;
  return tpl.replace(/\$(\$|&|\d{1,2}|<[^>]+>|\{\w+\})/g, (_, g) => {
    if (g === "$") return "$";
    if (g === "&") return m[0];
    if (g[0] === "<" || g[0] === "{") {
      const k = g.slice(1, -1);
      return /^\d+$/.test(k) ? m[+k] ?? "" : m.groups?.[k] ?? "";
    }
    return m[+g] ?? "";
  });
}

// replaceAll replaces in the listed files (all results by default). Open
// editors are changed in place (and saved when they had no other changes);
// other files are changed on the UC-1.
async function replaceAll(paths = [...s.results.keys()]) {
  if (!paths.length || !s.showReplace) return;
  const re = jsRegExp();
  const count = paths.reduce((a, p) => a + (s.results.get(p) || []).reduce((b, m) => b + countIn(m.text, re), 0), 0);
  const ok = await dialog({
    kind: "warning",
    message: `Replace ${count} occurrence${count === 1 ? "" : "s"} across ${paths.length} file${paths.length === 1 ? "" : "s"} with '${s.replace}'?`,
    detail: "Files that aren't open are changed on the UC-1 right away.",
    buttons: [{ label: "Replace", value: true, primary: true }, { label: "Cancel", value: false }],
    cancel: false,
  });
  if (!ok) return;
  const inEditor = [], onDevice = [];
  for (const p of paths) {
    const t = ed.tabs.find((x) => x.path === p && x.kind === "text");
    if (t) inEditor.push(t); else onDevice.push(p);
  }
  let files = 0, n = 0;
  for (const t of inEditor) {
    const wasDirty = t.dirty;
    const doc = t.view.state.doc.toString();
    const changes = [];
    re.lastIndex = 0;
    for (let mm = re.exec(doc); mm; mm = re.exec(doc)) {
      if (mm[0] === "") { re.lastIndex++; continue; }
      changes.push({ from: mm.index, to: mm.index + mm[0].length, insert: s.regex ? expand(s.replace, mm) : s.replace });
    }
    if (!changes.length) continue;
    t.view.dispatch({ changes, userEvent: "input.replace" });
    files++;
    n += changes.length;
    if (!wasDirty) await save(t);
  }
  if (onDevice.length) {
    try {
      const res = await api("POST", "replace", {
        path: app.project, q: s.q, case: s.case, word: s.word, regex: s.regex, include: s.include, exclude: s.exclude,
        replace: s.replace, files: onDevice,
      });
      files += res.files;
      n += res.replacements;
    } catch (e) { toast("Replace failed: " + e.message, "error"); }
  }
  toast(`Replaced ${n} occurrence${n === 1 ? "" : "s"} across ${files} file${files === 1 ? "" : "s"}.`);
  checkExternal(onDevice);
  go();
}
