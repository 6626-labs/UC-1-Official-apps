// Renders slides to DOM: absolutely positioned elements on a stage of
// deck.size units (1 unit = 1 CSS px before scaling). The same renderer
// draws the editor canvas, thumbnails, the slideshow, print pages and PNGs.
import { resolveColor, resolveFont, fontCss, decorations, slideBackground, PROMPTS } from "./themes.js";
import { shapePath, clipPath, textArea } from "./shapes.js";
import { renderChart } from "./chart.js";
import { SLIDE_ICONS } from "./icons.js";
import { rgba, mix } from "./color.js";
import { PT, initiallyHidden } from "./model.js";

// Slide CSS: also embedded in rasterised SVGs, so it must be complete.
export const SLIDE_CSS = `
.sl{position:relative;overflow:hidden;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;color:#000;line-height:1.2;letter-spacing:0;font-kerning:normal}
.sl *{box-sizing:border-box}
.sl .o{position:absolute;transform-origin:50% 50%}
.sl .bgl{position:absolute;inset:0}
.sl svg{position:absolute;left:0;top:0;overflow:visible}
.sl .tx{position:absolute;inset:0;display:flex;flex-direction:column;overflow:visible}
.sl .tb{outline:none;overflow-wrap:break-word;word-break:normal;white-space:pre-wrap;counter-reset:n0 n1 n2 n3 n4}
.sl .tb p{margin:0;position:relative;min-height:1em}
.sl .tb p[data-list]::before{display:inline-block;width:1.15em;margin-left:-1.15em;text-align:left;white-space:nowrap;color:var(--bc,inherit);font-size:var(--bs,inherit)}
.sl .tb p[data-list=bullet]::before{content:"\\2022"}
.sl .tb p[data-list=bullet][data-lvl="1"]::before{content:"\\2013"}
.sl .tb p[data-list=bullet][data-lvl="2"]::before{content:"\\25E6"}
.sl .tb p[data-list=bullet][data-lvl="3"]::before,.sl .tb p[data-list=bullet][data-lvl="4"]::before{content:"\\25AA"}
.sl .tb p[data-list=number]::before{width:1.6em;margin-left:-1.6em}
.sl .tb p[data-list=number][data-lvl="0"]{counter-increment:n0;counter-reset:n1 n2}
.sl .tb p[data-list=number][data-lvl="0"]::before{content:counter(n0) "."}
.sl .tb p[data-list=number][data-lvl="1"]{counter-increment:n1;counter-reset:n2}
.sl .tb p[data-list=number][data-lvl="1"]::before{content:counter(n1,lower-alpha) "."}
.sl .tb p[data-list=number][data-lvl="2"]{counter-increment:n2}
.sl .tb p[data-list=number][data-lvl="2"]::before{content:counter(n2,lower-roman) "."}
.sl .tb p[data-list=number][data-lvl="3"]::before,.sl .tb p[data-list=number][data-lvl="4"]::before{content:"\\2022"}
.sl .tb .prompt{opacity:.45}
.sl table{position:absolute;inset:0;width:100%;height:100%;border-collapse:collapse;table-layout:fixed}
.sl td{vertical-align:middle;overflow:hidden}
.sl td .tb{width:100%}
.sl img{position:absolute;display:block;max-width:none;user-select:none;-webkit-user-drag:none}
.sl video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
.sl .phpic{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:.4em;border:3px dashed rgba(128,128,128,.55);background:rgba(128,128,128,.12);color:rgba(128,128,128,.9);font:600 30px -apple-system,"Segoe UI",sans-serif;border-radius:10px}
.sl .vbadge{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#111;color:#fff}
`;

export function fillCss(fill, theme, media) {
  if (!fill || fill.type === "none") return "transparent";
  if (fill.type === "solid") return rgba(resolveColor(theme, fill.color), fill.alpha === undefined ? 1 : fill.alpha);
  if (fill.type === "grad") {
    const stops = (fill.stops || []).map((s) => `${rgba(resolveColor(theme, s.color), s.alpha === undefined ? 1 : s.alpha)} ${Math.round(s.pos * 100)}%`).join(",");
    return fill.kind === "radial" ? `radial-gradient(circle at 50% 50%,${stops})` : `linear-gradient(${fill.angle === undefined ? 180 : fill.angle}deg,${stops})`;
  }
  if (fill.type === "image") {
    const url = media && fill.media ? media(fill.media) : null;
    return url ? `center/${fill.fit === "contain" ? "contain" : fill.fit === "stretch" ? "100% 100%" : "cover"} no-repeat url("${url}")` : "transparent";
  }
  return "transparent";
}

