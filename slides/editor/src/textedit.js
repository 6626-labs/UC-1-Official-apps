// Rich text editing: a text box becomes contenteditable while edited; this
// reads the edited DOM back into paragraphs and runs, and applies
// formatting to the selection.
import { cssToHex } from "./color.js";
import { resolveColor, resolveFont, fontCss } from "./themes.js";
import { PT } from "./model.js";

const RUN_KEYS = ["b", "i", "u", "s", "color", "hl", "font", "size", "sup"];

function firstFamily(css) {
  return (css || "").split(",")[0].trim().replace(/^['"]|['"]$/g, "");
}

// parseEditable turns the edited block back into paragraphs. Theme
// references survive when the colour or font still matches.
export function parseEditable(tb, def, theme, scale = 1) {
  const paras = [];
  let cur = null;
  const newPara = (el) => {
    cur = { runs: [] };
    if (el && el.nodeType === 1) {
      const st = el.style;
      const a = { left: "l", center: "c", right: "r", justify: "j", start: "l", end: "r" }[st.textAlign];
      if (a && a !== (def.align || "l")) cur.align = a;
      else if (a && el.dataset.al) cur.align = a;
      const list = el.dataset.list;
      if (list) cur.list = list;
      const lvl = +el.dataset.lvl || 0;
      if (lvl) cur.lvl = lvl;
      const lh = parseFloat(st.lineHeight);
      if (lh && Math.abs(lh / 1.2 - (def.lh || 1)) > 0.01) cur.lh = Math.round((lh / 1.2) * 100) / 100;
      const sb = parseFloat(st.marginTop);
      if (sb) cur.sb = Math.round(sb / PT / scale);
      const sa = parseFloat(st.marginBottom);
      if (sa) cur.sa = Math.round(sa / PT / scale);
    }
    paras.push(cur);
  };
  const addText = (t, props) => {
    if (!cur) newPara(null);
    if (!t) return;
    const last = cur.runs[cur.runs.length - 1];
    if (last && RUN_KEYS.every((k) => last[k] === props[k])) last.t += t;
    else cur.runs.push({ t, ...props });
  };
  const inherit = (el, p) => {
    const q = { ...p };
    const tag = el.tagName;
    if (tag === "B" || tag === "STRONG") q.b = 1;
    if (tag === "I" || tag === "EM") q.i = 1;
    if (tag === "U") q.u = 1;
    if (tag === "S" || tag === "STRIKE" || tag === "DEL") q.s = 1;
    if (tag === "SUP") q.sup = 1;
    if (tag === "SUB") q.sup = -1;
    if (tag === "FONT") {
      if (el.getAttribute("color")) q.color = cssToHex(el.getAttribute("color"));
      if (el.getAttribute("face")) q.font = firstFamily(el.getAttribute("face"));
    }
    const st = el.style;
    if (st) {
      if (st.fontWeight) q.b = parseInt(st.fontWeight) >= 600 || st.fontWeight === "bold" ? 1 : 0;
      if (st.fontStyle) q.i = st.fontStyle === "italic" ? 1 : 0;
      const deco = st.textDecorationLine || st.textDecoration || "";
      if (deco) {
        if (deco.includes("underline")) q.u = 1;
        if (deco.includes("line-through")) q.s = 1;
        if (deco === "none") { q.u = 0; q.s = 0; }
      }
      if (st.color) {
        const hex = cssToHex(st.color);
        const ref = el.dataset && el.dataset.c;
        q.color = ref && hex === resolveColor(theme, ref).toUpperCase() ? ref : hex;
      }
      if (st.backgroundColor) {
        const hex = cssToHex(st.backgroundColor);
        q.hl = hex || undefined;
      }
      if (st.fontFamily) {
        const fam = firstFamily(st.fontFamily);
        const ref = el.dataset && el.dataset.f;
        q.font = ref && firstFamily(fontCss(resolveFont(theme, ref))) === fam ? ref : fam;
      }
      if (st.fontSize && st.fontSize.endsWith("px")) q.size = Math.round((parseFloat(st.fontSize) / PT / scale) * 2) / 2;
      if (st.verticalAlign === "super") q.sup = 1;
      if (st.verticalAlign === "sub") q.sup = -1;
    }
    return q;
  };
  const walk = (node, props) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) addText(n.nodeValue.replace(/​/g, ""), props);
      else if (n.nodeType === 1) {
        if (n.classList.contains("prompt")) continue;
        if (n.tagName === "BR") {
          // A lone <br> keeps an empty paragraph open; others are breaks.
          const only = n.parentNode.childNodes.length === 1 || (n === n.parentNode.lastChild && n.previousSibling == null);
          if (!only && n.nextSibling) addText("\n", props);
          continue;
        }
        if (n.tagName === "P" || n.tagName === "DIV" || n.tagName === "LI") {
          newPara(n);
          walk(n, inherit(n, props));
          cur = null;
          continue;
        }
        walk(n, inherit(n, props));
      }
    }
  };
  walk(tb, {});
  if (!paras.length) paras.push({ runs: [] });
  // Drop properties equal to the box defaults; trim trailing breaks.
  for (const p of paras) {
    for (const r of p.runs) {
      for (const k of RUN_KEYS) {
        if (r[k] === undefined || r[k] === null) { delete r[k]; continue; }
        if (k === "b" || k === "i") { if (!!r[k] === !!def[k]) delete r[k]; }
        else if (k === "u" || k === "s" || k === "sup") { if (!r[k]) delete r[k]; }
        else if (r[k] === def[k]) delete r[k];
      }
    }
    const merged = [];
    for (const r of p.runs) {
      const last = merged[merged.length - 1];
      if (last && RUN_KEYS.every((k) => last[k] === r[k])) last.t += r.t;
      else merged.push(r);
    }
    p.runs = merged.filter((r) => r.t !== "");
    const last = p.runs[p.runs.length - 1];
    if (last && last.t.endsWith("\n")) { last.t = last.t.slice(0, -1); if (!last.t) p.runs.pop(); }
  }
  return paras;
}

// selectedParas lists the <p> elements the selection touches.
export function selectedParas(tb) {
  const sel = getSelection();
  const ps = [...tb.children].filter((c) => c.tagName === "P" || c.tagName === "DIV");
  if (!sel.rangeCount) return ps;
  const r = sel.getRangeAt(0);
  const out = ps.filter((p) => r.intersectsNode(p));
  return out.length ? out : ps;
}

export function exec(cmd, value = null, css = true) {
  document.execCommand("styleWithCSS", false, css);
  document.execCommand(cmd, false, value);
}

// setFontSize applies a size in points to the selection while editing.
export function setFontSize(tb, pt, scale = 1) {
  document.execCommand("styleWithCSS", false, false);
  document.execCommand("fontSize", false, "7");
  for (const f of tb.querySelectorAll('font[size="7"]')) {
    const s = document.createElement("span");
    s.style.fontSize = pt * PT * scale + "px";
    while (f.firstChild) s.append(f.firstChild);
    f.replaceWith(s);
    // Inner spans with their own size would win; clear them.
    for (const inner of s.querySelectorAll("span")) inner.style.fontSize = "";
  }
}

// selectionState reads the formatting at the caret for the inspector.
export function selectionState() {
  const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
  return { b: q("bold"), i: q("italic"), u: q("underline"), s: q("strikeThrough") };
}

export function selectAllIn(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

export function caretAtEnd(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

export function hasSelectionText() {
  const s = getSelection();
  return s.rangeCount && !s.isCollapsed;
}
