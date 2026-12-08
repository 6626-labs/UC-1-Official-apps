// .pptx import: our own reader over JSZip (MIT option) and the small XML
// parser. Best effort but solid for common decks: text boxes with
// formatting and inherited placeholder styles, shapes, lines, pictures
// (crop, mask), tables, charts, backgrounds, notes, sections, hidden
// slides, transitions and the slide size. Loaded lazily.
import JSZip from "jszip";
import { parseXml, kid, kidsOf, path, all, local } from "./xml.js";
import { FORMAT, newId, syncLine, newSlideShell } from "./model.js";
import { THEMES, deckTheme } from "./themes.js";
import { SHAPE_NAMES } from "./shapes.js";
import { hexToRgb, rgbToHex, rgbToHsl, hslToRgb } from "./color.js";

const U = (emu) => (+emu || 0) / 6350; // EMU to stage units
const SCHEME = { bg1: "bg", lt1: "bg", tx1: "tx", dk1: "tx", bg2: "bg2", lt2: "bg2", tx2: "tx2", dk2: "tx2", accent1: "a1", accent2: "a2", accent3: "a3", accent4: "a4", accent5: "a5", accent6: "a6", hlink: "a1", folHlink: "a4" };
const PRST_COLORS = { black: "#000000", white: "#FFFFFF", red: "#FF0000", green: "#008000", blue: "#0000FF", yellow: "#FFFF00", gray: "#808080", grey: "#808080" };
const MEDIA_EXT = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
const LAYOUT_TYPES = { title: "title", obj: "titleContent", tx: "titleContent", secHead: "section", twoObj: "twoContent", twoTxTwoObj: "comparison", titleOnly: "titleOnly", blank: "blank", picTx: "pictureCaption", objTx: "titleContent" };
const MAX_SLIDES = 1000;

function dirOf(p) { return p.slice(0, p.lastIndexOf("/") + 1); }
function resolvePath(base, target) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (dirOf(base) + target).split("/");
  const out = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
}

class Reader {
  constructor(zip) {
    this.zip = zip;
    this.xmlCache = new Map();
    this.relCache = new Map();
    this.media = new Map(); // zip path -> {name, bytes, type}
  }
  async xml(p) {
    if (!this.xmlCache.has(p)) {
      const f = this.zip.file(p);
      this.xmlCache.set(p, f ? parseXml(await f.async("string")) : null);
    }
    return this.xmlCache.get(p);
  }
  async rels(p) {
    if (!this.relCache.has(p)) {
      const rp = dirOf(p) + "_rels/" + p.slice(p.lastIndexOf("/") + 1) + ".rels";
      const x = await this.xml(rp);
      const m = new Map();
      if (x) for (const r of kidsOf(x, "Relationship")) m.set(r.attrs.Id, { target: r.attrs.TargetMode === "External" ? null : resolvePath(p, r.attrs.Target), type: r.attrs.Type || "", external: r.attrs.TargetMode === "External" });
      this.relCache.set(p, m);
    }
    return this.relCache.get(p);
  }
  async relOfType(p, suffix) {
    for (const r of (await this.rels(p)).values()) if (r.type.endsWith(suffix)) return r.target;
    return null;
  }
  async mediaFor(part, rid) {
    const r = (await this.rels(part)).get(rid);
    if (!r || !r.target) return null;
    if (this.media.has(r.target)) return this.media.get(r.target).name;
    const f = this.zip.file(r.target);
    if (!f) return null;
    let ext = r.target.slice(r.target.lastIndexOf(".") + 1).toLowerCase();
    if (ext === "jpeg") ext = "jpg";
    if (!MEDIA_EXT[ext]) return null; // emf, wmf, tiff… cannot be shown in a browser
    const bytes = await f.async("uint8array");
    const name = newId(16) + "." + ext;
    this.media.set(r.target, { name, bytes, type: MEDIA_EXT[ext] });
    return name;
  }
}

// ---- colours -----------------------------------------------------------------

function colorOf(ctx, el) {
  // el: a fill element such as a:solidFill, or the colour element itself.
  if (!el) return null;
  const c = /Clr$/.test(local(el.name)) ? el : el.kids.find((k) => /Clr$/.test(local(k.name)));
  if (!c) return null;
  let key = null, hex = null;
  switch (local(c.name)) {
    case "srgbClr": hex = "#" + (c.attrs.val || "000000").toUpperCase(); break;
    case "sysClr": hex = "#" + (c.attrs.lastClr || (c.attrs.val === "window" ? "FFFFFF" : "000000")).toUpperCase(); break;
    case "prstClr": hex = PRST_COLORS[c.attrs.val] || "#000000"; break;
    case "schemeClr": {
      let v = c.attrs.val;
      if (v === "phClr" && ctx.phClr) return ctx.phClr;
      if (ctx.clrMap && ctx.clrMap[v]) v = ctx.clrMap[v];
      key = SCHEME[v] || "tx";
      break;
    }
    default: return null;
  }
  let alpha;
  const mods = {};
  for (const m of c.kids) mods[local(m.name)] = +m.attrs.val / 100000;
  if (mods.alpha !== undefined) alpha = mods.alpha;
  const tweak = ["lumMod", "lumOff", "tint", "shade"].some((k) => mods[k] !== undefined);
  if (tweak) {
    let rgb = hexToRgb(hex || ctx.theme.colors[key] || "#000000");
    if (mods.tint !== undefined) rgb = rgb.map((v) => v + (255 - v) * (1 - mods.tint));
    if (mods.shade !== undefined) rgb = rgb.map((v) => v * mods.shade);
    if (mods.lumMod !== undefined || mods.lumOff !== undefined) {
      const hsl = rgbToHsl(rgb);
      hsl[2] = Math.max(0, Math.min(1, hsl[2] * (mods.lumMod === undefined ? 1 : mods.lumMod) + (mods.lumOff || 0)));
      rgb = hslToRgb(hsl);
    }
    hex = rgbToHex(...rgb);
    key = null;
  }
  return { color: key || hex, alpha };
}

