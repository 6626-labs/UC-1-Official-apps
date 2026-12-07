// .pptx export with PptxGenJS (MIT), then a pass over the generated XML
// with JSZip for what PptxGenJS cannot write: the deck's theme colours,
// gradients, picture crops and masks, transitions, one paragraph
// properties element per paragraph, and layout names. Loaded lazily.
import PptxGenJS from "pptxgenjs";
import JSZip from "jszip";
import { resolveColor, resolveFont, decorations, slideBackground } from "./themes.js";
import { PT, UNITS_PER_INCH, walk } from "./model.js";
import { renderChart } from "./chart.js";
import { SLIDE_ICONS } from "./icons.js";
import { encode } from "./xml.js";

const IN = (u) => u / UNITS_PER_INCH;
const EMU = (u) => Math.round(u * 6350);
const SCHEME = { bg: "bg1", tx: "tx1", bg2: "bg2", tx2: "tx2", a1: "accent1", a2: "accent2", a3: "accent3", a4: "accent4", a5: "accent5", a6: "accent6" };
const hex = (c) => c.replace("#", "").toUpperCase();

// color returns a PptxGenJS colour: a scheme name for theme colours, so
// PowerPoint's theme recolouring works, or hex.
function color(theme, c, fallback = "tx") {
  c = c || fallback;
  if (c[0] === "#") return hex(c);
  return SCHEME[c] || hex(resolveColor(theme, c));
}

const ALIGN = { l: "left", c: "center", r: "right", j: "justify" };
const VALIGN = { t: "top", m: "middle", b: "bottom" };
const DASH = { solid: "solid", dash: "dash", dot: "sysDot", dashDot: "dashDot", longDash: "lgDash" };

function lineOpts(theme, ln) {
  if (!ln || !ln.w) return undefined;
  return { color: color(theme, ln.color), width: ln.w, dashType: DASH[ln.dash] || "solid", transparency: ln.alpha !== undefined ? Math.round((1 - ln.alpha) * 100) : 0 };
}

function fillOpts(theme, fill, opacity = 1) {
  if (!fill || fill.type === "none") return undefined;
  if (fill.type === "solid") return { color: color(theme, fill.color), transparency: Math.round((1 - (fill.alpha === undefined ? 1 : fill.alpha) * opacity) * 100) };
  if (fill.type === "grad") return { color: color(theme, fill.stops[0].color) };
  return undefined;
}

function shadowOpts(theme, sh) {
  if (!sh) return undefined;
  const x = sh.x || 0, y = sh.y === undefined ? 8 : sh.y;
  return {
    type: "outer", blur: (sh.blur === undefined ? 18 : sh.blur) / PT, offset: Math.hypot(x, y) / PT,
    angle: Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360), color: hex(resolveColor(theme, sh.color || "#000000")), opacity: sh.alpha === undefined ? 0.35 : sh.alpha,
  };
}

// textRuns turns paragraphs into PptxGenJS text objects: paragraph
// properties on the first run, a line break after the last.
function textRuns(theme, ps, def, scale = 1) {
  const out = [];
  const list = ps.length ? ps : [{ runs: [] }];
  list.forEach((p, pi) => {
    const runs = (p.runs || []).filter((r) => r.t !== "");
    const pieces = [];
    for (const r of runs) {
      r.t.split("\n").forEach((t, k) => pieces.push({ r, t, soft: k > 0 }));
    }
    if (!pieces.length) pieces.push({ r: {}, t: "" });
    pieces.forEach((pc, k) => {
      const r = pc.r;
      const o = {
        fontFace: resolveFont(theme, r.font || def.font || "+b"),
        fontSize: Math.round((r.size || def.size || 24) * scale * 10) / 10,
        bold: !!(r.b !== undefined ? r.b : def.b),
        italic: !!(r.i !== undefined ? r.i : def.i),
        color: color(theme, r.color || def.color || "tx"),
      };
      if (r.u) o.underline = { style: "sng" };
      if (r.s) o.strike = "sngStrike";
      if (r.hl) o.highlight = hex(resolveColor(theme, r.hl));
      if (r.sup > 0) o.superscript = true;
      if (r.sup < 0) o.subscript = true;
      if (r.link) o.hyperlink = { url: r.link };
      if (pc.soft) o.softBreakBefore = true;
      if (k === 0) {
        o.align = ALIGN[p.align || def.align || "l"];
        if (p.list === "bullet") o.bullet = true;
        else if (p.list === "number") o.bullet = { type: "number" };
        else o.bullet = false;
        if (p.lvl) o.indentLevel = p.lvl;
        o.lineSpacingMultiple = p.lh || def.lh || 1;
        if (p.sb) o.paraSpaceBefore = p.sb;
        if (p.sa) o.paraSpaceAfter = p.sa;
      }
      if (k === pieces.length - 1 && pi < list.length - 1) o.breakLine = true;
      out.push({ text: pc.t, options: o });
    });
  });
  return out;
}

