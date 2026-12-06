// Small DOM helpers and the icon set. The icons are drawn for this app
// (16×16, stroked with currentColor) so nothing is loaded from elsewhere.

export const $ = (sel, el = document) => el.querySelector(sel);

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

const P = {
  files: '<path d="M6.5 1.5h4l3 3v7a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/><path d="M10.5 1.5v3h3"/><path d="M3.5 4.5v9a1 1 0 0 0 1 1h6"/>',
  search: '<circle cx="9.5" cy="6.5" r="4"/><path d="M6.6 9.4 2 14"/>',
  gear: '<circle cx="8" cy="8" r="2"/><circle cx="8" cy="8" r="4.6"/><path d="M8 1v1.8M8 13.2V15M1 8h1.8M13.2 8H15M3 3l1.3 1.3M11.7 11.7 13 13M3 13l1.3-1.3M11.7 4.3 13 3"/>',
  newFile: '<path d="M9 1.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1H8"/><path d="M9 1.5l3.5 3.5V8"/><path d="M9 1.5V5h3.5"/><path d="M12 10v5M9.5 12.5h5"/>',
  newFolder: '<path d="M8 13H2.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3.6l1.4 1.5h5.9a1 1 0 0 1 1 1V8"/><path d="M12 9.5v5M9.5 12h5"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M12 1.8v3h-3"/>',
  collapse: '<rect x="2.5" y="4.5" width="9" height="9" rx="1"/><path d="M4.5 2.5h8a1 1 0 0 1 1 1v8"/><path d="M5 9h4"/>',
  close: '<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>',
  right: '<path d="m6 3.5 4.5 4.5L6 12.5"/>',
  down: '<path d="m3.5 6 4.5 4.5L12.5 6"/>',
  up: '<path d="M3.5 10 8 5.5l4.5 4.5"/>',
  more: '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
  arrowUp: '<path d="M8 13.5v-11M3.5 7 8 2.5 12.5 7"/>',
  arrowDown: '<path d="M8 2.5v11M3.5 9 8 13.5 12.5 9"/>',
  replace: '<path d="M2.5 3.5h5M2.5 6.5h3"/><path d="M9 8.5h4.5v5H9z"/><path d="M4 9.5v2a1 1 0 0 0 1 1h2.5M6.5 11l1.5 1.5L6.5 14"/>',
  replaceAll: '<path d="M2.5 2.5h5M2.5 5h3"/><path d="M9 7.5h4.5v6H9z"/><path d="M4 7.5v4a1 1 0 0 0 1 1h2.5M6.5 11l1.5 1.5L6.5 14"/>',
  upload: '<path d="M8 11V2.5M4.5 6 8 2.5 11.5 6"/><path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2"/>',
  download: '<path d="M8 2.5V11M4.5 7.5 8 11l3.5-3.5"/><path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2"/>',
  project: '<rect x="2" y="4.5" width="12" height="9" rx="1.2"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M2 8.5h12"/>',
  file: '<path d="M9 1.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5z"/><path d="M9 1.5V5h3.5"/>',
  image: '<rect x="2" y="2.5" width="12" height="11" rx="1.2"/><circle cx="5.8" cy="6" r="1.2"/><path d="m2.5 12 4-4 3 3 1.5-1.5 2.5 2.5"/>',
  error: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.8M8 10.8v.4"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4M8 4.8v.4"/>',
  check: '<path d="m3 8.5 3 3 7-7"/>',
  clear: '<path d="M2.5 4h11M2.5 8h6M2.5 12h4M10.5 9.5l4 4M14.5 9.5l-4 4"/>',
  wrap: '<path d="M2 4h12M2 8h9.5a2 2 0 0 1 0 4H8m1.5-1.5L8 12l1.5 1.5M2 12h3"/>',
  keyboard: '<rect x="1.5" y="4" width="13" height="8" rx="1.2"/><path d="M4 6.5h.5M6.5 6.5H7M9 6.5h.5M11.5 6.5h.5M4.5 9.5h7"/>',
  terminal: '<path d="m3 5 3 3-3 3M8 11.5h5"/>',
  dot: '<circle cx="8" cy="8" r="3.2" fill="currentColor" stroke="none"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1"/>',
  trash: '<path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4 4.5l.7 9a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-9"/>',
  edit: '<path d="M10.5 2.5 13.5 5.5 6 13H3v-3z"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 3-7 2.5-7 4.5"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  minus: '<path d="M3 8h10"/>',
  discard: '<path d="M3.5 6.5h6.5a3 3 0 0 1 0 6H6"/><path d="M6 3.5 3 6.5l3 3"/>',
  sync: '<path d="M13 6.5A5 5 0 0 0 3.6 5M3 9.5A5 5 0 0 0 12.4 11"/><path d="M3.5 2.5V5H6M12.5 13.5V11H10"/>',
};

