// Page layout. The document is one ProseMirror editor; this plugin measures
// where each page's content ends and inserts spacers (widget decorations)
// that push the next content to the top of the next page:
//
//   block  a spacer before a top-level block,
//   line   an inline-block spacer before the first character of a line, so
//          a long paragraph splits across pages,
//   row    extra top padding on a table row's cells, so tables split
//          between rows.
//
// Pages, headers, footers and footnotes are drawn behind and in front of
// the editor (see PageLayer). Measuring is incremental: after an edit only
// the page before the change onwards is measured, and the walk stops as
// soon as a page break lands where it was before.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { STYLES } from "./model.js";

export const pageKey = new PluginKey("pages");

const KEEP = new Set(Object.keys(STYLES).filter((k) => STYLES[k].keep));

function mapBreaks(breaks, mapping) {
  const out = [];
  for (const b of breaks) {
    const r = mapping.mapResult(b.pos, 1);
    if (r.deleted && b.kind !== "block") continue;
    const nb = { ...b, pos: r.pos };
    if (b.kind === "row") nb.rowPos = mapping.map(b.rowPos, 1);
    if (b.kind === "inner") { nb.tocPos = mapping.map(b.tocPos, 1); nb.pos = nb.tocPos + 0.5; }
    if (out.length && (out[out.length - 1].pos > nb.pos || (out[out.length - 1].pos === nb.pos && nb.kind !== "inner"))) continue;
    out.push(nb);
  }
  return out;
}

function spacerBlock(h) {
  const el = document.createElement("div");
  el.className = "pg-sp";
  el.style.height = h + "px";
  return el;
}
function spacerInline(h) {
  const el = document.createElement("span");
  el.className = "pg-sp-i";
  el.style.height = h + "px";
  return el;
}

function buildDecos(doc, breaks) {
  const decos = [];
  const inner = new Map();
  for (const b of breaks) {
    if (b.kind === "inner") {
      const n = doc.nodeAt(b.tocPos);
      if (!n || n.type.name !== "toc") continue;
      if (!inner.has(b.tocPos)) inner.set(b.tocPos, []);
      inner.get(b.tocPos).push(`${b.idx}:${Math.max(0, b.h).toFixed(2)}`);
      continue;
    }
    const h = Math.max(0, b.h);
    const key = `${b.kind}${h.toFixed(2)}`;
    if (b.kind === "block") {
      if (b.pos > doc.content.size) continue;
      decos.push(Decoration.widget(b.pos, () => spacerBlock(h), { side: -1, key, ignoreSelection: true }));
    } else if (b.kind === "line") {
      if (b.pos >= doc.content.size) continue;
      decos.push(Decoration.widget(b.pos, () => spacerInline(h), { side: -1, key, ignoreSelection: true, marks: [] }));
    } else if (b.kind === "row") {
      const row = doc.nodeAt(b.rowPos);
      if (!row || row.type.spec.tableRole !== "row") continue;
      let p = b.rowPos + 1;
      row.forEach((cell) => {
        decos.push(Decoration.node(p, p + cell.nodeSize, { style: `padding-top:calc(3pt + ${h}px)` }));
        p += cell.nodeSize;
      });
    }
  }
  for (const [pos, list] of inner) decos.push(Decoration.node(pos, pos + 1, { "data-pg": list.join(",") }));
  return DecorationSet.create(doc, decos);
}

// changedRange returns the span of the new document a transaction touched.
function changedRange(tr) {
  let from = Infinity, to = -Infinity;
  tr.mapping.maps.forEach((map, i) => {
    map.forEach((_os, _oe, ns, ne) => {
      const rest = tr.mapping.slice(i + 1);
      from = Math.min(from, rest.map(ns, -1));
      to = Math.max(to, rest.map(ne, 1));
    });
  });
  return from === Infinity ? null : { from, to };
}

export function pagePlugin() {
  return new Plugin({
    key: pageKey,
    state: {
      init: (_, state) => ({ breaks: [], decos: DecorationSet.empty, dirty: { from: 0, to: state.doc.content.size }, info: null }),
      apply(tr, ps) {
        const meta = tr.getMeta(pageKey);
        if (meta) {
          return { breaks: meta.breaks, decos: buildDecos(tr.doc, meta.breaks), dirty: meta.dirty || null, info: meta.info || ps.info };
        }
        if (!tr.docChanged) return ps;
        const ch = changedRange(tr);
        let dirty = ps.dirty ? { from: tr.mapping.map(ps.dirty.from, -1), to: tr.mapping.map(ps.dirty.to, 1) } : null;
        if (ch) dirty = dirty ? { from: Math.min(dirty.from, ch.from), to: Math.max(dirty.to, ch.to) } : ch;
        return { breaks: mapBreaks(ps.breaks, tr.mapping), decos: ps.decos.map(tr.mapping, tr.doc), dirty, info: ps.info };
      },
    },
    props: {
      decorations: (state) => pageKey.getState(state).decos,
    },
  });
}