function fillOf(ctx, spPr, styleEl) {
  if (spPr) {
    for (const k of spPr.kids) {
      const n = local(k.name);
      if (n === "noFill") return { type: "none" };
      if (n === "solidFill") {
        const c = colorOf(ctx, k);
        return c ? { type: "solid", color: c.color, ...(c.alpha !== undefined && c.alpha < 1 ? { alpha: c.alpha } : {}) } : null;
      }
      if (n === "gradFill") return gradOf(ctx, k);
    }
  }
  const ref = styleEl && kid(styleEl, "a:fillRef");
  if (ref && +ref.attrs.idx > 0) {
    const c = colorOf(ctx, ref);
    if (c) return { type: "solid", color: c.color };
  }
  return null;
}

function gradOf(ctx, g) {
  const stops = kidsOf(kid(g, "a:gsLst"), "a:gs").map((s) => {
    const c = colorOf(ctx, s) || { color: "#000000" };
    const st = { pos: +s.attrs.pos / 100000, color: c.color };
    if (c.alpha !== undefined && c.alpha < 1) st.alpha = c.alpha;
    return st;
  }).sort((a, b) => a.pos - b.pos);
  if (!stops.length) return null;
  if (kid(g, "a:path")) return { type: "grad", kind: "radial", stops };
  const lin = kid(g, "a:lin");
  const ang = lin ? +lin.attrs.ang / 60000 : 0;
  return { type: "grad", angle: Math.round((ang + 90) % 360), stops };
}

const DASHES = { solid: "solid", dash: "dash", sysDash: "dash", lgDash: "longDash", sysDot: "dot", dot: "dot", dashDot: "dashDot", sysDashDot: "dashDot", lgDashDot: "dashDot", lgDashDotDot: "dashDot", sysDashDotDot: "dashDot" };
const ENDS = { triangle: "triangle", arrow: "arrow", stealth: "triangle", oval: "oval", diamond: "diamond" };

function lineOf(ctx, spPr, styleEl) {
  const ln = spPr && kid(spPr, "a:ln");
  let color = null, w = null;
  if (ln) {
    if (kid(ln, "a:noFill")) return null;
    const sf = kid(ln, "a:solidFill");
    if (sf) color = colorOf(ctx, sf);
    if (ln.attrs.w) w = +ln.attrs.w / 12700;
  }
  const ref = styleEl && kid(styleEl, "a:lnRef");
  if (!color && ref && +ref.attrs.idx > 0) color = colorOf(ctx, ref);
  if (!color) return null;
  const out = { color: color.color, w: w || (ref ? 0.75 * Math.max(1, +ref.attrs.idx) : 1), dash: "solid", head: "none", tail: "none" };
  if (color.alpha !== undefined && color.alpha < 1) out.alpha = color.alpha;
  const pd = ln && kid(ln, "a:prstDash");
  if (pd) out.dash = DASHES[pd.attrs.val] || "solid";
  const he = ln && kid(ln, "a:headEnd"), te = ln && kid(ln, "a:tailEnd");
  if (he && ENDS[he.attrs.type]) out.head = ENDS[he.attrs.type];
  if (te && ENDS[te.attrs.type]) out.tail = ENDS[te.attrs.type];
  return out;
}

function shadowOf(ctx, spPr) {
  const sh = spPr && path(spPr, "a:effectLst/a:outerShdw");
  if (!sh) return null;
  const c = colorOf(ctx, sh) || { color: "#000000", alpha: 0.35 };
  const dist = U(sh.attrs.dist || 0), dir = (+sh.attrs.dir || 0) / 60000 * (Math.PI / 180);
  return { color: c.color, alpha: c.alpha === undefined ? 1 : c.alpha, blur: U(sh.attrs.blurRad || 0), x: Math.round(Math.cos(dir) * dist), y: Math.round(Math.sin(dir) * dist) };
}

// ---- geometry ----------------------------------------------------------------

function xfrmOf(el) {
  if (!el) return null;
  const off = kid(el, "a:off"), ext = kid(el, "a:ext");
  if (!off || !ext) return null;
  return {
    x: U(off.attrs.x), y: U(off.attrs.y), w: U(ext.attrs.cx), h: U(ext.attrs.cy),
    rot: (+el.attrs.rot || 0) / 60000, flipH: el.attrs.flipH === "1", flipV: el.attrs.flipV === "1",
    chOff: kid(el, "a:chOff"), chExt: kid(el, "a:chExt"),
  };
}

// A group maps its children's coordinates into the slide's.
function groupMap(g, outer) {
  const sx = g.chExt && +g.chExt.attrs.cx ? g.w / U(g.chExt.attrs.cx) : 1;
  const sy = g.chExt && +g.chExt.attrs.cy ? g.h / U(g.chExt.attrs.cy) : 1;
  const ox = g.chOff ? U(g.chOff.attrs.x) : 0, oy = g.chOff ? U(g.chOff.attrs.y) : 0;
  return (b) => {
    const r = { ...b, x: g.x + (b.x - ox) * sx, y: g.y + (b.y - oy) * sy, w: b.w * sx, h: b.h * sy };
    return outer ? outer(r) : r;
  };
}

