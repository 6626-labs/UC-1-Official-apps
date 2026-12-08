// Reads the vector paths of a PDF (including .ai files that carry PDF data).
// It understands path, colour, clipping and form operators. Text, pictures
// and gradients are reported as left out. No DOM.
import * as g from "./core.js";
import * as model from "./model.js";

const MAX_FILE = 40e6, MAX_STREAM = 30e6, MAX_PATHS = 20000;

export async function inflate(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_STREAM) { reader.cancel(); throw new Error("too large"); }
      chunks.push(value);
    }
  } catch (e) {
    if (!total || e.message === "too large") throw e;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

const latin = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};

// tokens reads PDF syntax: numbers, names, strings, arrays, dictionaries,
// references and operators.
function reader(s) {
  let at = 0;
  const space = () => {
    for (;;) {
      while (at < s.length && " \t\r\n\f\0".includes(s[at])) at++;
      if (s[at] !== "%") return;
      while (at < s.length && s[at] !== "\n" && s[at] !== "\r") at++;
    }
  };
  const word = () => {
    const from = at;
    while (at < s.length && !" \t\r\n\f\0()<>[]{}/%".includes(s[at])) at++;
    return s.slice(from, at);
  };
  const value = (depth = 0) => {
    space();
    if (at >= s.length || depth > 40) return undefined;
    const c = s[at];
    if (c === "/") { at++; return { name: word() }; }
    if (c === "(") {
      let level = 0;
      do {
        if (s[at] === "\\") at++;
        else if (s[at] === "(") level++;
        else if (s[at] === ")") level--;
        at++;
      } while (level > 0 && at < s.length);
      return { string: true };
    }
    if (c === "<" && s[at + 1] === "<") {
      at += 2;
      const dict = {};
      for (;;) {
        space();
        if (s.startsWith(">>", at) || at >= s.length) { at += 2; return { dict }; }
        const key = value(depth + 1);
        dict[key?.name] = value(depth + 1);
      }
    }
    if (c === "<") { at = s.indexOf(">", at) + 1 || s.length; return { string: true }; }
    if (c === "[") {
      at++;
      const list = [];
      for (;;) {
        space();
        if (s[at] === "]" || at >= s.length) { at++; return list; }
        list.push(value(depth + 1));
      }
    }
    if ("]>){}".includes(c)) { at++; return { op: c }; }
    const w = word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) {
      const ref = /\s+(\d+)\s+R(?![A-Za-z0-9])/y;
      ref.lastIndex = at;
      const m = /^\d+$/.test(w) && ref.exec(s);
      if (m) { at = ref.lastIndex; return { ref: +w }; }
      return +w;
    }
    return { op: w };
  };
  return { value, space, done: () => at >= s.length, position: () => at, seek: (p) => { at = p; } };
}

// objects finds every indirect object by scanning, which also copes with
// files whose cross-reference table is damaged.
async function objects(bytes) {
  const text = latin(bytes);
  const table = new Map();
  const head = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = head.exec(text)) && table.size < 100000) {
    const r = reader(text);
    r.seek(head.lastIndex);
    const body = r.value();
    const entry = { value: body };
    r.space();
    if (text.startsWith("stream", r.position())) {
      let from = r.position() + 6;
      if (text[from] === "\r") from++;
      if (text[from] === "\n") from++;
      const length = body?.dict?.Length;
      let to = typeof length === "number" && text.slice(from + length, from + length + 30).includes("endstream") ? from + length : text.indexOf("endstream", from);
      if (to < 0) to = text.length;
      entry.raw = bytes.subarray(from, to);
      head.lastIndex = to;
    }
    table.set(+m[1], entry);
  }
  return { table, text };
}

async function decode(entry) {
  const filter = entry.value?.dict?.Filter;
  const names = (Array.isArray(filter) ? filter : filter ? [filter] : []).map((f) => f.name);
  let data = entry.raw;
  for (const name of names) {
    if (name !== "FlateDecode") return null;
    data = await inflate(data);
  }
  return data;
}

const cmyk = (c, m, y, k) => model.rgbToHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));

