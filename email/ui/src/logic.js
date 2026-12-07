// Pure helpers with no DOM: address lists, completion, dates, sizes.
// Tested with `node --test` (ui/test/).

// splitAddresses splits "A <a@x>, "Doe, J" <j@x>; b@x" into entries,
// respecting quotes and angle brackets.
export function splitAddresses(s) {
  const out = [];
  let cur = "", quote = false, angle = false;
  for (const ch of s) {
    if (ch === '"' && !angle) quote = !quote;
    else if (ch === "<" && !quote) angle = true;
    else if (ch === ">" && !quote) angle = false;
    if ((ch === "," || ch === ";" || ch === "\n") && !quote && !angle) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const addrRe = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

// parseAddress reads one entry into {name, addr}, or null when invalid.
export function parseAddress(s) {
  s = s.trim();
  const m = s.match(/^(.*)<([^<>]+)>$/);
  let name = "", addr = s;
  if (m) {
    name = m[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1");
    addr = m[2].trim();
  }
  if (!addrRe.test(addr)) return null;
  return { name, addr };
}

// formatAddress writes {name, addr} back as a header value.
export function formatAddress(a) {
  if (!a.name) return a.addr;
  const needsQuote = /[,;<>@"()[\]:\\.]/.test(a.name);
  const name = needsQuote ? '"' + a.name.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"' : a.name;
  return name + " <" + a.addr + ">";
}

// complete ranks recent correspondents for what was typed: names and
// addresses that start with it first, then ones that contain it; more
// frequent and recent ones first.
export function complete(contacts, typed, exclude = [], limit = 8) {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  const skip = new Set(exclude.map((e) => e.toLowerCase()));
  const scored = [];
  for (const c of contacts) {
    const a = (c.a || "").toLowerCase();
    if (skip.has(a)) continue;
    const n = (c.n || "").toLowerCase();
    let score = -1;
    if (a.startsWith(q) || n.startsWith(q)) score = 3;
    else if (n.split(/\s+/).some((w) => w.startsWith(q))) score = 2;
    else if (a.includes(q) || n.includes(q)) score = 1;
    if (score < 0) continue;
    const t = Date.parse(c.t) || 0;
    scored.push({ c, score, t, n: c.c || 0 });
  }
  scored.sort((x, y) => y.score - x.score || y.n - x.n || y.t - x.t);
  return scored.slice(0, limit).map((s) => s.c);
}

// formatDate shows a list date like Apple Mail: time today, "Yesterday",
// weekday within a week, else the date.
export function formatDate(iso, now = new Date(), locale) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (diff === 1) return "Yesterday";
  if (diff > 1 && diff < 7) return d.toLocaleDateString(locale, { weekday: "long" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
  return d.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

export function formatSize(n) {
  if (n < 1000) return n + " bytes";
  if (n < 1000 * 1000) return Math.round(n / 1000) + " KB";
  return (n / 1000 / 1000).toFixed(1).replace(/\.0$/, "") + " MB";
}

export function initials(name, addr) {
  const src = (name || (addr || "?").split("@")[0]).replace(/["']/g, "").trim();
  const words = src.split(name ? /[\s.@_-]+/ : /\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || "?").slice(0, 2).toUpperCase();
}

// colorFor picks a stable avatar colour for an address.
export function colorFor(s) {
  const colors = ["#ff9f0a", "#30b0c7", "#5e5ce6", "#ff375f", "#34c759", "#bf5af2", "#64d2ff", "#ac8e68", "#0a84ff"];
  let h = 0;
  for (const ch of s || "") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}

// Allowed elements when cleaning pasted HTML for the editor.
export const pasteTags = new Set(["B", "STRONG", "I", "EM", "U", "A", "UL", "OL", "LI", "P", "BR", "BLOCKQUOTE", "DIV", "PRE", "CODE", "H1", "H2", "H3", "S", "SUB", "SUP"]);

export function safeHref(href) {
  const h = (href || "").trim();
  return /^(https?:|mailto:)/i.test(h) ? h : "";
}

// normalizeURL turns "example.com" into "https://example.com" for links.
export function normalizeURL(s) {
  s = s.trim();
  if (!s) return "";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return "mailto:" + s;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s;
  return safeHref(s);
}

// textToHTML makes plain text into editor HTML.
export function textToHTML(s) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return s.split("\n").map((l) => (l ? "<div>" + esc(l) + "</div>" : "<div><br></div>")).join("");
}

// chunks yields the [start, end) ranges of an upload in pieces.
export function chunks(size, chunk) {
  const out = [];
  for (let off = 0; off < size || (size === 0 && out.length === 0); off += chunk) out.push([off, Math.min(size, off + chunk)]);
  return out;
}

// visibleRange is the slice of a virtual list to draw.
export function visibleRange(scrollTop, height, rowH, count, buffer = 8) {
  const first = Math.max(0, Math.floor(scrollTop / rowH) - buffer);
  const last = Math.min(count, Math.ceil((scrollTop + height) / rowH) + buffer);
  return [first, last];
}

// flattenFolders lists a folder tree with depths (for Move to…).
export function flattenFolders(tree, depth = 0, out = []) {
  for (const f of tree || []) {
    out.push({ ...f, depth });
    flattenFolders(f.children, depth + 1, out);
  }
  return out;
}