// Paginator measures the view and dispatches new breaks.
export class Paginator {
  constructor(view, opts) {
    this.view = view;
    this.opts = opts; // { geometry(): {box, gap, flow}, onLayout(info), measureBox }
    this.timer = null;
    this.firstAt = 0;
    this.layoutKey = "";
    this.fnCache = new Map();
  }

  // schedule runs a pass shortly after typing pauses, and at least every
  // 700 ms during long bursts.
  schedule(full) {
    if (full) this.forceFull = true;
    const now = performance.now();
    if (!this.timer) this.firstAt = now;
    clearTimeout(this.timer);
    const wait = now - this.firstAt > 700 ? 0 : 140;
    this.timer = setTimeout(() => { this.timer = null; this.run(); }, wait);
  }

  run() {
    const view = this.view;
    if (view.isDestroyed) return;
    const geo = this.opts.geometry();
    const ps = pageKey.getState(view.state);
    if (geo.flow) {
      if (ps.breaks.length) view.dispatch(view.state.tr.setMeta(pageKey, { breaks: [], info: { pages: 1, footnotes: [[]], headingPages: new Map() } }).setMeta("addToHistory", false));
      this.opts.onLayout({ pages: 1, footnotes: [[]], headingPages: new Map(), flow: true });
      return;
    }
    const key = JSON.stringify([geo.box, geo.gap]);
    let full = this.forceFull || key !== this.layoutKey;
    this.forceFull = false;
    this.layoutKey = key;
    if (!ps.dirty && !full && ps.info) { this.opts.onLayout(ps.info); return; }
    const t0 = performance.now();
    const res = this.walk(view.state, ps, geo, full);
    this.lastMs = performance.now() - t0;
    view.dispatch(view.state.tr.setMeta(pageKey, { breaks: res.breaks, info: res.info, dirty: null }).setMeta("addToHistory", false));
    this.opts.onLayout(res.info);
  }

  measureFootnotes(doc, width) {
    const todo = [];
    doc.descendants((n) => {
      if (n.type.name === "footnote" && !this.fnCache.has(width + "\u0000" + n.attrs.text)) todo.push(n.attrs.text);
      return !n.isTextblock || n.childCount > 0;
    });
    if (!todo.length) return;
    const box = this.opts.measureBox;
    box.style.width = width + "px";
    box.replaceChildren(...todo.map((t, i) => { const d = document.createElement("div"); d.className = "fn-item"; d.textContent = `${i + 1} ${t}`; return d; }));
    const kids = [...box.children];
    kids.forEach((d, i) => this.fnCache.set(width + "\u0000" + todo[i], d.offsetHeight + 2));
    box.replaceChildren();
  }

  walk(state, ps, geo, full) {
    const view = this.view;
    const doc = state.doc;
    const { box, gap } = geo;
    const H = box.h - box.top - box.bottom;
    const contentW = box.w - box.left - box.right;
    this.measureFootnotes(doc, contentW);
    const fnH = (list) => list.length ? 14 + list.reduce((s, f) => s + (this.fnCache.get(contentW + "\u0000" + f.text) || 16), 0) : 0;

    const old = ps.breaks;
    const prefix = [0];
    for (const b of old) prefix.push(prefix[prefix.length - 1] + b.h);
    const shiftAt = (pos) => {
      let lo = 0, hi = old.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (old[mid].pos <= pos) lo = mid + 1; else hi = mid; }
      return prefix[lo];
    };
    const pm = view.dom;
    const pr = pm.getBoundingClientRect();
    const scale = pr.width / box.w || 1;
    const vis = (y) => (y - pr.top) / scale - box.top;
    const coords = (pos) => { try { return view.coordsAtPos(pos, 1); } catch { return null; } };

    const dirty = full || !ps.dirty ? { from: 0, to: doc.content.size } : ps.dirty;
    // Start at the page before the one holding the first change.
    let startPage = 0;
    if (!full) {
      let p0 = 0;
      while (p0 < old.length && old[p0].pos <= dirty.from) p0++;
      startPage = Math.max(0, p0 - 1);
    }
    const breaks = old.slice(0, startPage);
    let pageStart = 0;
    let startPos = 0;
    if (startPage > 0) {
      const b = old[startPage - 1];
      startPos = b.kind === "row" ? b.rowPos : b.pos;
      let top = null;
      if (b.kind === "line") { const c = coords(b.pos); if (c) top = vis(c.top) - shiftAt(b.pos); }
      else {
        const dom = view.nodeDOM(startPos);
        if (dom && dom.getBoundingClientRect) top = vis(dom.getBoundingClientRect().top) - shiftAt(startPos);
      }
      if (top == null) { startPage = 0; breaks.length = 0; startPos = 0; } else pageStart = top;
    }
    let fnPage = [];
    let done = false;
    let prev = null; // last block placed: {pos, top, keep, page}