// readPdf returns the pages: [{width, height, nodes}] and what was left out.
export async function readPdf(bytes) {
  if (bytes.length > MAX_FILE) throw new Error("That PDF is too large");
  if (!latin(bytes.subarray(0, 1024)).includes("%PDF")) throw new Error("This file holds no PDF data (EPS and old AI files are not supported)");
  const { table, text } = await objects(bytes);
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(text)) throw new Error("That PDF is locked with a password");
  // Objects packed into object streams.
  for (const [, entry] of [...table]) {
    const dict = entry.value?.dict;
    if (dict?.Type?.name !== "ObjStm" || !entry.raw) continue;
    const data = await decode(entry);
    if (!data) continue;
    const s = latin(data), header = s.slice(0, dict.First).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < header.length && i / 2 < dict.N; i += 2) {
      const r = reader(s);
      r.seek(dict.First + header[i + 1]);
      if (!table.has(header[i])) table.set(header[i], { value: r.value() });
    }
  }
  const resolve = (v) => (v && v.ref !== undefined ? table.get(v.ref)?.value : v);
  const dictOf = (v) => resolve(v)?.dict || {};
  const dropped = new Set();

  const pages = [];
  const seen = new Set();
  const walkPages = (ref, inherited, depth) => {
    const dict = dictOf(ref);
    if (depth > 30 || seen.has(dict) || pages.length >= 100) return;
    seen.add(dict);
    const own = { ...inherited };
    for (const key of ["MediaBox", "Resources"]) if (dict[key]) own[key] = dict[key];
    if (dict.Type?.name === "Page") pages.push({ dict, ...own });
    else for (const kid of resolve(dict.Kids) || []) walkPages(kid, own, depth + 1);
  };
  const catalog = [...table.values()].find((e) => e.value?.dict?.Type?.name === "Catalog");
  if (catalog) walkPages(catalog.value.dict.Pages, {}, 0);
  if (!pages.length) throw new Error("No pages could be read from that PDF");

  let made = 0;
  const out = [];
  for (const page of pages) {
    const box = (resolve(page.MediaBox) || [0, 0, 612, 792]).map((v) => resolve(v));
    const k = 96 / 72;
    const width = Math.abs(box[2] - box[0]) * k, height = Math.abs(box[3] - box[1]) * k;
    const base = [k, 0, 0, -k, -Math.min(box[0], box[2]) * k, Math.max(box[1], box[3]) * k];
    const nodes = [];

    const run = async (data, resources, matrix, depth) => {
      const r = reader(latin(data));
      let state = { m: matrix, fill: "#000000", stroke: "#000000", width: 1, cap: "butt", join: "miter", dash: [], fa: 1, sa: 1 };
      const stack = [];
      let args = [], subs = [], sub = null, cur = [0, 0];
      const put = (x, y) => g.apply(state.m, x, y);
      const moveTo = (x, y) => { cur = [x, y]; sub = { closed: false, pts: [g.pt(...put(x, y))] }; subs.push(sub); };
      const curveTo = (x1, y1, x2, y2, x, y) => {
        if (!sub) moveTo(...cur);
        const last = sub.pts.at(-1);
        [last.ox, last.oy] = put(x1, y1);
        sub.pts.push(g.pt(...put(x, y), ...put(x2, y2)));
        cur = [x, y];
      };
      const paint = (fill, stroke, evenodd) => {
        const kept = subs.filter((s) => s.pts.length > 1);
        subs = [];
        sub = null;
        if (!kept.length || (!fill && !stroke) || ++made > MAX_PATHS) return;
        const style = model.style(null, null);
        if (fill) style.fills[0] = { paint: model.solid(state.fill), opacity: state.fa };
        if (stroke) {
          const s = model.strokeOf(model.solid(state.stroke), Math.max(0.1, state.width * g.meanScale(state.m)));
          Object.assign(s, { cap: state.cap, join: state.join, opacity: state.sa, dash: state.dash.map((d) => d * g.meanScale(state.m)) });
          style.strokes[0] = s;
        }
        nodes.push(model.path(kept, style, evenodd ? { rule: "evenodd" } : {}));
      };
      const setColour = (key, nums) => {
        const v = nums.filter((x) => typeof x === "number");
        if (v.length === 1) state[key] = model.rgbToHex(v[0] * 255, v[0] * 255, v[0] * 255);
        else if (v.length === 3) state[key] = model.rgbToHex(v[0] * 255, v[1] * 255, v[2] * 255);
        else if (v.length === 4) state[key] = cmyk(...v);
      };
      for (let steps = 0; !r.done() && steps < 3e6; steps++) {
        const token = r.value();
        if (token === undefined) break;
        if (!token || token.op === undefined) { args.push(token); continue; }
        const a = args;
        args = [];
        switch (token.op) {
          case "q": if (stack.length < 200) stack.push({ ...state }); break;
          case "Q": state = stack.pop() || state; break;
          case "cm": if (a.length === 6) state.m = g.mul(state.m, a); break;
          case "w": state.width = a[0]; break;
          case "J": state.cap = ["butt", "round", "square"][a[0]] || "butt"; break;
          case "j": state.join = ["miter", "round", "bevel"][a[0]] || "miter"; break;
          case "d": state.dash = (a[0] || []).filter((x) => x > 0); break;
          case "gs": {
            const gs = dictOf(dictOf(resources?.ExtGState)[a[0]?.name]);
            if (typeof gs.ca === "number") state.fa = gs.ca;
            if (typeof gs.CA === "number") state.sa = gs.CA;
            break;
          }
          case "m": moveTo(a[0], a[1]); break;
          case "l": if (!sub) moveTo(...cur); sub.pts.push(g.pt(...put(a[0], a[1]))); cur = [a[0], a[1]]; break;
          case "c": curveTo(...a); break;
          case "v": curveTo(cur[0], cur[1], a[0], a[1], a[2], a[3]); break;
          case "y": curveTo(a[0], a[1], a[2], a[3], a[2], a[3]); break;
          case "h": if (sub) { g.closeSub(sub); sub = null; } break;
          case "re": {
            const [x, y, w, h] = a;
            subs.push(g.polySub([put(x, y), put(x + w, y), put(x + w, y + h), put(x, y + h)]));
            cur = [x, y];
            sub = null;
            break;
          }
          case "S": paint(false, true); break;
          case "s": if (sub) g.closeSub(sub); paint(false, true); break;
          case "f": case "F": paint(true, false); break;
          case "f*": paint(true, false, true); break;
          case "B": paint(true, true); break;
          case "B*": paint(true, true, true); break;
          case "b": if (sub) g.closeSub(sub); paint(true, true); break;
          case "b*": if (sub) g.closeSub(sub); paint(true, true, true); break;
          case "n": subs = []; sub = null; break;
          case "W": case "W*": dropped.add("clipping"); break;
          case "g": case "rg": case "k": case "sc": case "scn": setColour("fill", a); break;
          case "G": case "RG": case "K": case "SC": case "SCN": setColour("stroke", a); break;
          case "Tj": case "TJ": case "'": case '"': dropped.add("text"); break;
          case "sh": dropped.add("gradients"); break;
          case "BI": {
            dropped.add("pictures");
            const s = latin(data), end = s.indexOf("EI", r.position());
            r.seek(end < 0 ? s.length : end + 2);
            break;
          }
          case "Do": {
            const ref = dictOf(resources?.XObject)[a[0]?.name];
            const entry = ref && table.get(ref.ref);
            const dict = entry?.value?.dict;
            if (dict?.Subtype?.name === "Form" && entry.raw && depth < 8) {
              const inner = await decode(entry);
              const m = resolve(dict.Matrix);
              if (inner) await run(inner, dict.Resources ? dictOf(dict.Resources) : resources, m ? g.mul(state.m, m) : state.m, depth + 1);
            } else dropped.add("pictures");
            break;
          }
          default: break;
        }
      }
    };

    const contents = page.dict.Contents;
    const list = Array.isArray(resolve(contents)) ? resolve(contents) : [contents];
    const parts = [];
    for (const ref of list) {
      const entry = ref && table.get(ref.ref);
      if (!entry?.raw) continue;
      const data = await decode(entry);
      if (data) parts.push(latin(data));
      else dropped.add("a compressed part this reader does not know");
    }
    const joined = parts.join("\n");
    await run(Uint8Array.from(joined, (c) => c.charCodeAt(0)), dictOf(page.Resources), base, 0);
    out.push({ width, height, nodes });
  }
  if (made > MAX_PATHS) dropped.add("some paths (too many)");
  return { pages: out, dropped: [...dropped] };
}