let gradSeq = 0;
// svgFill returns [fillAttr, defsMarkup].
function svgFill(fill, theme, w, h) {
  if (!fill || fill.type === "none") return ['fill="none"', ""];
  if (fill.type === "solid") {
    const a = fill.alpha === undefined ? 1 : fill.alpha;
    return [`fill="${resolveColor(theme, fill.color)}"${a < 1 ? ` fill-opacity="${a}"` : ""}`, ""];
  }
  if (fill.type === "grad") {
    const id = "g" + ++gradSeq;
    const stops = (fill.stops || []).map((s) => `<stop offset="${s.pos}" stop-color="${resolveColor(theme, s.color)}"${s.alpha !== undefined && s.alpha < 1 ? ` stop-opacity="${s.alpha}"` : ""}/>`).join("");
    if (fill.kind === "radial") return [`fill="url(#${id})"`, `<radialGradient id="${id}" cx="50%" cy="50%" r="70%">${stops}</radialGradient>`];
    // CSS angle: 0 = to top, 90 = to right. Map to the box like CSS does.
    const a = (((fill.angle === undefined ? 180 : fill.angle) - 90) * Math.PI) / 180;
    const len = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
    const cx = w / 2, cy = h / 2, dx = (Math.cos(a) * len) / 2, dy = (Math.sin(a) * len) / 2;
    return [`fill="url(#${id})"`, `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${cx - dx}" y1="${cy - dy}" x2="${cx + dx}" y2="${cy + dy}">${stops}</linearGradient>`];
  }
  return ['fill="none"', ""];
}

const DASH = { solid: "", dash: "4 3", dot: "1 2", dashDot: "4 2 1 2", longDash: "8 3" };
function svgStroke(line, theme) {
  if (!line || !line.w) return 'stroke="none"';
  const w = line.w * PT;
  const d = DASH[line.dash] ? DASH[line.dash].split(" ").map((x) => x * w).join(" ") : "";
  return `stroke="${resolveColor(theme, line.color || "tx")}" stroke-width="${w}"${d ? ` stroke-dasharray="${d}"` : ""}${line.alpha !== undefined && line.alpha < 1 ? ` stroke-opacity="${line.alpha}"` : ""} stroke-linejoin="round"`;
}

function shadowCss(sh, theme) {
  if (!sh) return "";
  return `drop-shadow(${sh.x || 0}px ${sh.y === undefined ? 8 : sh.y}px ${sh.blur === undefined ? 18 : sh.blur}px ${rgba(resolveColor(theme, sh.color || "#000000"), sh.alpha === undefined ? 0.35 : sh.alpha)})`;
}

// ---- text ------------------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function runStyle(r, theme, scale, def) {
  let s = "";
  if (r.font) s += `font-family:${fontCss(resolveFont(theme, r.font)).replace(/"/g, "'")};`;
  if (r.size) s += `font-size:${round(r.size * PT * scale)}px;`;
  if (r.b !== undefined && !!r.b !== !!def.b) s += `font-weight:${r.b ? 700 : 400};`;
  if (r.i !== undefined && !!r.i !== !!def.i) s += `font-style:${r.i ? "italic" : "normal"};`;
  const deco = [r.u && "underline", r.s && "line-through"].filter(Boolean).join(" ");
  if (deco) s += `text-decoration:${deco};`;
  if (r.color) s += `color:${resolveColor(theme, r.color)};`;
  if (r.hl) s += `background-color:${resolveColor(theme, r.hl)};`;
  if (r.sup) s += `vertical-align:${r.sup > 0 ? "super" : "sub"};font-size:${round((r.size || def.size || 24) * PT * scale * 0.65)}px;`;
  return s;
}

const round = (n) => Math.round(n * 100) / 100;