export function icon(name, cls = "") {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("class", "i " + cls);
  s.innerHTML = P[name] || P.file;
  return s;
}

// iconButton is a small borderless toolbar button with a tooltip.
export function iconButton(name, title, onclick, attrs = {}) {
  return h("button", { class: "ib", type: "button", title, "aria-label": title, onclick, ...attrs }, icon(name));
}

export const basename = (p) => p.slice(p.lastIndexOf("/") + 1);
export const dirname = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

// fuzzy matches a needle against text for quick open and the command
// palette. A contiguous match (preferring the start of a word) always ranks
// above a scattered one; with several words, each must appear in order.
// strict rejects widely scattered matches. Returns null or {score, idx}
// (lower scores rank higher; idx are the matched character positions).
export function fuzzy(needle, hay, strict = false) {
  const words = needle.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, idx: [] };
  const s = hay.toLowerCase();
  if (words.length > 1) {
    let from = 0, score = 0;
    const idx = [];
    for (const w of words) {
      const r = contiguous(w, s, hay, from);
      if (!r) return null;
      score += r.score;
      for (let i = 0; i < w.length; i++) idx.push(r.at + i);
      from = r.at + w.length;
    }
    return { score, idx };
  }
  const n = words[0];
  const c = contiguous(n, s, hay, 0);
  if (c) return { score: c.score, idx: [...Array(n.length).keys()].map((i) => c.at + i) };
  const idx = [];
  let score = 10, j = 0, prev = -2;
  for (const ch of n) {
    let k = s.indexOf(ch, j);
    if (k < 0) return null;
    const w = wordStartFrom(s, hay, ch, j);
    if (w >= 0 && w - k < 12 && k !== prev + 1) k = w;
    if (k !== prev + 1) score += Math.min(k - j, 8) + 1;
    if (!isWordStart(hay, k) && k !== prev + 1) score += 1;
    idx.push(k);
    prev = k;
    j = k + 1;
  }
  if (strict && score > 10 + n.length * 2) return null;
  return { score: score + s.length / 1000, idx };
}

// contiguous finds needle as a substring, preferring a word start.
function contiguous(n, s, orig, from) {
  let first = -1;
  for (let k = s.indexOf(n, from); k >= 0; k = s.indexOf(n, k + 1)) {
    if (first < 0) first = k;
    if (isWordStart(orig, k)) return { at: k, score: k / 1000 };
  }
  return first < 0 ? null : { at: first, score: 1 + first / 1000 };
}
function isWordStart(s, i) {
  if (i === 0) return true;
  const p = s[i - 1], c = s[i];
  return "/\\_-. ".includes(p) || (p === p.toLowerCase() && c !== c.toLowerCase());
}
function wordStartFrom(lower, orig, c, from) {
  for (let k = lower.indexOf(c, from); k >= 0; k = lower.indexOf(c, k + 1)) if (isWordStart(orig, k)) return k;
  return -1;
}

// highlight renders text with the given character indices in <mark>.
export function highlight(text, idx, offset = 0) {
  if (!idx || !idx.length) return [text];
  const set = new Set(idx.map((i) => i - offset));
  const out = [];
  let run = "", on = false;
  for (let i = 0; i < text.length; i++) {
    const m = set.has(i);
    if (m !== on && run) { out.push(on ? h("mark", {}, run) : run); run = ""; }
    on = m;
    run += text[i];
  }
  if (run) out.push(on ? h("mark", {}, run) : run);
  return out;
}

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
// keyLabel turns "Mod+Shift+p" into the platform's spelling.
export function keyLabel(k) {
  if (!k) return "";
  return k.split(" ").map((chord) => chord.split("+").map((p) => {
    if (p === "Mod") return isMac ? "⌘" : "Ctrl";
    if (p === "Alt") return isMac ? "⌥" : "Alt";
    if (p === "Shift") return isMac ? "⇧" : "Shift";
    if (p.length === 1) return p.toUpperCase();
    return p;
  }).join(isMac ? "" : "+")).join(" ");
}