function textBoxOpts(theme, o) {
  const t = o.text;
  const inset = t.inset || [14, 10, 14, 10];
  const opts = {
    valign: VALIGN[t.valign] || "top",
    margin: [inset[0] / PT, inset[2] / PT, inset[3] / PT, inset[1] / PT],
  };
  if (t.fit === "shrink") opts.fit = "shrink";
  else if (t.fit === "grow") opts.fit = "resize";
  return opts;
}

function base(o, label) {
  const b = { x: IN(o.x), y: IN(o.y), w: IN(Math.max(1, o.w)), h: IN(Math.max(1, o.h)), objectName: `${label} ${o.id}` };
  if (o.rot) b.rotate = Math.round(o.rot * 100) / 100;
  if (o.flipH) b.flipH = true;
  if (o.flipV) b.flipV = true;
  return b;
}

function b64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const TRANSITIONS = { fade: "<p:fade/>", dissolve: "<p:dissolve/>", zoom: "<p:zoom/>" };
function transitionXml(tr) {
  if (!tr || !tr.type || tr.type === "none") return "";
  const spd = tr.dur <= 0.4 ? "fast" : tr.dur >= 1.2 ? "slow" : "med";
  const dir = { l: "l", r: "r", t: "u", b: "d" }[tr.dir || "l"] || "l";
  // Ours name the side the new slide comes from; OOXML names the way it moves.
  const opp = { l: "r", r: "l", u: "d", d: "u" }[dir];
  const inner = tr.type === "push" ? `<p:push dir="${opp}"/>` : tr.type === "move" ? `<p:cover dir="${opp}"/>` : TRANSITIONS[tr.type] || "<p:fade/>";
  return `<p:transition spd="${spd}">${inner}</p:transition>`;
}

function gradXml(theme, fill) {
  const stops = (fill.stops || []).map((s) => {
    const c = s.color[0] === "#" ? `<a:srgbClr val="${hex(s.color)}"${s.alpha !== undefined && s.alpha < 1 ? `><a:alpha val="${Math.round(s.alpha * 100000)}"/></a:srgbClr>` : "/>"}` : `<a:schemeClr val="${SCHEME[s.color] || "accent1"}"${s.alpha !== undefined && s.alpha < 1 ? `><a:alpha val="${Math.round(s.alpha * 100000)}"/></a:schemeClr>` : "/>"}`;
    return `<a:gs pos="${Math.round(s.pos * 100000)}">${c}</a:gs>`;
  }).join("");
  if (fill.kind === "radial") return `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst><a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill>`;
  const ang = ((((fill.angle === undefined ? 180 : fill.angle) - 90) % 360) + 360) % 360;
  return `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst><a:lin ang="${Math.round(ang * 60000)}" scaled="0"/></a:gradFill>`;
}

function schemeXml(theme) {
  const c = (k) => `<a:srgbClr val="${hex(resolveColor(theme, k))}"/>`;
  return `<a:clrScheme name="UC-1 ${encode(theme.id || "custom")}"><a:dk1>${c("tx")}</a:dk1><a:lt1>${c("bg")}</a:lt1><a:dk2>${c("tx2")}</a:dk2><a:lt2>${c("bg2")}</a:lt2>` +
    ["a1", "a2", "a3", "a4", "a5", "a6"].map((k, i) => `<a:accent${i + 1}>${c(k)}</a:accent${i + 1}>`).join("") +
    `<a:hlink>${c("a1")}</a:hlink><a:folHlink>${c("a4")}</a:folHlink></a:clrScheme>`;
}