// ---- text --------------------------------------------------------------------

function mergeLevel(dst, lvl) {
  if (!lvl) return dst;
  const out = { ...dst };
  const a = lvl.attrs;
  if (a.algn) out.align = { l: "l", ctr: "c", r: "r", just: "j", dist: "j" }[a.algn] || out.align;
  for (const k of lvl.kids) {
    const n = local(k.name);
    if (n === "buNone") out.list = "none";
    else if (n === "buChar") out.list = "bullet";
    else if (n === "buAutoNum") out.list = "number";
    else if (n === "lnSpc") { const p = kid(k, "a:spcPct"); if (p) out.lh = +p.attrs.val / 100000; }
    else if (n === "spcBef") { const p = kid(k, "a:spcPts"); if (p) out.sb = +p.attrs.val / 100; }
    else if (n === "spcAft") { const p = kid(k, "a:spcPts"); if (p) out.sa = +p.attrs.val / 100; }
    else if (n === "defRPr") Object.assign(out, runProps(null, k, out));
  }
  return out;
}

function runProps(ctx, rPr, base = {}) {
  const out = {};
  if (!rPr) return out;
  const a = rPr.attrs;
  if (a.sz) out.size = +a.sz / 100;
  if (a.b !== undefined) out.b = a.b === "1" || a.b === "true" ? 1 : 0;
  if (a.i !== undefined) out.i = a.i === "1" || a.i === "true" ? 1 : 0;
  if (a.u !== undefined) out.u = a.u !== "none" ? 1 : 0;
  if (a.strike !== undefined) out.s = a.strike !== "noStrike" ? 1 : 0;
  if (a.baseline) out.sup = +a.baseline > 0 ? 1 : +a.baseline < 0 ? -1 : 0;
  for (const k of rPr.kids) {
    const n = local(k.name);
    if (n === "solidFill") { const c = colorOf(ctx || base._ctx, k); if (c) out.color = c.color; }
    else if (n === "highlight") { const c = colorOf(ctx || base._ctx, k); if (c) out.hl = c.color; }
    else if (n === "latin" && k.attrs.typeface) out.font = k.attrs.typeface === "+mj-lt" ? "+h" : k.attrs.typeface === "+mn-lt" ? "+b" : k.attrs.typeface;
    else if (n === "hlinkClick") out._link = k.attrs["r:id"];
  }
  return out;
}

const RUN_KEYS = ["size", "b", "i", "u", "s", "color", "hl", "font", "sup"];

// levelStyles builds, for each list level, the paragraph/run defaults a text
// body inherits: master text styles, then master, layout and own list styles.
function levelStyles(sources, ctx) {
  const out = [];
  for (let l = 0; l < 9; l++) {
    let st = { _ctx: ctx };
    for (const src of sources) if (src) st = mergeLevel(st, kid(src, `a:lvl${l + 1}pPr`));
    out.push(st);
  }
  return out;
}

function parseTextBody(ctx, txBody, sources, phRole) {
  const levels = levelStyles([...sources, kid(txBody, "a:lstStyle")], ctx);
  const ps = [];
  let first = null;
  for (const p of kidsOf(txBody, "a:p")) {
    const pPr = kid(p, "a:pPr");
    const lvl = pPr && pPr.attrs.lvl ? Math.min(4, +pPr.attrs.lvl) : 0;
    const eff = mergeLevel(levels[lvl] || levels[0], pPr);
    if (pPr) for (const k of pPr.kids) if (local(k.name) === "defRPr") Object.assign(eff, runProps(ctx, k));
    const para = { runs: [] };
    if (eff.align) para.align = eff.align;
    if (lvl) para.lvl = lvl;
    if (eff.list && eff.list !== "none") para.list = eff.list;
    if (eff.lh && Math.abs(eff.lh - 1) > 0.01) para.lh = Math.round(eff.lh * 100) / 100;
    if (eff.sb) para.sb = eff.sb;
    if (eff.sa) para.sa = eff.sa;
    for (const r of p.kids) {
      const n = local(r.name);
      if (n === "r" || n === "fld") {
        const props = { ...pick(eff), ...runProps(ctx, kid(r, "a:rPr")) };
        const t = kid(r, "a:t");
        para.runs.push({ t: t ? t.text : "", ...props });
      } else if (n === "br") {
        const props = { ...pick(eff), ...runProps(ctx, kid(r, "a:rPr")) };
        para.runs.push({ t: "\n", ...props });
      }
    }
    if (!para.runs.length) {
      const end = kid(p, "a:endParaRPr");
      para._end = { ...pick(eff), ...runProps(ctx, end) };
    }
    if (!first && (para.runs[0] || para._end)) first = para.runs[0] || para._end;
    ps.push(para);
  }
  // The box's defaults come from its first run; runs keep differences.
  const f = first || pick(levels[0]);
  const def = { size: f.size || 18, font: f.font || (phRole === "title" ? "+h" : "+b"), color: f.color || "tx" };
  if (f.b) def.b = 1;
  if (f.i) def.i = 1;
  const align = ps[0] && ps[0].align;
  if (align) def.align = align;
  for (const p of ps) {
    if (p.align === def.align) delete p.align;
    for (const r of p.runs) {
      for (const k of RUN_KEYS) {
        const dv = k === "b" || k === "i" ? def[k] || 0 : def[k];
        if (r[k] === undefined || r[k] === dv || (!r[k] && !dv)) delete r[k];
      }
      delete r._link;
    }
    // Merge neighbouring runs that look the same.
    const merged = [];
    for (const r of p.runs) {
      const last = merged[merged.length - 1];
      if (last && RUN_KEYS.every((k) => last[k] === r[k])) last.t += r.t;
      else merged.push(r);
    }
    p.runs = merged.filter((r) => r.t !== "");
    delete p._end;
  }
  return { paras: ps, defaults: def };
}