export function parasHtml(ps, theme, def, scale = 1, prompt = "") {
  let html = "";
  (ps.length ? ps : [{ runs: [] }]).forEach((p) => {
    const lvl = p.lvl || 0;
    const list = p.list && p.list !== "none" ? p.list : "";
    const ind = (list ? 1.15 : 0) + lvl * 1.2 + (list === "number" ? 0.45 : 0);
    let st = "";
    const align = p.align || def.align;
    if (align) st += `text-align:${{ l: "left", c: "center", r: "right", j: "justify" }[align] || "left"};`;
    if (ind) st += `padding-left:${ind}em;`;
    st += `line-height:${round(1.2 * (p.lh || def.lh || 1))};`;
    if (p.sb) st += `margin-top:${round(p.sb * PT * scale)}px;`;
    if (p.sa) st += `margin-bottom:${round(p.sa * PT * scale)}px;`;
    const runs = (p.runs || []).filter((r) => r.t !== "");
    // A paragraph's bullet takes the size and colour of its first run.
    if (runs[0] && (runs[0].size || runs[0].color)) {
      if (runs[0].size) st += `--bs:${round(runs[0].size * PT * scale)}px;`;
      if (runs[0].color) st += `--bc:${resolveColor(theme, runs[0].color)};`;
    }
    let inner = "";
    for (const r of runs) {
      const parts = r.t.split("\n").map(esc).join("<br>");
      const s = runStyle(r, theme, scale, def);
      const refs = (r.font && r.font[0] === "+" ? ` data-f="${r.font}"` : "") + (r.color && r.color[0] !== "#" ? ` data-c="${r.color}"` : "");
      inner += s ? `<span style="${s}"${refs}>${parts}</span>` : `<span>${parts}</span>`;
    }
    if (!inner) inner = "<br>";
    html += `<p style="${st}"${list ? ` data-list="${list}"` : ""} data-lvl="${lvl}">${inner}</p>`;
  });
  if (prompt) html = `<p class="prompt" style="text-align:${{ l: "left", c: "center", r: "right", j: "justify" }[def.align] || "left"}">${esc(prompt)}</p>`;
  return html;
}

export function textBlockStyle(def, theme, scale) {
  let s = `font-family:${fontCss(resolveFont(theme, def.font || "+b")).replace(/"/g, "'")};font-size:${round((def.size || 24) * PT * scale)}px;color:${resolveColor(theme, def.color || "tx")};`;
  if (def.b) s += "font-weight:700;";
  if (def.i) s += "font-style:italic;";
  if (def.upper) s += "text-transform:uppercase;";
  return s;
}

function textEl(o, theme, opts, area) {
  const t = o.text;
  const def = t.defaults || {};
  const scale = t.scale || 1;
  const inset = t.inset || [14, 10, 14, 10];
  const tx = document.createElement("div");
  tx.className = "tx";
  const [al, at, ar, ab] = area || [0, 0, 0, 0];
  tx.style.cssText = `inset:${o.h * at}px ${o.w * ar}px ${o.h * ab}px ${o.w * al}px;padding:${inset[1]}px ${inset[2]}px ${inset[3]}px ${inset[0]}px;justify-content:${{ t: "flex-start", m: "center", b: "flex-end" }[t.valign] || "flex-start"}`;
  const tb = document.createElement("div");
  tb.className = "tb";
  tb.style.cssText = textBlockStyle(def, theme, scale);
  const empty = !t.paras.length || t.paras.every((p) => !(p.runs || []).some((r) => r.t));
  const prompt = opts.mode === "edit" && empty && o.ph ? PROMPTS[o.ph] || "" : "";
  tb.innerHTML = parasHtml(t.paras, theme, def, scale, prompt);
  tx.append(tb);
  return tx;
}

// ---- objects -------------------------------------------------------------------

function svgEl(markup, w, h, extraStyle = "") {
  const d = document.createElement("div");
  d.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(1, w)}" height="${Math.max(1, h)}" viewBox="0 0 ${Math.max(1, w)} ${Math.max(1, h)}" style="${extraStyle}">${markup}</svg>`;
  return d.firstChild;
}

function flipCss(o) {
  if (!o.flipH && !o.flipV) return "";
  return `transform:scale(${o.flipH ? -1 : 1},${o.flipV ? -1 : 1});transform-origin:50% 50%;`;
}