// exportPptx returns the .pptx bytes. env: {getMedia(name) -> {bytes, type}
// (async), rasterize(svgMarkup, w, h) -> "image/png;base64,…" (async,
// browser only), onProgress(fraction)}.
export async function exportPptx(deck, env = {}) {
  const theme = deck.theme;
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "UC1", width: IN(deck.size.w), height: IN(deck.size.h) });
  pptx.layout = "UC1";
  pptx.title = deck.title;
  pptx.author = "UC-1 Slides";
  pptx.theme = { headFontFace: theme.fonts.h, bodyFontFace: theme.fonts.b };
  const post = { tables: new Map(), scales: new Map(), grads: new Map(), crops: new Map(), masks: new Map(), bgGrads: [], transitions: [], layouts: [] };
  const mediaCache = new Map();
  const media = async (name) => {
    if (!mediaCache.has(name)) {
      const m = env.getMedia ? await env.getMedia(name) : null;
      mediaCache.set(name, m ? { data: `${m.type};base64,${b64(m.bytes)}`, type: m.type } : null);
    }
    return mediaCache.get(name);
  };

  let section = null;
  for (let si = 0; si < deck.slides.length; si++) {
    const s = deck.slides[si];
    if (s.section) {
      pptx.addSection({ title: s.section });
      section = s.section;
    }
    const slide = pptx.addSlide(section ? { sectionTitle: section } : undefined);
    if (s.hidden) slide.hidden = true;
    const bg = slideBackground(theme, s);
    if (bg.type === "solid") slide.background = { color: color(theme, bg.color, "bg") };
    else if (bg.type === "grad") {
      slide.background = { color: color(theme, bg.stops[0].color, "bg") };
      post.bgGrads[si] = gradXml(theme, bg);
    } else if (bg.type === "image" && bg.media) {
      const m = await media(bg.media);
      if (m) slide.background = { data: m.data };
    }
    post.transitions[si] = transitionXml(s.transition);
    post.layouts[si] = s.layout || "blank";
    if (s.notes) slide.addNotes(s.notes);

    const objs = [...decorations(theme, s.layout, deck.size).map((d) => ({ ...d, _deco: true })), ...s.objects];
    const flat = [];
    for (const o of objs) {
      if (o.type === "group") walk(o.children, (c) => c.type !== "group" && flat.push(c));
      else flat.push(o);
    }
    for (const o of flat) await addObject(pptx, slide, o, theme, media, env, post);
    if (env.onProgress) env.onProgress((si + 1) / deck.slides.length);
  }

  const raw = await pptx.write({ outputType: "uint8array", compression: true });
  const zip = await JSZip.loadAsync(raw);
  const themeFile = zip.file("ppt/theme/theme1.xml");
  if (themeFile) {
    let x = await themeFile.async("string");
    x = x.replace(/<a:clrScheme[\s\S]*?<\/a:clrScheme>/, schemeXml(theme));
    zip.file("ppt/theme/theme1.xml", x);
  }
  for (let si = 0; si < deck.slides.length; si++) {
    const f = zip.file(`ppt/slides/slide${si + 1}.xml`);
    if (!f) continue;
    let x = await f.async("string");
    x = fixParagraphs(x);
    x = x.replace("<p:cSld", `<p:cSld name="uc1:${post.layouts[si]}"`).replace(/<p:cSld name="uc1:[^"]*"( name="[^"]*")/, '<p:cSld name="uc1:' + post.layouts[si] + '"');
    if (post.bgGrads[si]) x = x.replace(/(<p:bg><p:bgPr>)<a:solidFill>[\s\S]*?<\/a:solidFill>/, `$1${post.bgGrads[si]}`);
    x = x.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (sp) => {
      const id = (sp.match(/<p:cNvPr [^>]*name="[^"]* ([A-Za-z0-9-]+)"/) || [])[1];
      if (id && post.grads.has(id)) sp = sp.replace(/(<p:spPr>[\s\S]*?)<a:solidFill>[\s\S]*?<\/a:solidFill>/, `$1${post.grads.get(id)}`);
      if (id && post.scales.has(id)) sp = sp.replace("<a:normAutofit/>", `<a:normAutofit fontScale="${Math.round(post.scales.get(id) * 100000)}"/>`);
      return sp;
    });
    x = x.replace(/<p:pic>[\s\S]*?<\/p:pic>/g, (pic) => {
      const id = (pic.match(/<p:cNvPr [^>]*name="[^"]* ([A-Za-z0-9-]+)"/) || [])[1];
      if (!id) return pic;
      if (post.crops.has(id)) {
        const c = post.crops.get(id);
        pic = pic.replace(/<a:srcRect[^>]*\/>/, "").replace(/<a:stretch>/, `<a:srcRect l="${Math.round(c.l * 100000)}" t="${Math.round(c.t * 100000)}" r="${Math.round(c.r * 100000)}" b="${Math.round(c.b * 100000)}"/><a:stretch>`);
      }
      if (post.masks.has(id)) pic = pic.replace(/<a:prstGeom prst="[^"]*">/, `<a:prstGeom prst="${post.masks.get(id)}">`);
      return pic;
    });
    x = x.replace(/<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g, (gf) => {
      const id = (gf.match(/<p:cNvPr [^>]*name="[^"]* ([A-Za-z0-9-]+)"/) || [])[1];
      const st = id && post.tables.get(id);
      if (!st) return gf;
      return gf.replace("<a:tblPr/>", `<a:tblPr firstRow="${st.header ? 1 : 0}" bandRow="${st.band ? 1 : 0}" firstCol="${st.firstCol ? 1 : 0}"/>`);
    });
    if (post.transitions[si]) x = x.replace("</p:sld>", post.transitions[si] + "</p:sld>");
    zip.file(`ppt/slides/slide${si + 1}.xml`, x);
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

// fixParagraphs keeps only the first a:pPr of each paragraph (PptxGenJS
// writes one per run, which PowerPoint calls a broken file).
export function fixParagraphs(xml) {
  return xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (m, inner) => {
    let seen = false;
    const out = inner.replace(/<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/g, (pp, off) => {
      if (!seen && off === 0) { seen = true; return pp; }
      return "";
    });
    return "<a:p>" + out + "</a:p>";
  });
}

async function addObject(pptx, slide, o, theme, media, env, post) {
  const op = o.opacity === undefined ? 1 : o.opacity;
  switch (o.type) {
    case "text":
    case "shape": {
      const label = o._deco ? "Theme decoration" : o.ph ? `Placeholder ${o.ph}` : o.type === "text" ? "Text" : "Shape";
      const opts = { ...base(o, label), shape: o.type === "shape" ? o.prst || o.shape : "rect" };
      const fill = fillOpts(theme, o.fill, op);
      if (fill) opts.fill = fill;
      const line = lineOpts(theme, o.line);
      if (line) opts.line = line;
      const sh = shadowOpts(theme, o.shadow);
      if (sh) opts.shadow = sh;
      if (o.shape === "roundRect") opts.rectRadius = IN(o.radius !== undefined ? o.radius : Math.min(o.w, o.h) * 0.16);
      if (o.fill && o.fill.type === "grad") post.grads.set(o.id, gradXml(theme, o.fill));
      if (o.text && o.text.paras.some((p) => (p.runs || []).some((r) => r.t))) {
        Object.assign(opts, textBoxOpts(theme, o));
        if (o.text.fit === "shrink" && o.text.scale && o.text.scale < 1) post.scales.set(o.id, o.text.scale);
        slide.addText(textRuns(theme, o.text.paras, o.text.defaults || {}), opts);
      } else if (o.type === "shape" || fill || line) {
        slide.addShape(opts.shape, opts);
      } else if (o.ph) {
        // Keep empty placeholders, so the layout survives the round trip.
        Object.assign(opts, textBoxOpts(theme, o));
        slide.addText([{ text: "", options: { fontSize: (o.text.defaults || {}).size || 24, fontFace: resolveFont(theme, (o.text.defaults || {}).font) } }], opts);
      }
      break;
    }
    case "line": {
      const ln = lineOpts(theme, o.line) || { color: color(theme, "tx"), width: 2 };
      const head = { none: undefined, arrow: "arrow", triangle: "triangle", oval: "oval", diamond: "diamond", stealth: "stealth" };
      if (o.line && head[o.line.head]) ln.beginArrowType = head[o.line.head];
      if (o.line && head[o.line.tail]) ln.endArrowType = head[o.line.tail];
      const opts = { ...base(o, o._deco ? "Theme decoration" : "Line"), line: ln };
      opts.rotate = undefined;
      if (o.a.x > o.b.x) opts.flipH = true;
      if (o.a.y > o.b.y) opts.flipV = true;
      slide.addShape("line", opts);
      break;
    }
    case "image": {
      if (!o.media) {
        if (o.ph) slide.addShape("rect", { ...base(o, `Placeholder ${o.ph}`), line: { color: "A0A0A0", width: 1, dashType: "dash" } });
        break;
      }
      let m = await media(o.media);
      if (!m) break;
      if (m.type === "image/svg+xml" && env.rasterize) {
        m = { data: await env.rasterizeImage(o.media, o.w, o.h), type: "image/png" };
      }
      const opts = { ...base(o, o.ph ? `Placeholder ${o.ph}` : "Picture"), data: m.data };
      if (op < 1) opts.transparency = Math.round((1 - op) * 100);
      if (o.line && o.line.w) opts.line = lineOpts(theme, o.line);
      if (o.shadow) opts.shadow = shadowOpts(theme, o.shadow);
      const c = o.crop;
      if (c && (c.l || c.t || c.r || c.b)) post.crops.set(o.id, c);
      if (o.mask && o.mask !== "rect") post.masks.set(o.id, o.mask);
      else if (o.radius) post.masks.set(o.id, "roundRect");
      slide.addImage(opts);
      break;
    }
    case "video": {
      const m = o.media ? await media(o.media) : null;
      if (!m) break;
      slide.addMedia({ ...base(o, "Video"), type: "video", data: m.data });
      break;
    }
    case "table": {
      const st = o.style || {};
      const accent = color(theme, st.accent || "a1");
      const rows = o.cells.map((row, r) =>
        row.map((cell, c) => {
          if (cell.merged) return null;
          const head = st.header && r === 0, first = st.firstCol && c === 0;
          const def = { size: st.size || 18, font: "+b", color: head ? "#FFFFFF" : "tx", b: head || first ? 1 : 0, align: cell.align || "l" };
          const opts = { valign: VALIGN[cell.valign || "m"], margin: [7, 5, 7, 5] };
          if (cell.fill && cell.fill.type === "solid") opts.fill = { color: color(theme, cell.fill.color) };
          else if (head) opts.fill = { color: accent };
          else if (st.band && r % 2 === (st.header ? 0 : 1)) opts.fill = { color: accent, transparency: 88 };
          if (cell.span) { opts.rowspan = cell.span[0]; opts.colspan = cell.span[1]; }
          const bw = st.borderW === undefined ? 1 : st.borderW;
          opts.border = bw ? { type: "solid", pt: bw, color: st.border ? color(theme, st.border) : "BFBFBF" } : { type: "none" };
          return { text: textRuns(theme, cell.paras || [], def, 1), options: opts };
        }).filter(Boolean),
      );
      post.tables.set(o.id, st);
      slide.addTable(rows, { ...base(o, "Table"), colW: o.cols.map(IN), rowH: o.rows.map(IN) });
      break;
    }
    case "chart": {
      const kind = { column: "bar", bar: "bar", line: "line", area: "area", pie: "pie", donut: "doughnut" }[o.chart] || "bar";
      const data = (o.data.series || []).map((s) => ({ name: s.name || "", labels: o.data.cats.map(String), values: s.values.map((v) => +v || 0) }));
      const pie = kind === "pie" || kind === "doughnut";
      const colors = pie ? o.data.cats.map((_, i) => hex(resolveColor(theme, (o.pointColors && o.pointColors[i]) || "a" + ((i % 6) + 1)))) : o.data.series.map((s, i) => hex(resolveColor(theme, s.color || "a" + ((i % 6) + 1))));
      const tx = hex(resolveColor(theme, "tx2"));
      const opts = {
        ...base(o, "Chart"), chartColors: colors, showLegend: !!o.legend && o.legend !== "none", legendPos: o.legend === "r" ? "r" : "b",
        showTitle: !!o.title, title: o.title || undefined, showValue: !!o.labels && !pie, showPercent: !!o.labels && pie,
        catAxisLabelColor: tx, valAxisLabelColor: tx, legendColor: tx, titleColor: hex(resolveColor(theme, "tx")),
        legendFontFace: theme.fonts.b, catAxisLabelFontFace: theme.fonts.b, valAxisLabelFontFace: theme.fonts.b,
        valGridLine: o.grid === false ? { style: "none" } : { color: "D9D9D9", size: 0.5 }, catGridLine: { style: "none" },
      };
      if (kind === "bar") { opts.barDir = o.chart === "bar" ? "bar" : "col"; opts.barGrouping = o.stacked ? "stacked" : "clustered"; }
      if (kind === "area" && o.stacked) opts.barGrouping = "stacked";
      if (kind === "doughnut") opts.holeSize = 56;
      slide.addChart(kind, data, opts);
      void renderChart;
      break;
    }
    case "icon": {
      if (!env.rasterize) break;
      const c = resolveColor(theme, o.color || "a1");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${o.w}" height="${o.h}" fill="${o.filled ? c : "none"}" stroke="${c}" stroke-width="${o.strokeW || 1.7}" stroke-linecap="round" stroke-linejoin="round">${SLIDE_ICONS[o.icon] || ""}</svg>`;
      slide.addImage({ ...base(o, "Icon"), data: await env.rasterize(svg, o.w, o.h) });
      break;
    }
  }
}

export const _test = { textRuns, transitionXml, EMU };