function pick(st) {
  const o = {};
  for (const k of RUN_KEYS) if (st[k] !== undefined) o[k] = st[k];
  return o;
}

function bodyProps(bodyPr, inherited) {
  const out = { valign: "t", fit: "none", inset: [14.4, 7.2, 14.4, 7.2], ...inherited };
  if (!bodyPr) return out;
  const a = bodyPr.attrs;
  if (a.anchor) out.valign = { t: "t", ctr: "m", b: "b", just: "m", dist: "m" }[a.anchor] || "t";
  const ins = [a.lIns, a.tIns, a.rIns, a.bIns];
  out.inset = out.inset.map((v, i) => (ins[i] !== undefined ? U(ins[i]) : v));
  if (kid(bodyPr, "a:normAutofit")) {
    out.fit = "shrink";
    const fs = kid(bodyPr, "a:normAutofit").attrs.fontScale;
    if (fs) out.scale = +fs / 100000;
  } else if (kid(bodyPr, "a:spAutoFit")) out.fit = "grow";
  else if (kid(bodyPr, "a:noAutofit")) out.fit = "none";
  return out;
}

// ---- placeholders ------------------------------------------------------------

function phOf(sp) {
  const nv = kid(sp, "p:nvSpPr") || kid(sp, "p:nvPicPr") || kid(sp, "p:nvGraphicFramePr");
  return nv ? path(nv, "p:nvPr/p:ph") : null;
}

function findPh(tree, ph) {
  if (!tree || !ph) return null;
  const sps = all(tree, "p:sp");
  const type = ph.attrs.type || "body", idx = ph.attrs.idx;
  const norm = (t) => (t === "ctrTitle" ? "title" : t || "body");
  if (idx !== undefined) {
    const m = sps.find((s) => { const p = phOf(s); return p && p.attrs.idx === idx; });
    if (m) return m;
  }
  return sps.find((s) => { const p = phOf(s); return p && norm(p.attrs.type) === norm(type); }) || null;
}

// ---- main ----------------------------------------------------------------------

export async function importPptx(bytes, env = {}) {
  const zip = await JSZip.loadAsync(bytes);
  const R = new Reader(zip);
  const presPath = "ppt/presentation.xml";
  const pres = await R.xml(presPath);
  if (!pres) throw new Error("This is not a PowerPoint file (.pptx).");
  const sz = kid(pres, "p:sldSz");
  const size = sz ? { w: Math.round(U(sz.attrs.cx)), h: Math.round(U(sz.attrs.cy)) } : { w: 1920, h: 1080 };

  // Theme: from the first master.
  const masterPath = await R.relOfType(presPath, "/slideMaster");
  const themePath = masterPath ? await R.relOfType(masterPath, "/theme") : null;
  const themeX = themePath ? await R.xml(themePath) : null;
  const scheme = themeX ? all(themeX, "a:clrScheme")[0] : null;
  let theme;
  const ours = scheme && /^UC-1 (\w+)$/.exec(scheme.attrs.name || "");
  if (ours && THEMES.some((t) => t.id === ours[1])) theme = deckTheme(ours[1]);
  else {
    theme = deckTheme("white");
    theme.id = "custom";
    theme.name = "Imported";
    theme.style = { ...theme.style, align: "l" };
  }
  if (scheme) {
    const get = (n) => { const e = kid(scheme, "a:" + n); const c = e && colorOf({ theme }, e); return c && c.color[0] === "#" ? c.color : null; };
    const map = { tx: "dk1", bg: "lt1", tx2: "dk2", bg2: "lt2", a1: "accent1", a2: "accent2", a3: "accent3", a4: "accent4", a5: "accent5", a6: "accent6" };
    for (const [k, n] of Object.entries(map)) { const v = get(n); if (v) theme.colors[k] = v; }
  }
  if (themeX) {
    const maj = all(themeX, "a:majorFont")[0], min = all(themeX, "a:minorFont")[0];
    const lat = (e) => { const l = e && kid(e, "a:latin"); return l && l.attrs.typeface ? l.attrs.typeface : null; };
    if (lat(maj)) theme.fonts.h = lat(maj);
    if (lat(min)) theme.fonts.b = lat(min);
  }
  const masterX = masterPath ? await R.xml(masterPath) : null;
  const clrMap = masterX ? kid(masterX, "p:clrMap") : null;
  const ctx = { theme, clrMap: clrMap ? clrMap.attrs : null };

  const deck = { format: FORMAT, title: env.title || "Imported deck", size, theme, slides: [], created: Date.now() };

  // Sections (PowerPoint 2010+ extension).
  const sectionAt = new Map();
  for (const sec of all(pres, "p14:section")) {
    const first = all(sec, "p14:sldId")[0];
    if (first) sectionAt.set(first.attrs.id, sec.attrs.name || "Section");
  }

  const ids = kidsOf(kid(pres, "p:sldIdLst"), "p:sldId").slice(0, MAX_SLIDES);
  const presRels = await R.rels(presPath);
  let n = 0;
  for (const sid of ids) {
    const rel = presRels.get(sid.attrs["r:id"]);
    if (!rel || !rel.target) continue;
    const slide = await readSlide(R, rel.target, ctx, deck, ours ? theme.id : null);
    if (!slide) continue;
    if (sectionAt.has(sid.attrs.id)) slide.section = sectionAt.get(sid.attrs.id);
    deck.slides.push(slide);
    n++;
    if (env.onProgress) env.onProgress(n / ids.length);
  }
  if (!deck.slides.length) deck.slides.push(newSlideShell("blank"));
  const media = new Map();
  for (const m of R.media.values()) media.set(m.name, { bytes: m.bytes, type: m.type });
  return { deck, media };
}