function arrowHead(kind, tip, from, w) {
  if (!kind || kind === "none") return "";
  const ang = Math.atan2(tip.y - from.y, tip.x - from.x);
  const L = Math.max(10, w * 3.2), Wd = Math.max(7, w * 2.2);
  const bx = tip.x - Math.cos(ang) * L, by = tip.y - Math.sin(ang) * L;
  const px = -Math.sin(ang) * Wd, py = Math.cos(ang) * Wd;
  if (kind === "oval") return `<circle cx="${tip.x}" cy="${tip.y}" r="${Wd * 0.8}"/>`;
  if (kind === "diamond") {
    const mx = tip.x - Math.cos(ang) * L * 0.5, my = tip.y - Math.sin(ang) * L * 0.5;
    return `<path d="M${tip.x},${tip.y}L${mx + px * 0.8},${my + py * 0.8}L${bx},${by}L${mx - px * 0.8},${my - py * 0.8}Z"/>`;
  }
  if (kind === "arrow") return `<path d="M${bx + px},${by + py}L${tip.x},${tip.y}L${bx - px},${by - py}" fill="none" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<path d="M${tip.x},${tip.y}L${bx + px},${by + py}L${bx - px},${by - py}Z"/>`;
}

// Lines shorten their ends under a solid arrowhead so the tip is sharp.
export function lineMarkup(o, theme, ox, oy, hit = false) {
  const ln = o.line || { color: "tx", w: 2 };
  const w = (ln.w || 2) * PT;
  const a = { x: o.a.x - ox, y: o.a.y - oy }, b = { x: o.b.x - ox, y: o.b.y - oy };
  const color = resolveColor(theme, ln.color || "tx");
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const cut = (k) => (k === "triangle" || k === "stealth" ? Math.max(10, w * 3.2) * 0.8 : 0);
  const a2 = { x: a.x + ux * cut(ln.head), y: a.y + uy * cut(ln.head) };
  const b2 = { x: b.x - ux * cut(ln.tail), y: b.y - uy * cut(ln.tail) };
  let d;
  if (o.curve === "elbow") {
    const mx = (a2.x + b2.x) / 2;
    d = `M${a2.x},${a2.y}H${mx}V${b2.y}H${b2.x}`;
  } else if (o.curve === "curved") {
    const mx = (a2.x + b2.x) / 2;
    d = `M${a2.x},${a2.y}C${mx},${a2.y} ${mx},${b2.y} ${b2.x},${b2.y}`;
  } else d = `M${a2.x},${a2.y}L${b2.x},${b2.y}`;
  const stroke = svgStroke({ ...ln, w: ln.w || 2 }, theme);
  let m = hit ? `<path d="${d}" fill="none" stroke="transparent" stroke-width="${Math.max(24, w + 16)}" pointer-events="stroke" class="hit"/>` : "";
  m += `<path d="${d}" fill="none" ${stroke} stroke-linecap="round"/>`;
  const fromHead = o.curve === "elbow" ? { x: (a.x + b.x) / 2, y: a.y } : a;
  const fromTail = o.curve === "elbow" ? { x: (a.x + b.x) / 2, y: b.y } : b;
  m += `<g fill="${color}" stroke="${color}">${arrowHead(ln.head, a, o.curve ? fromHead : b, w)}${arrowHead(ln.tail, b, o.curve ? fromTail : a, w)}</g>`;
  return m;
}

function tableEl(o, theme, opts) {
  const st = o.style || {};
  const accent = resolveColor(theme, st.accent || "a1");
  const bg = resolveColor(theme, "bg"), tx = resolveColor(theme, "tx");
  const border = st.border ? resolveColor(theme, st.border) : mix(tx, bg, 0.78);
  const tbl = document.createElement("table");
  let html = "<colgroup>" + o.cols.map((c) => `<col style="width:${c}px">`).join("") + "</colgroup>";
  o.rows.forEach((rh, r) => {
    html += `<tr style="height:${rh}px">`;
    o.cols.forEach((cw, c) => {
      const cell = (o.cells[r] && o.cells[r][c]) || { paras: [] };
      if (cell.merged) return;
      const head = st.header && r === 0, first = st.firstCol && c === 0;
      let fill = cell.fill ? fillCss(cell.fill, theme) : head ? accent : first ? mix(accent, bg, 0.75) : st.band && r % 2 === (st.header ? 0 : 1) ? mix(accent, bg, 0.9) : "transparent";
      const def = { size: st.size || 24, font: "+b", color: head ? "#FFFFFF" : "tx", b: head || first ? 1 : 0, align: cell.align || "l" };
      const span = cell.span ? ` rowspan="${cell.span[0]}" colspan="${cell.span[1]}"` : "";
      const bw = st.borderW === undefined ? 1 : st.borderW;
      const bstyle = bw ? `border:${bw * PT}px solid ${border};` : "";
      html += `<td${span} data-r="${r}" data-c="${c}" style="background:${fill};${bstyle}padding:8px 14px;vertical-align:${{ t: "top", m: "middle", b: "bottom" }[cell.valign || "m"]}"><div class="tb" style="${textBlockStyle(def, theme, 1)}">${parasHtml(cell.paras || [], theme, def, 1)}</div></td>`;
    });
    html += "</tr>";
  });
  tbl.innerHTML = html;
  return tbl;
}

