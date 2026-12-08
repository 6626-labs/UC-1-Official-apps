// A small XML parser for OOXML parts: elements, attributes and text. It
// works the same in the browser and in node (tests), which DOMParser does
// not. Namespaces are kept as written ("a:p").

const ENT = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
export function decode(s) {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENT[e] !== undefined ? ENT[e] : m;
  });
}

export function encode(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// Element: {name, attrs, kids, text}
export function parseXml(src) {
  const root = { name: "#root", attrs: {}, kids: [], text: "" };
  const stack = [root];
  let i = 0;
  const n = src.length;
  const attrRe = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) {
      const top = stack[stack.length - 1];
      top.text += decode(src.slice(i, lt));
    }
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt + 9);
      stack[stack.length - 1].text += src.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") {
      const e = src.indexOf(">", lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    const gt = src.indexOf(">", lt);
    if (gt < 0) break;
    let tag = src.slice(lt + 1, gt);
    i = gt + 1;
    if (tag[0] === "/") {
      const name = tag.slice(1).trim();
      // Pop to the matching element (tolerates small errors).
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClose = tag.endsWith("/");
    if (selfClose) tag = tag.slice(0, -1);
    const sp = tag.search(/\s/);
    const name = sp < 0 ? tag : tag.slice(0, sp);
    const attrs = {};
    if (sp >= 0) {
      const rest = tag.slice(sp);
      attrRe.lastIndex = 0;
      let m;
      while ((m = attrRe.exec(rest))) attrs[m[1]] = decode(m[3] !== undefined ? m[3] : m[4]);
    }
    const el = { name, attrs, kids: [], text: "" };
    stack[stack.length - 1].kids.push(el);
    if (!selfClose) stack.push(el);
  }
  return root.kids[0] || root;
}

export const kid = (el, name) => (el ? el.kids.find((k) => k.name === name) || null : null);
export const kidsOf = (el, name) => (el ? el.kids.filter((k) => k.name === name) : []);

// path("p:spPr/a:xfrm/a:off")
export function path(el, p) {
  let cur = el;
  for (const part of p.split("/")) {
    cur = kid(cur, part);
    if (!cur) return null;
  }
  return cur;
}

// all finds descendants by name (depth first).
export function all(el, name, out = []) {
  if (!el) return out;
  for (const k of el.kids) {
    if (k.name === name) out.push(k);
    all(k, name, out);
  }
  return out;
}

// localName strips a namespace prefix.
export const local = (name) => name.slice(name.indexOf(":") + 1);