const TRANSITION_MAP = { fade: "fade", dissolve: "dissolve", push: "push", cover: "move", pull: "move", wipe: "push", zoom: "zoom", split: "fade", cut: "none", random: "fade", morph: "dissolve", vortex: "zoom", ripple: "zoom", reveal: "fade", flash: "fade" };

async function readSlide(R, sPath, ctx0, deck, ourTheme) {
  const sx = await R.xml(sPath);
  if (!sx) return null;
  const layoutPath = await R.relOfType(sPath, "/slideLayout");
  const layoutX = layoutPath ? await R.xml(layoutPath) : null;
  const masterPath = layoutPath ? await R.relOfType(layoutPath, "/slideMaster") : null;
  const masterX = masterPath ? await R.xml(masterPath) : null;
  const ctx = { ...ctx0 };
  const s = newSlideShell("blank");
  const cSld = kid(sx, "p:cSld");
  const nm = cSld && /^uc1:(\w+)$/.exec(cSld.attrs.name || "");
  if (nm) s.layout = nm[1];
  else if (layoutX && LAYOUT_TYPES[layoutX.attrs.type]) s.layout = LAYOUT_TYPES[layoutX.attrs.type];
  if (sx.attrs.show === "0") s.hidden = true;

  // Background: slide, then layout, then master.
  for (const [x, p] of [[sx, sPath], [layoutX, layoutPath], [masterX, masterPath]]) {
    const bg = x && path(x, "p:cSld/p:bg");
    if (!bg) continue;
    const bgPr = kid(bg, "p:bgPr");
    if (bgPr) {
      const blip = path(bgPr, "a:blipFill/a:blip");
      if (blip) {
        const media = await R.mediaFor(p, blip.attrs["r:embed"]);
        if (media) s.bg = { type: "image", media, fit: "cover" };
      } else {
        const f = fillOf(ctx, bgPr);
        if (f && f.type !== "none") s.bg = f;
      }
    } else {
      const ref = kid(bg, "p:bgRef");
      const c = ref && colorOf(ctx, ref);
      if (c) s.bg = { type: "solid", color: c.color };
    }
    break;
  }
  if (s.bg && ourTheme && JSON.stringify(s.bg) === JSON.stringify(deck.theme.bg)) delete s.bg;

  const tree = cSld && kid(cSld, "p:spTree");
  const env = { R, part: sPath, layoutX, masterX, ctx, deck, ourTheme, body: 0 };
  s.objects = tree ? await readTree(env, tree, null) : [];

  // Notes
  const notesPath = await R.relOfType(sPath, "/notesSlide");
  if (notesPath) {
    const nx = await R.xml(notesPath);
    const body = nx && all(nx, "p:sp").find((sp) => { const p = phOf(sp); return p && p.attrs.type === "body"; });
    if (body) s.notes = kidsOf(kid(body, "p:txBody"), "a:p").map((p) => all(p, "a:t").map((t) => t.text).join("")).join("\n").replace(/\r\n?/g, "\n").trim();
  }
  // Transition (often inside mc:AlternateContent).
  const tr = all(sx, "p:transition")[0];
  if (tr) {
    const k = tr.kids.find((e) => TRANSITION_MAP[local(e.name)] !== undefined);
    const type = k ? TRANSITION_MAP[local(k.name)] : "fade";
    const dur = tr.attrs["p14:dur"] ? +tr.attrs["p14:dur"] / 1000 : tr.attrs.spd === "fast" ? 0.3 : tr.attrs.spd === "slow" ? 1.4 : 0.7;
    s.transition = { type, dur };
    if (k && k.attrs.dir) {
      // OOXML names the way the slide moves; we name where it comes from.
      s.transition.dir = { l: "r", r: "l", u: "b", d: "t" }[k.attrs.dir] || "r";
    }
  }
  return s;
}

async function readTree(env, tree, map) {
  const out = [];
  for (let el of tree.kids) {
    if (el.name === "mc:AlternateContent") {
      const fb = kid(el, "mc:Fallback") || kid(el, "mc:Choice");
      el = fb && fb.kids[0];
      if (!el) continue;
    }
    let o = null;
    try {
      switch (el.name) {
        case "p:sp": o = await readShape(env, el, map); break;
        case "p:cxnSp": o = readConnector(env, el, map); break;
        case "p:pic": o = await readPicture(env, el, map); break;
        case "p:graphicFrame": o = await readFrame(env, el, map); break;
        case "p:grpSp": {
          const g = xfrmOf(path(el, "p:grpSpPr/a:xfrm"));
          const inner = g ? groupMap(map ? { ...g, ...map(g) } : g, null) : map;
          const kids = await readTree(env, el, inner);
          if (kids.length) {
            o = { id: newId(), type: "group", children: kids };
            let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
            for (const c of kids) { x1 = Math.min(x1, c.x); y1 = Math.min(y1, c.y); x2 = Math.max(x2, c.x + c.w); y2 = Math.max(y2, c.y + c.h); }
            Object.assign(o, { x: x1, y: y1, w: x2 - x1, h: y2 - y1, rot: 0 });
          }
          break;
        }
      }
    } catch (e) {
      // One broken object must not lose the slide.
      if (typeof console !== "undefined") console.warn("Slides import: skipped an object", e);
    }
    if (o) out.push(o);
  }
  return out;
}