function imageEl(o, theme, opts, el) {
  if (!o.media) {
    if (opts.mode === "edit") {
      const ph = document.createElement("div");
      ph.className = "phpic";
      ph.innerHTML = `<svg viewBox="0 0 24 24" width="64" height="64" style="position:static" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="4.5" width="18" height="15" rx="2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M3.5 17l5-5 4 4 2.5-2.5 5.5 5"/></svg><span>Add picture</span>`;
      el.append(ph);
    }
    return;
  }
  const url = opts.media ? opts.media(o.media) : "";
  const crop = o.crop || { l: 0, t: 0, r: 0, b: 0 };
  const box = document.createElement("div");
  box.style.cssText = `position:absolute;inset:0;overflow:hidden;${o.mask && o.mask !== "rect" ? `clip-path:${clipPath(o.mask, o.w, o.h, { radius: o.radius })};` : o.radius ? `border-radius:${o.radius}px;` : ""}${flipCss(o)}`;
  const img = document.createElement("img");
  img.alt = o.alt || "";
  img.draggable = false;
  if (url) img.src = url;
  const fw = o.w / Math.max(0.01, 1 - crop.l - crop.r), fh = o.h / Math.max(0.01, 1 - crop.t - crop.b);
  img.style.cssText = `left:${-crop.l * fw}px;top:${-crop.t * fh}px;width:${fw}px;height:${fh}px;${o.fit === "contain" ? "object-fit:contain;" : ""}`;
  box.append(img);
  el.append(box);
  if (o.line && o.line.w) {
    el.append(svgEl(`<path d="${shapePath(o.mask || (o.radius ? "roundRect" : "rect"), o.w, o.h, { radius: o.radius })}" fill="none" ${svgStroke(o.line, theme)}/>`, o.w, o.h));
  }
}

function videoEl(o, theme, opts, el) {
  const url = o.media && opts.media ? opts.media(o.media, true) : "";
  if (opts.mode === "show" && url) {
    const v = document.createElement("video");
    v.src = url;
    v.preload = "auto";
    v.playsInline = true;
    if (o.loop) v.loop = true;
    if (o.muted) v.muted = true;
    v.dataset.autoplay = o.autoplay ? "1" : "";
    v.style.objectFit = o.fit === "cover" ? "cover" : "contain";
    el.append(v);
    return;
  }
  if (opts.mode === "edit" && url) {
    const v = document.createElement("video");
    v.src = url + "#t=0.1";
    v.preload = "metadata";
    v.muted = true;
    el.append(v);
  } else {
    const d = document.createElement("div");
    d.className = "vbadge";
    el.append(d);
  }
  const play = document.createElement("div");
  play.style.cssText = "position:absolute;left:50%;top:50%;width:96px;height:96px;margin:-48px 0 0 -48px;border-radius:50%;background:rgba(0,0,0,.55);";
  play.innerHTML = `<svg viewBox="0 0 24 24" width="96" height="96"><path d="M9.5 7.5v9l7-4.5z" fill="#fff"/></svg>`;
  el.append(play);
}