    const newPage = (kind, pos, top, extra = {}) => {
      const h = pageStart + H - top + box.bottom + gap + box.top;
      const b = { kind, pos, h: Math.max(0, h), ...extra };
      breaks.push(b);
      pageStart = top;
      fnPage = [];
      prev = null;
      // Stop when the layout after this point is what it was before.
      if (pos > dirty.to) {
        const j = old.findIndex((o) => o.pos === pos && o.kind === kind);
        if (j >= 0) {
          for (let k = j + 1; k < old.length; k++) breaks.push(old[k]);
          done = true;
        }
      }
    };

    const footnotesIn = (node, pos) => {
      const out = [];
      if (node.isLeaf) return out;
      node.descendants((n, p) => { if (n.type.name === "footnote") out.push({ pos: pos + 1 + p, text: n.attrs.text }); });
      return out;
    };

    let forceNext = false;
    const blocks = [];
    doc.forEach((node, offset) => { if (offset + node.nodeSize > startPos) blocks.push([node, offset]); });

    for (const [node, pos] of blocks) {
      if (done) break;
      const end = pos + node.nodeSize;
      const dom = view.nodeDOM(pos);
      if (!dom || !dom.getBoundingClientRect) continue;
      const r = dom.getBoundingClientRect();
      let top = vis(r.top) - shiftAt(pos);
      const bottom = vis(r.bottom) - shiftAt(end - 0.25);
      if (forceNext) {
        forceNext = false;
        newPage("block", pos, top);
        if (done) break;
      }
      if (node.type.name === "page_break") { forceNext = true; continue; }
      let fns = footnotesIn(node, pos);
      let guard = 0;
      while (!done && guard++ < 200) {
        const limit = pageStart + H - fnH(fnPage.concat(fns));
        if (bottom <= limit + 0.5) { fnPage = fnPage.concat(fns); break; }
        let handled = false;
        if (node.isTextblock && node.content.size > 0) {
          // First character of the first line that does not fit.
          let lo = pos + 1, hi = end - 1, q = -1;
          const firstC = coords(pos + 1);
          const firstTop = firstC ? vis(firstC.top) - shiftAt(pos + 1) : top;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const c = coords(mid);
            const b = c ? vis(c.bottom) - shiftAt(mid) : Infinity;
            if (b > limit) { q = mid; hi = mid - 1; } else lo = mid + 1;
          }
          if (q > 0) {
            const c = coords(q);
            const lt = c ? vis(c.top) - shiftAt(q) : top;
            if (lt > firstTop + 1 && lt > pageStart + 1) {
              fnPage = fnPage.concat(fns.filter((f) => f.pos < q));
              fns = fns.filter((f) => f.pos >= q);
              newPage("line", q, lt);
              handled = true;
            }
          }
        } else if (node.type.spec.tableRole === "table") {
          let rp = pos + 1;
          let rowIdx = 0;
          for (let i = 0; i < node.childCount && !handled; i++) {
            const row = node.child(i);
            const rdom = view.nodeDOM(rp);
            if (rdom && rdom.getBoundingClientRect) {
              const rr = rdom.getBoundingClientRect();
              const rt = vis(rr.top) - shiftAt(rp);
              const rb = vis(rr.bottom) - shiftAt(rp + row.nodeSize - 1);
              if (rb > limit && rowIdx > 0 && rt > pageStart + 1) {
                newPage("row", rp + 1, rt, { rowPos: rp });
                handled = true;
              }
            }
            rp += row.nodeSize;
            rowIdx++;
          }
        } else if (node.type.name === "toc") {
          // A long table of contents splits between entries.
          const rows = dom.querySelectorAll(".toc-e");
          const olds = old.filter((o) => o.kind === "inner" && o.tocPos === pos);
          for (let i = 1; i < rows.length && !handled; i++) {
            const extra = olds.filter((o) => o.idx <= i).reduce((sum, o) => sum + o.h, 0);
            const rr = rows[i].getBoundingClientRect();
            const rt = vis(rr.top) - shiftAt(pos) - extra;
            const rb = vis(rr.bottom) - shiftAt(pos) - extra;
            if (rb > limit && rt > pageStart + 1) {
              newPage("inner", pos + 0.5, rt, { tocPos: pos, idx: i });
              handled = true;
            }
          }
        }
        if (handled) continue;
        if (top > pageStart + 1) {
          if (prev && prev.keep && prev.top > pageStart + 1) newPage("block", prev.pos, prev.top);
          else newPage("block", pos, top);
          if (done) break;
          // Footnotes of a heading moved along stay approximately right.
          continue;
        }
        // Taller than a page: let it run over.
        fnPage = fnPage.concat(fns);
        break;
      }
      prev = { pos, top: Math.max(top, pageStart), keep: node.type.name === "paragraph" && KEEP.has(node.attrs.style) && !node.attrs.list };
    }

    // Page of every footnote and heading, from the final breaks.
    const pageOf = (p) => {
      let lo = 0, hi = breaks.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid].pos <= p) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const pages = breaks.length + 1;
    const footnotes = Array.from({ length: pages }, () => []);
    const headingPages = new Map();
    let fnNum = 0;
    doc.descendants((n, p) => {
      if (n.type.name === "footnote") footnotes[pageOf(p)].push({ num: ++fnNum, text: n.attrs.text, pos: p });
      else if (n.type.name === "paragraph" && STYLES[n.attrs.style] && (STYLES[n.attrs.style].level || n.attrs.style === "title")) headingPages.set(p, pageOf(p) + 1);
      return !n.isTextblock || n.childCount > 0;
    });
    return { breaks, info: { pages, footnotes, headingPages, breaks } };
  }
}