function place(o, xf, map) {
  let b = { x: xf.x, y: xf.y, w: xf.w, h: xf.h };
  if (map) b = map(b);
  Object.assign(o, { x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h), rot: round(xf.rot || 0) });
  if (xf.flipH) o.flipH = true;
  if (xf.flipV) o.flipV = true;
  return o;
}
const round = (n) => Math.round(n * 100) / 100;

function nameOf(el) {
  const nv = el.kids.find((k) => /^p:nv/.test(k.name));
  const c = nv && kid(nv, "p:cNvPr");
  return c ? c.attrs.name || "" : "";
}

function phRole(env, ph, name) {
  const m = /^Placeholder (\w+) /.exec(name);
  if (m) return m[1];
  if (!ph) return null;
  const t = ph.attrs.type || "body";
  if (t === "title" || t === "ctrTitle") return "title";
  if (t === "subTitle") return "subtitle";
  if (t === "pic") return "pic";
  if (t === "body" || t === "obj" || !ph.attrs.type) return env.body++ === 0 ? "body" : "body2";
  return null; // date, footer, slide number
}

async function readShape(env, sp, map) {
  const name = nameOf(sp);
  if (env.ourTheme && name.startsWith("Theme decoration")) return null;
  const ph = phOf(sp);
  if (ph && ["dt", "ftr", "sldNum", "hdr"].includes(ph.attrs.type)) return null;
  const lph = ph ? findPh(env.layoutX && kid(kid(env.layoutX, "p:cSld"), "p:spTree"), ph) : null;
  const mph = ph ? findPh(env.masterX && kid(kid(env.masterX, "p:cSld"), "p:spTree"), ph) : null;
  const spPr = kid(sp, "p:spPr");
  const xf = xfrmOf(kid(spPr, "a:xfrm")) || xfrmOf(lph && path(lph, "p:spPr/a:xfrm")) || xfrmOf(mph && path(mph, "p:spPr/a:xfrm"));
  if (!xf) return null;
  const style = kid(sp, "p:style");
  const ctx = env.ctx;
  const geom = kid(spPr, "a:prstGeom");
  const prst = geom ? geom.attrs.prst : kid(spPr, "a:custGeom") ? "rect" : "rect";
  if (prst === "line" || prst === "straightConnector1") return readConnector(env, sp, map);
  const role = phRole(env, ph, name);
  const fill = fillOf(ctx, spPr, style);
  const line = lineOf(ctx, spPr, style);
  const txBody = kid(sp, "p:txBody");
  // Text style sources, least specific first.
  const type = ph ? ph.attrs.type || "body" : null;
  const txStyles = env.masterX && kid(env.masterX, "p:txStyles");
  const master = !ph ? kid(txStyles, "p:otherStyle") : type === "title" || type === "ctrTitle" ? kid(txStyles, "p:titleStyle") : kid(txStyles, "p:bodyStyle");
  const sources = [master, mph && path(mph, "p:txBody/a:lstStyle"), lph && path(lph, "p:txBody/a:lstStyle")];
  // Text colour from the shape style (e.g. white on filled shapes).
  const fontRef = style && kid(style, "a:fontRef");
  const fontColor = fontRef && colorOf(ctx, fontRef);
  let text = null;
  if (txBody) {
    text = parseTextBody(ctx, txBody, sources, role);
    if (fontColor && !text.paras.some((p) => p.runs.some((r) => r.color)) && text.defaults.color === "tx") text.defaults.color = fontColor.color;
    const inh = bodyProps(lph && path(lph, "p:txBody/a:bodyPr"), bodyProps(mph && path(mph, "p:txBody/a:bodyPr"), {}));
    const bp = bodyProps(kid(txBody, "a:bodyPr"), inh);
    Object.assign(text, bp);
    if (text.scale === undefined) delete text.scale;
  }
  const isText = (!fill || fill.type === "none") && (!line) && prst === "rect";
  if (role === "pic" && (!text || !text.paras.some((p) => p.runs.length))) {
    return place({ id: newId(), type: "image", ph: "pic", media: null }, xf, map);
  }
  const o = { id: newId() };
  if (isText) {
    o.type = "text";
    o.text = text || { paras: [], valign: "t", fit: "none", inset: [14, 10, 14, 10], defaults: { size: 18, font: "+b", color: "tx" } };
  } else {
    o.type = "shape";
    o.shape = SHAPE_NAMES[prst] ? prst : "rect";
    if (!SHAPE_NAMES[prst] && prst !== "rect") o.prst = prst;
    o.fill = fill || { type: "none" };
    o.line = line;
    o.text = text || { paras: [], valign: "m", fit: "none", inset: [14, 10, 14, 10], defaults: { size: 18, font: "+b", color: "tx", align: "c" } };
    const gd = geom && path(geom, "a:avLst/a:gd");
    if (prst === "roundRect") {
      const v = gd ? +(gd.attrs.fmla || "").replace("val ", "") / 100000 : 0.16667;
      o.radius = round(Math.min(xf.w, xf.h) * (isFinite(v) ? v : 0.16667));
    }
  }
  const sh = shadowOf(ctx, spPr);
  if (sh) o.shadow = sh;
  if (fill && fill.type === "solid" && fill.alpha !== undefined && o.type === "text") o.fill = fill;
  if (role) o.ph = role;
  return place(o, xf, map);
}