export function objectEl(o, theme, opts) {
  const el = document.createElement("div");
  el.className = "o";
  el.dataset.id = o.id;
  let style = `left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;`;
  if (o.rot) style += `transform:rotate(${o.rot}deg);`;
  if (o.opacity !== undefined && o.opacity < 1) style += `opacity:${o.opacity};`;
  if (opts.hidden && opts.hidden.has(o.id)) style += "visibility:hidden;";
  switch (o.type) {
    case "text":
    case "shape": {
      const kind = o.type === "shape" ? o.shape : "rect";
      const hasFill = o.fill && o.fill.type !== "none";
      const hasLine = o.line && o.line.w;
      if (o.type === "shape" || hasFill || hasLine) {
        const [fa, defs] = svgFill(o.fill, theme, o.w, o.h);
        const filt = shadowCss(o.shadow, theme);
        el.append(svgEl(`<defs>${defs}</defs><path d="${shapePath(kind, o.w, o.h, { radius: o.radius, adj: o.adj })}" ${fa} ${svgStroke(o.line, theme)}/>`, o.w, o.h, (filt ? `filter:${filt};` : "") + flipCss(o)));
      }
      if (o.text) el.append(textEl(o, theme, opts, o.type === "shape" ? textArea(kind) : null));
      break;
    }
    case "line": {
      const pad = Math.max(20, ((o.line && o.line.w) || 2) * PT * 4);
      style = `left:${o.x - pad}px;top:${o.y - pad}px;width:${o.w + 2 * pad}px;height:${o.h + 2 * pad}px;`;
      if (o.opacity !== undefined && o.opacity < 1) style += `opacity:${o.opacity};`;
      if (opts.hidden && opts.hidden.has(o.id)) style += "visibility:hidden;";
      const filt = shadowCss(o.shadow, theme);
      el.append(svgEl(lineMarkup(o, theme, o.x - pad, o.y - pad, opts.mode === "edit"), o.w + 2 * pad, o.h + 2 * pad, filt ? `filter:${filt}` : ""));
      el.style.pointerEvents = "none";
      break;
    }
    case "image":
      imageEl(o, theme, opts, el);
      if (o.shadow) el.style.filter = shadowCss(o.shadow, theme);
      break;
    case "video":
      videoEl(o, theme, opts, el);
      break;
    case "table":
      el.append(tableEl(o, theme, opts));
      break;
    case "chart": {
      const d = document.createElement("div");
      d.style.cssText = "position:absolute;inset:0";
      d.innerHTML = renderChart(o, theme);
      el.append(d);
      break;
    }
    case "icon": {
      const color = resolveColor(theme, o.color || "a1");
      const sw = o.strokeW || 1.7;
      el.append(svgEl(`<svg viewBox="0 0 24 24" width="${o.w}" height="${o.h}" preserveAspectRatio="xMidYMid meet" fill="${o.filled ? color : "none"}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${SLIDE_ICONS[o.icon] || SLIDE_ICONS.star}</svg>`, o.w, o.h, flipCss(o)));
      break;
    }
    case "group":
      for (const c of o.children) {
        const ce = objectEl({ ...c, x: c.x - o.x, y: c.y - o.y, ...(c.type === "line" ? { a: { x: c.a.x - o.x, y: c.a.y - o.y }, b: { x: c.b.x - o.x, y: c.b.y - o.y } } : {}) }, theme, { ...opts, hidden: null });
        ce.dataset.child = "1";
        el.append(ce);
      }
      break;
  }
  el.style.cssText = style + el.style.cssText;
  return el;
}

// renderSlide draws one slide. opts: {mode: edit|show|thumb|print, media:
// (name, isVideo) => url, hidden: Set of object ids to start hidden}.
export function renderSlide(deck, slide, opts = {}) {
  const theme = deck.theme;
  const { w, h } = deck.size;
  const root = document.createElement("div");
  root.className = "sl";
  root.dataset.slide = slide.id;
  root.style.cssText = `width:${w}px;height:${h}px;font-family:${fontCss(theme.fonts.b).replace(/"/g, "'")}`;
  const bg = document.createElement("div");
  bg.className = "bgl";
  bg.style.background = fillCss(slideBackground(theme, slide), theme, opts.media);
  root.append(bg);
  if (!slide.noDeco) for (const d of decorations(theme, slide.layout, deck.size)) {
    const de = objectEl(d, theme, { mode: "thumb" });
    de.classList.add("deco");
    de.style.pointerEvents = "none";
    root.append(de);
  }
  const o2 = { ...opts };
  if (opts.mode === "show" && !opts.hidden) o2.hidden = initiallyHidden(slide);
  for (const o of slide.objects) root.append(objectEl(o, theme, o2));
  return root;
}

let cssInjected = false;
export function injectSlideCss() {
  if (cssInjected || typeof document === "undefined") return;
  cssInjected = true;
  const s = document.createElement("style");
  s.textContent = SLIDE_CSS;
  document.head.append(s);
}
