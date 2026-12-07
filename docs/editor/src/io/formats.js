// Markdown, HTML and plain-text conversion. Export works on the document
// tree and builds strings (no DOM needed, so it runs in tests too).
import { Node as PMNode } from "prosemirror-model";
import { schema } from "../schema.js";
import { normalize, STYLES, fontStack, LINE_CSS, LIST_STEP } from "../model.js";
import { computeNumbers, BULLETS } from "../lists.js";

const escHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function docOf(env) {
  return PMNode.fromJSON(schema, normalize(env).content);
}

// ---- plain text -------------------------------------------------------------
export function toText(envIn) {
  const env = normalize(envIn);
  const doc = docOf(env);
  const nums = computeNumbers(doc);
  const lines = [];
  const fns = [];
  const inlineText = (node) => {
    let s = "";
    node.forEach((n) => {
      if (n.isText) { if (!n.marks.some((m) => m.type.name === "del")) s += n.text; }
      else if (n.type.name === "hard_break") s += "\n";
      else if (n.type.name === "footnote") { fns.push(n.attrs.text); s += `[${fns.length}]`; }
      else if (n.type.name === "image") s += n.attrs.alt ? `[${n.attrs.alt}]` : "";
    });
    return s;
  };
  const block = (node, pos, indent = "") => {
    const t = node.type.name;
    if (t === "paragraph") {
      const a = node.attrs;
      let pre = "";
      if (a.list) {
        pre = "  ".repeat(a.level) + (a.list === "number" ? (nums.get(pos) || { label: "1." }).label + " " : a.list === "check" ? (a.checked ? "[x] " : "[ ] ") : "• ");
      }
      lines.push(indent + pre + inlineText(node));
    } else if (t === "horizontal_rule") lines.push("────────");
    else if (t === "page_break") lines.push("\f");
    else if (t === "toc") { lines.push(node.attrs.title || "Contents"); for (const e of node.attrs.entries) lines.push("  ".repeat(e.level - 1) + e.text + (e.page ? "  " + e.page : "")); }
    else if (t === "table") {
      node.forEach((row) => {
        const cells = [];
        row.forEach((cell) => cells.push(cell.textBetween(0, cell.content.size, " ", " ")));
        lines.push(cells.join("\t"));
      });
    }
  };
  doc.forEach((n, pos) => block(n, pos));
  let out = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  if (fns.length) out += "\n\n" + fns.map((f, i) => `[${i + 1}] ${f}`).join("\n");
  return out.trimEnd() + "\n";
}