function readConnector(env, el, map) {
  const spPr = kid(el, "p:spPr");
  const xf = xfrmOf(kid(spPr, "a:xfrm"));
  if (!xf) return null;
  let b = { x: xf.x, y: xf.y, w: xf.w, h: xf.h };
  if (map) b = map(b);
  const x1 = xf.flipH ? b.x + b.w : b.x, x2 = xf.flipH ? b.x : b.x + b.w;
  const y1 = xf.flipV ? b.y + b.h : b.y, y2 = xf.flipV ? b.y : b.y + b.h;
  const line = lineOf(env.ctx, spPr, kid(el, "p:style")) || { color: "tx", w: 1, dash: "solid", head: "none", tail: "none" };
  const geom = kid(spPr, "a:prstGeom");
  const prst = geom ? geom.attrs.prst : "line";
  const o = { id: newId(), type: "line", a: { x: round(x1), y: round(y1) }, b: { x: round(x2), y: round(y2) }, line };
  if (/^bentConnector/.test(prst)) o.curve = "elbow";
  if (/^curvedConnector/.test(prst)) o.curve = "curved";
  return syncLine(o);
}

async function readPicture(env, pic, map) {
  const spPr = kid(pic, "p:spPr");
  const xf = xfrmOf(kid(spPr, "a:xfrm"));
  if (!xf) return null;
  const blipFill = kid(pic, "p:blipFill");
  const blip = blipFill && kid(blipFill, "a:blip");
  const name = nameOf(pic);
  const o = { id: newId() };
  // Video: the picture is its poster frame.
  const nvPr = path(pic, "p:nvPicPr/p:nvPr");
  const vid = nvPr && (all(nvPr, "p14:media")[0] || kid(nvPr, "a:videoFile"));
  if (vid) {
    const rid = vid.attrs["r:embed"] || vid.attrs["r:link"];
    const media = rid ? await env.R.mediaFor(env.part, rid) : null;
    if (media && /\.(mp4|m4v|mov|webm)$/.test(media)) {
      Object.assign(o, { type: "video", media });
      return place(o, xf, map);
    }
  }
  const media = blip ? await env.R.mediaFor(env.part, blip.attrs["r:embed"]) : null;
  if (!media) {
    const m = /^Placeholder (\w+) /.exec(name);
    if (m) return place({ id: newId(), type: "image", ph: m[1], media: null }, xf, map);
    return null;
  }
  o.type = "image";
  o.media = media;
  const src = blipFill && kid(blipFill, "a:srcRect");
  if (src) {
    const c = { l: (+src.attrs.l || 0) / 100000, t: (+src.attrs.t || 0) / 100000, r: (+src.attrs.r || 0) / 100000, b: (+src.attrs.b || 0) / 100000 };
    if (c.l || c.t || c.r || c.b) o.crop = c;
  }
  const geom = kid(spPr, "a:prstGeom");
  if (geom && geom.attrs.prst !== "rect" && SHAPE_NAMES[geom.attrs.prst]) o.mask = geom.attrs.prst;
  const line = lineOf(env.ctx, spPr, kid(pic, "p:style"));
  if (line) o.line = line;
  const sh = shadowOf(env.ctx, spPr);
  if (sh) o.shadow = sh;
  const alpha = blip && kid(blip, "a:alphaModFix");
  if (alpha) o.opacity = +alpha.attrs.amt / 100000;
  const ph = /^Placeholder (\w+) /.exec(name);
  if (ph) o.ph = ph[1];
  else if (phOf(pic) && (phOf(pic).attrs.type === "pic")) o.ph = "pic";
  return place(o, xf, map);
}