// PageLayer draws page sheets behind the editor and the margins, headers,
// footers and footnotes in front of it.
export class PageLayer {
  constructor(stack, bg, fg) {
    this.stack = stack;
    this.bg = bg;
    this.fg = fg;
    this.key = "";
  }

  render(info, geo, env, extra) {
    const { box, gap, flow } = geo;
    const pages = flow ? 1 : info.pages;
    const total = pages * box.h + (pages - 1) * gap;
    const key = JSON.stringify([pages, box, gap, flow, env.header, env.footer, env.firstPage, extra.title, info.footnotes && info.footnotes.map((p) => p.map((f) => f.num + f.text))]);
    this.stack.style.setProperty("--doc-min", flow ? "auto" : total + "px");
    if (key === this.key) return;
    this.key = key;
    if (flow) { this.bg.replaceChildren(); this.fg.replaceChildren(); return; }
    const bgs = [], fgs = [];
    const date = new Date().toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" });
    const fill = (s, i) => String(s || "").replace(/\{page\}/g, i + 1).replace(/\{pages\}/g, pages).replace(/\{title\}/g, extra.title || "").replace(/\{date\}/g, date);
    const zone = (cls, z, i, y) => {
      const el = document.createElement("div");
      el.className = cls;
      el.style.top = y + "px";
      el.style.left = box.left + "px";
      el.style.width = box.w - box.left - box.right + "px";
      for (const part of ["left", "center", "right"]) {
        const s = document.createElement("span");
        s.textContent = fill(z[part], i);
        el.append(s);
      }
      el.dataset.page = i;
      return el;
    };
    for (let i = 0; i < pages; i++) {
      const top = i * (box.h + gap);
      const sheet = document.createElement("div");
      sheet.className = "sheet-page";
      sheet.style.top = top + "px";
      sheet.style.height = box.h + "px";
      bgs.push(sheet);
      if (i > 0) {
        const band = document.createElement("div");
        band.className = "pg-band";
        const bt = top - gap - box.bottom;
        band.style.top = bt + "px";
        band.style.height = box.bottom + gap + box.top + "px";
        band.style.setProperty("--b1", box.bottom + "px");
        band.style.setProperty("--b2", box.bottom + gap + "px");
        fgs.push(band);
      }
      const first = i === 0 && env.firstPage.different;
      const hz = first ? env.firstPage.header : env.header;
      const fz = first ? env.firstPage.footer : env.footer;
      const hy = top + Math.max(12, box.top / 2 - 8);
      const fy = top + box.h - Math.max(12, box.bottom / 2 - 8) - 14;
      fgs.push(zone("pg-head", hz, i, hy), zone("pg-foot", fz, i, fy));
      const fns = info.footnotes && info.footnotes[i];
      if (fns && fns.length) {
        const anchor = document.createElement("div");
        anchor.className = "pg-fn-anchor";
        anchor.style.top = top + box.h - box.bottom + "px";
        anchor.style.left = box.left + "px";
        anchor.style.width = box.w - box.left - box.right + "px";
        const area = document.createElement("div");
        area.className = "pg-fns";
        anchor.append(area);
        for (const f of fns) {
          const d = document.createElement("div");
          d.className = "fn-item";
          d.dataset.pos = f.pos;
          const n = document.createElement("sup");
          n.textContent = f.num;
          d.append(n, " " + f.text);
          area.append(d);
        }
        fgs.push(anchor);
      }
    }
    this.bg.replaceChildren(...bgs);
    this.fg.replaceChildren(...fgs);
  }
}