// ---- Markdown -----------------------------------------------------------------
const mdEsc = (s) => s.replace(/([\\`*_[\]#<>|])/g, "\\$1").replace(/^(\d+)\. /, "$1\\. ").replace(/^([-+]) /, "\\$1 ");

export function toMarkdown(envIn, imageName = (src) => src) {
  const env = normalize(envIn);
  const doc = docOf(env);
  const nums = computeNumbers(doc);
  const out = [];
  const fns = [];
  const inline = (node) => {
    let s = "";
    node.forEach((n) => {
      if (n.type.name === "hard_break") { s += "  \n"; return; }
      if (n.type.name === "footnote") { fns.push(n.attrs.text); s += `[^${fns.length}]`; return; }
      if (n.type.name === "image") { s += `![${mdEsc(n.attrs.alt || "")}](${imageName(n.attrs.src)})`; return; }
      if (!n.isText) return;
      if (n.marks.some((m) => m.type.name === "del")) return;
      let t = n.marks.some((m) => m.type.name === "code") ? "`" + n.text.replace(/`/g, "\u02cb") + "`" : mdEsc(n.text);
      const has = (k) => n.marks.some((m) => m.type.name === k);
      const lead = /^\s*/.exec(t)[0], trail = /\s*$/.exec(t)[0];
      let core = t.trim();
      if (core) {
        if (has("strike")) core = `~~${core}~~`;
        if (has("em")) core = `*${core}*`;
        if (has("strong")) core = `**${core}**`;
        if (has("sup")) core = `<sup>${core}</sup>`;
        if (has("sub")) core = `<sub>${core}</sub>`;
        const link = n.marks.find((m) => m.type.name === "link");
        if (link) core = `[${core}](${link.attrs.href.replace(/[()\s]/g, encodeURIComponent)})`;
      }
      s += lead + core + trail;
    });
    return s.replace(/\*\*\*\*/g, "").replace(/\]\(([^)]*)\)\[/g, "]($1) [");
  };
  let prevList = false;
  const cellText = (cell) => { const parts = []; cell.forEach((p) => parts.push(p.isTextblock ? inline(p) : p.textContent)); return parts.join(" ").replace(/\|/g, "\\|").replace(/\n/g, " "); };
  doc.forEach((node, pos) => {
    const t = node.type.name;
    if (t === "paragraph") {
      const a = node.attrs;
      const text = inline(node);
      if (a.list) {
        const pad = "   ".repeat(a.level);
        const mark = a.list === "number" ? (nums.get(pos) || { value: 1 }).value + ". " : a.list === "check" ? (a.checked ? "- [x] " : "- [ ] ") : "- ";
        out.push((prevList ? "" : "\n") + pad + mark + text);
        prevList = true;
        return;
      }
      prevList = false;
      const prefix = { title: "# ", h1: "# ", h2: "## ", h3: "### ", h4: "#### ", quote: "> " }[a.style] || "";
      if (a.style === "code") { out.push("\n```\n" + node.textContent + "\n```"); return; }
      if (a.style === "subtitle") { out.push("\n*" + text + "*"); return; }
      if (!text.trim()) return;
      out.push("\n" + prefix + text);
    } else {
      prevList = false;
      if (t === "horizontal_rule") out.push("\n---");
      else if (t === "page_break") out.push('\n<div style="page-break-after: always"></div>');
      else if (t === "toc") { out.push("\n**" + (node.attrs.title || "Contents") + "**\n"); for (const e of node.attrs.entries) out.push("   ".repeat(e.level - 1) + "- " + mdEsc(e.text)); }
      else if (t === "table") {
        const rows = [];
        node.forEach((row) => { const cells = []; row.forEach((c) => cells.push(cellText(c))); rows.push(cells); });
        const n = Math.max(...rows.map((r) => r.length));
        const line = (r) => "| " + Array.from({ length: n }, (_, i) => r[i] || "").join(" | ") + " |";
        out.push("\n" + line(rows[0]) + "\n|" + " --- |".repeat(n) + (rows.length > 1 ? "\n" + rows.slice(1).map(line).join("\n") : ""));
      }
    }
  });
  let md = out.join("\n").replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
  if (fns.length) md += "\n\n" + fns.map((f, i) => `[^${i + 1}]: ${f}`).join("\n");
  return md.trimEnd() + "\n";
}

// ---- HTML ------------------------------------------------------------------------
export function stylesheet(env) {
  let css = `body{font-family:${fontStack(env.font)};font-size:${env.fontSize}pt;color:#1d1d1f;max-width:7in;margin:40px auto;padding:0 24px;line-height:${STYLES.body.line * LINE_CSS}}`;
  css += "p,h1,h2,h3,h4{margin:0}table{border-collapse:collapse;margin:6pt 0}td,th{border:1px solid #c7c7cc;padding:3pt 6pt;vertical-align:top}th{background:#f2f2f7;text-align:left}img{max-width:100%}";
  css += ".page-break{page-break-after:always;height:0}.footnotes{font-size:9pt;border-top:1px solid #ccc;margin-top:24pt}";
  for (const [k, st] of Object.entries(STYLES)) {
    const sel = { h1: "h1", h2: "h2", h3: "h3", h4: "h4" }[k] || `p[data-s="${k}"]`;
    css += `${sel}{font-size:${st.size ? st.size + "pt" : "inherit"};font-weight:${st.bold ? 700 : 400};${st.italic ? "font-style:italic;" : ""}${st.color ? `color:${st.color};` : ""}${st.font ? `font-family:${fontStack(st.font)};` : ""}padding:${st.before}pt 0 ${st.after}pt ${st.indent || 0}pt;line-height:${st.line * LINE_CSS}${st.shade ? `;background:${st.shade}` : ""}}`;
  }
  css += `p[data-list]{padding-bottom:2pt}`;
  for (let l = 0; l < 9; l++) css += `p[data-list][data-level="${l}"]{padding-left:${LIST_STEP * (l + 1)}pt}`;
  return css;
}

export function toHTML(envIn, title, imageSrc = (src) => src) {
  const env = normalize(envIn);
  const doc = docOf(env);
  const nums = computeNumbers(doc);
  const fns = [];
  const markOpen = (m) => {
    switch (m.type.name) {
      case "strong": return "<strong>"; case "em": return "<em>"; case "underline": return "<u>"; case "strike": return "<s>";
      case "sup": return "<sup>"; case "sub": return "<sub>"; case "code": return "<code>";
      case "link": return `<a href="${escHTML(m.attrs.href)}">`;
      case "color": return `<span style="color:${escHTML(m.attrs.color)}">`;
      case "highlight": return `<mark style="background-color:${escHTML(m.attrs.color)}">`;
      case "font": return `<span style="font-family:${escHTML(fontStack(m.attrs.family))}">`;
      case "size": return `<span style="font-size:${+m.attrs.size}pt">`;
      case "ins": return `<ins title="${escHTML(m.attrs.author)}">`;
      case "del": return `<del title="${escHTML(m.attrs.author)}">`;
      default: return "";
    }
  };
  const markClose = (m) => ({ strong: "</strong>", em: "</em>", underline: "</u>", strike: "</s>", sup: "</sup>", sub: "</sub>", code: "</code>", link: "</a>", color: "</span>", highlight: "</mark>", font: "</span>", size: "</span>", ins: "</ins>", del: "</del>" }[m.type.name] || "");
  const inline = (node) => {
    let s = "";
    node.forEach((n) => {
      let inner;
      if (n.isText) inner = escHTML(n.text).replace(/\t/g, "&emsp;");
      else if (n.type.name === "hard_break") inner = "<br>";
      else if (n.type.name === "footnote") { fns.push(n.attrs.text); inner = `<sup><a href="#fn${fns.length}" id="fnref${fns.length}">${fns.length}</a></sup>`; }
      else if (n.type.name === "image") {
        const a = n.attrs;
        const st = a.align === "left" ? "float:left;margin:0 12px 8px 0" : a.align === "right" ? "float:right;margin:0 0 8px 12px" : a.align === "center" ? "display:block;margin:8px auto" : "";
        inner = `<img src="${escHTML(imageSrc(a.src))}" alt="${escHTML(a.alt)}"${a.width ? ` width="${Math.round(a.width)}"` : ""}${a.height ? ` height="${Math.round(a.height)}"` : ""}${st ? ` style="${st}"` : ""}>`;
      } else inner = "";
      const marks = n.marks.filter((m) => m.type.name !== "comment");
      s += marks.map(markOpen).join("") + inner + [...marks].reverse().map(markClose).join("");
    });
    return s;
  };
  const block = (node, pos) => {
    const t = node.type.name;
    if (t === "paragraph") {
      const a = node.attrs;
      const tag = { h1: "h1", h2: "h2", h3: "h3", h4: "h4" }[a.style] || "p";
      const css = [];
      if (a.align) css.push(`text-align:${a.align}`);
      if (a.indent) css.push(`margin-left:${a.indent}pt`);
      if (a.first) css.push(`text-indent:${a.first}pt`);
      if (a.before != null) css.push(`padding-top:${a.before}pt`);
      if (a.after != null) css.push(`padding-bottom:${a.after}pt`);
      if (a.line != null) css.push(`line-height:${a.line * LINE_CSS}`);
      let marker = "";
      if (a.list === "number") marker = `<span class="marker">${(nums.get(pos) || { label: "1." }).label}</span> `;
      else if (a.list === "bullet") marker = `<span class="marker">${BULLETS[a.level % 3]}</span> `;
      else if (a.list === "check") marker = `<input type="checkbox" disabled${a.checked ? " checked" : ""}> `;
      const attrs = ` data-s="${a.style}"${a.list ? ` data-list="${a.list}" data-level="${a.level}"` : ""}${css.length ? ` style="${css.join(";")}"` : ""}`;
      const text = inline(node);
      return `<${tag}${attrs}>${marker}${text || "<br>"}</${tag}>`;
    }
    if (t === "horizontal_rule") return "<hr>";
    if (t === "page_break") return '<div class="page-break"></div>';
    if (t === "toc") return `<nav><p data-s="h3"><strong>${escHTML(node.attrs.title || "Contents")}</strong></p>${node.attrs.entries.map((e) => `<p style="margin-left:${(e.level - 1) * 14}pt;padding-bottom:2pt">${escHTML(e.text)}${e.page ? ` <span style="float:right">${e.page}</span>` : ""}</p>`).join("")}</nav>`;
    if (t === "table") {
      let s = "<table>";
      let p = pos + 1;
      node.forEach((row) => {
        s += "<tr>";
        let cp = p + 1;
        row.forEach((cell) => {
          const tag = cell.type.name === "table_header" ? "th" : "td";
          const a = cell.attrs;
          let inner = "";
          let kp = cp + 1;
          cell.forEach((k) => { inner += block(k, kp); kp += k.nodeSize; });
          const w = a.colwidth ? a.colwidth.reduce((x, y) => x + y, 0) : null;
          s += `<${tag}${a.colspan > 1 ? ` colspan="${a.colspan}"` : ""}${a.rowspan > 1 ? ` rowspan="${a.rowspan}"` : ""}${a.background || w ? ` style="${a.background ? `background-color:${a.background};` : ""}${w ? `width:${w}px` : ""}"` : ""}>${inner}</${tag}>`;
          cp += cell.nodeSize;
        });
        s += "</tr>";
        p += row.nodeSize;
      });
      return s + "</table>";
    }
    return "";
  };
  let body = "";
  doc.forEach((n, pos) => { body += block(n, pos) + "\n"; });
  if (fns.length) body += `<section class="footnotes"><ol>${fns.map((f, i) => `<li id="fn${i + 1}">${escHTML(f)} <a href="#fnref${i + 1}">↩</a></li>`).join("")}</ol></section>\n`;
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escHTML(title || "Document")}</title>\n<style>${stylesheet(env)}</style>\n</head>\n<body>\n${body}</body>\n</html>\n`;
}

// ---- import: HTML, Markdown, text -------------------------------------------------
// fromHTML parses HTML with the browser's DOMParser into the schema. Lists
// and block quotes are flattened into list and quote paragraphs first.
export function fromHTML(html, DOMParserImpl, PMParser) {
  const dom = new DOMParserImpl().parseFromString(html, "text/html");
  const body = dom.body || dom.documentElement;
  body.querySelectorAll("script, style, noscript, iframe, object, embed, template, head, meta, link").forEach((n) => n.remove());
  flattenLists(body, dom);
  body.querySelectorAll("blockquote").forEach((bq) => {
    const ps = bq.querySelectorAll("p");
    if (!ps.length) { const p = dom.createElement("p"); p.setAttribute("data-s", "quote"); while (bq.firstChild) p.append(bq.firstChild); bq.append(p); }
    else ps.forEach((p) => p.setAttribute("data-s", "quote"));
    bq.replaceWith(...bq.childNodes);
  });
  body.querySelectorAll("pre").forEach((pre) => {
    const lines = pre.textContent.replace(/\n$/, "").split("\n");
    const ps = lines.map((l) => { const p = dom.createElement("p"); p.setAttribute("data-s", "code"); p.textContent = l; return p; });
    pre.replaceWith(...ps);
  });
  // Footnotes in our own HTML export come back as footnotes.
  const notes = {};
  body.querySelectorAll("section.footnotes li[id^=fn]").forEach((li) => { notes[li.id] = li.textContent.replace(/\s*↩\s*$/, "").trim(); });
  body.querySelectorAll("sup > a[href^='#fn']").forEach((a) => {
    const id = a.getAttribute("href").slice(1);
    if (notes[id] != null) { const sup = a.parentNode; const fn = dom.createElement("sup"); fn.setAttribute("data-fn", notes[id]); sup.replaceWith(fn); }
  });
  body.querySelectorAll("section.footnotes").forEach((s) => s.remove());
  body.querySelectorAll("span.marker").forEach((s) => s.remove());
  body.querySelectorAll("input[type=checkbox]").forEach((c) => { const p = c.closest("p"); if (p && !p.hasAttribute("data-list")) { p.setAttribute("data-list", "check"); } if (p) p.setAttribute("data-checked", c.checked || c.hasAttribute("checked") ? "true" : "false"); c.remove(); });
  const doc = PMParser.fromSchema(schema).parse(body);
  return doc.toJSON();
}

function flattenLists(root, dom) {
  const lists = [...root.querySelectorAll("ul, ol")].filter((l) => !l.parentElement.closest("ul, ol"));
  for (const list of lists) {
    const out = [];
    const walk = (l, level) => {
      const kind = l.tagName === "OL" ? "number" : "bullet";
      let first = true;
      const start = l.getAttribute("start");
      for (const li of [...l.children]) {
        if (li.tagName !== "LI") continue;
        const p = dom.createElement("p");
        let k = kind;
        const box = li.querySelector(":scope > input[type=checkbox], :scope > p > input[type=checkbox]");
        if (box) { k = "check"; p.setAttribute("data-checked", box.checked || box.hasAttribute("checked") ? "true" : "false"); box.remove(); }
        p.setAttribute("data-list", k);
        p.setAttribute("data-level", String(Math.min(8, level)));
        if (first && kind === "number" && start && level === 0) p.setAttribute("data-start", start);
        first = false;
        const nested = [];
        for (const c of [...li.childNodes]) {
          if (c.nodeType === 1 && (c.tagName === "UL" || c.tagName === "OL")) nested.push(c);
          else if (c.nodeType === 1 && c.tagName === "P") { while (c.firstChild) p.append(c.firstChild); p.append(" "); }
          else p.append(c);
        }
        out.push(p);
        for (const n of nested) walk(n, level + 1);
      }
    };
    walk(list, 0);
    list.replaceWith(...out);
  }
}

export function fromText(text) {
  const paras = text.replace(/\r\n?/g, "\n").split("\n");
  return {
    type: "doc",
    content: paras.map((l) => (l ? { type: "paragraph", attrs: { style: "body" }, content: [{ type: "text", text: l.replace(/[\u0000-\u0008\u000b-\u001f]/g, "") }] } : { type: "paragraph", attrs: { style: "body" } })),
  };
}