async function readFrame(env, gf, map) {
  const xf = xfrmOf(kid(gf, "p:xfrm"));
  if (!xf) return null;
  const gd = path(gf, "a:graphic/a:graphicData");
  if (!gd) return null;
  const uri = gd.attrs.uri || "";
  if (uri.endsWith("/table")) {
    const tbl = kid(gd, "a:tbl");
    if (!tbl) return null;
    const cols = kidsOf(kid(tbl, "a:tblGrid"), "a:gridCol").map((c) => U(c.attrs.w));
    const trs = kidsOf(tbl, "a:tr");
    const rows = trs.map((r) => U(r.attrs.h));
    const tblPr = kid(tbl, "a:tblPr");
    const o = { id: newId(), type: "table", cols, rows, cells: [], style: { header: !!(tblPr && tblPr.attrs.firstRow === "1"), band: !!(tblPr && tblPr.attrs.bandRow === "1"), firstCol: !!(tblPr && tblPr.attrs.firstCol === "1"), accent: "a1", size: 18 } };
    let sizeSet = false;
    trs.forEach((tr, r) => {
      const row = [];
      kidsOf(tr, "a:tc").forEach((tc, c) => {
        const cell = {};
        if (tc.attrs.hMerge === "1" || tc.attrs.vMerge === "1") cell.merged = true;
        const rs = +tc.attrs.rowSpan || 1, cs = +tc.attrs.gridSpan || 1;
        if (rs > 1 || cs > 1) cell.span = [rs, cs];
        const tb = kid(tc, "a:txBody");
        const parsed = tb ? parseTextBody(env.ctx, tb, [], null) : { paras: [], defaults: {} };
        if (!sizeSet && parsed.defaults.size && tb && all(tb, "a:t").some((t) => t.text)) { o.style.size = parsed.defaults.size; sizeSet = true; }
        // Keep explicit run props that differ from the table's size/colour.
        cell.paras = parsed.paras.map((p) => {
          if (parsed.defaults.align && !p.align) p.align = parsed.defaults.align;
          for (const run of p.runs) {
            if (parsed.defaults.b && run.b === undefined && !(o.style.header && r === 0)) run.b = 1;
            if (parsed.defaults.color && parsed.defaults.color !== "tx" && !run.color && !(o.style.header && r === 0)) run.color = parsed.defaults.color;
            if (parsed.defaults.size && parsed.defaults.size !== o.style.size && !run.size) run.size = parsed.defaults.size;
          }
          return p;
        });
        if (cell.paras[0] && cell.paras[0].align) { cell.align = cell.paras[0].align; for (const p of cell.paras) delete p.align; }
        const tcPr = kid(tc, "a:tcPr");
        if (tcPr) {
          const f = fillOf(env.ctx, tcPr);
          if (f && f.type === "solid") cell.fill = f;
          if (tcPr.attrs.anchor) cell.valign = { t: "t", ctr: "m", b: "b" }[tcPr.attrs.anchor] || "m";
        }
        row.push(cell);
      });
      while (row.length < cols.length) row.push({ paras: [], merged: true });
      o.cells.push(row);
    });
    // Header and band fills that match the table style are the style's.
    const st = o.style;
    o.cells.forEach((row, r) => row.forEach((cell) => {
      const f = cell.fill;
      if (!f || f.color !== st.accent) return;
      if ((st.header && r === 0 && f.alpha === undefined) || (st.band && f.alpha !== undefined && Math.abs(f.alpha - 0.12) < 0.02)) delete cell.fill;
    }));
    return place(o, { ...xf, w: cols.reduce((a, b) => a + b, 0) || xf.w, h: rows.reduce((a, b) => a + b, 0) || xf.h }, map);
  }
  if (uri.endsWith("/chart")) {
    const ch = kid(gd, "c:chart");
    const rid = ch && ch.attrs["r:id"];
    const rel = rid && (await env.R.rels(env.part)).get(rid);
    const cx = rel && rel.target ? await env.R.xml(rel.target) : null;
    if (!cx) return null;
    const plot = all(cx, "c:plotArea")[0];
    if (!plot) return null;
    const typeEl = plot.kids.find((k) => /Chart$/.test(k.name) && k.name !== "c:layout");
    if (!typeEl) return null;
    const t = local(typeEl.name);
    let kind = { barChart: "column", bar3DChart: "column", lineChart: "line", line3DChart: "line", areaChart: "area", area3DChart: "area", pieChart: "pie", pie3DChart: "pie", doughnutChart: "donut", scatterChart: "line" }[t] || "column";
    const dir = kid(typeEl, "c:barDir");
    if (dir && dir.attrs.val === "bar") kind = "bar";
    const grouping = kid(typeEl, "c:grouping");
    const stacked = !!grouping && /stacked/i.test(grouping.attrs.val || "");
    const pts = (el) => {
      const out = [];
      for (const p of all(el, "c:pt")) out[+p.attrs.idx] = (kid(p, "c:v") || { text: "" }).text;
      return out;
    };
    let cats = [];
    const series = [];
    const pointColors = [];
    for (const ser of kidsOf(typeEl, "c:ser")) {
      const name = all(kid(ser, "c:tx"), "c:v").map((v) => v.text).join("") || all(kid(ser, "c:tx"), "a:t").map((v) => v.text).join("");
      const cat = kid(ser, "c:cat") || kid(ser, "c:xVal");
      if (cat && !cats.length) cats = pts(cat).map((v) => (v === undefined ? "" : v));
      const vals = pts(kid(ser, "c:val") || kid(ser, "c:yVal")).map((v) => +v || 0);
      const s = { name: name || `Series ${series.length + 1}`, values: vals };
      const f = fillOf(env.ctx, kid(ser, "c:spPr"));
      const dflt = (i) => env.ctx.theme.colors["a" + ((i % 6) + 1)];
      if (f && f.type === "solid" && kind !== "pie" && kind !== "donut" && f.color !== "a" + ((series.length % 6) + 1) && f.color !== dflt(series.length)) s.color = f.color;
      if (kind === "pie" || kind === "donut") for (const dp of kidsOf(ser, "c:dPt")) {
        const idx = +(kid(dp, "c:idx") || { attrs: { val: 0 } }).attrs.val;
        const pf = fillOf(env.ctx, kid(dp, "c:spPr"));
        if (pf && pf.type === "solid" && pf.color !== env.ctx.theme.colors["a" + ((idx % 6) + 1)]) pointColors[idx] = pf.color;
      }
      series.push(s);
    }
    const n = Math.max(cats.length, ...series.map((s) => s.values.length));
    while (cats.length < n) cats.push(String(cats.length + 1));
    const titleEl = all(cx, "c:title")[0];
    const legend = all(cx, "c:legendPos")[0];
    const dl = all(plot, "c:dLbls")[0];
    const showLbl = !!dl && kidsOf(dl, "c:showVal").concat(kidsOf(dl, "c:showPercent")).some((e) => e.attrs.val === "1");
    const o = {
      id: newId(), type: "chart", chart: kind, data: { cats, series }, title: titleEl ? all(titleEl, "a:t").map((x) => x.text).join("") : "",
      legend: all(cx, "c:legend").length ? (legend && legend.attrs.val === "r" ? "r" : "b") : "none", labels: showLbl, grid: all(plot, "c:majorGridlines").length > 0, stacked,
    };
    if (pointColors.some(Boolean)) o.pointColors = pointColors;
    return place(o, xf, map);
  }
  return null;
}
