// Writes a drawing list as SVG. No DOM.
import * as g from "./core.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// box: [x, y, w, h]. options: digits, background, imageData(node) → data URI,
// title.
export function writeSvg(ops, box, options = {}) {
  const digits = options.digits ?? 3, f = 10 ** digits;
  const n = (v) => Math.round(v * f) / f;
  const defs = [];
  let ids = 0;
  const id = () => "d" + (++ids).toString(36);
  const alpha = (name, a) => (a < 0.999 ? ` ${name}="${n(a)}"` : "");
  const blend = (mode) => (mode && mode !== "normal" ? ` style="mix-blend-mode:${mode}"` : "");

  const paint = (kind, p, opacity) => {
    if (p.type === "solid") return ` ${kind}="${p.color}"${alpha(kind + "-opacity", p.a * opacity)}`;
    const name = id();
    const stops = p.stops.map((s) => `<stop offset="${n(s.o)}" stop-color="${s.color}"${alpha("stop-opacity", s.a ?? 1)}/>`).join("");
    defs.push(p.type === "linear"
      ? `<linearGradient id="${name}" gradientUnits="userSpaceOnUse" x1="${n(p.x1)}" y1="${n(p.y1)}" x2="${n(p.x2)}" y2="${n(p.y2)}">${stops}</linearGradient>`
      : `<radialGradient id="${name}" gradientUnits="userSpaceOnUse" cx="${n(p.x1)}" cy="${n(p.y1)}" r="${n(Math.hypot(p.x2 - p.x1, p.y2 - p.y1))}">${stops}</radialGradient>`);
    return ` ${kind}="url(#${name})"${alpha(kind + "-opacity", opacity)}`;
  };

  const filter = (effects) => {
    const name = id();
    let body = "", last = "SourceGraphic";
    effects.forEach((e, i) => {
      const result = "e" + i;
      if (e.type === "blur") body += `<feGaussianBlur in="${last}" stdDeviation="${n(e.radius)}" result="${result}"/>`;
      else body += `<feDropShadow in="${last}" dx="${n(e.x || 0)}" dy="${n(e.y || 0)}" stdDeviation="${n(e.blur / (e.type === "glow" ? 1 : 2))}" flood-color="${e.color}" flood-opacity="${n(e.a)}" result="${result}"/>`;
      last = result;
    });
    defs.push(`<filter id="${name}" x="-50%" y="-50%" width="200%" height="200%">${body}</filter>`);
    return ` filter="url(#${name})"`;
  };

  const write = (list) => list.map((op) => {
    if (op.t === "fill") {
      const rule = op.rule === "evenodd" ? ' fill-rule="evenodd"' : "";
      return `<path d="${g.toD(op.subs, digits)}"${paint("fill", op.paint, op.alpha ?? 1)}${rule}${blend(op.blend)}/>`;
    }
    if (op.t === "stroke") {
      return `<path d="${g.toD(op.subs, digits)}" fill="none"${paint("stroke", op.paint, op.alpha ?? 1)} stroke-width="${n(op.width)}"`
        + (op.cap !== "butt" ? ` stroke-linecap="${op.cap}"` : "") + (op.join !== "miter" ? ` stroke-linejoin="${op.join}"` : "")
        + (op.join === "miter" && op.miter !== 4 ? ` stroke-miterlimit="${n(op.miter)}"` : "")
        + (op.dash.length ? ` stroke-dasharray="${op.dash.map(n).join(" ")}"` : "") + blend(op.blend) + "/>";
    }
    if (op.t === "image") {
      const href = options.imageData?.(op.node);
      if (!href) return "";
      return `<image width="${n(op.node.w)}" height="${n(op.node.h)}" preserveAspectRatio="none" transform="matrix(${op.m.map((v) => Math.round(v * 1e6) / 1e6).join(" ")})"${alpha("opacity", op.alpha)} href="${esc(href)}"/>`;
    }
    let attrs = alpha("opacity", op.alpha ?? 1) + blend(op.blend);
    let inner = write(op.ops);
    for (const clip of op.clip || []) {
      const name = id();
      defs.push(`<clipPath id="${name}"><path d="${g.toD(clip.subs, digits)}"${clip.rule === "evenodd" ? ' clip-rule="evenodd"' : ""}/></clipPath>`);
      inner = `<g clip-path="url(#${name})">${inner}</g>`;
    }
    if (op.effects) attrs += filter(op.effects);
    return attrs ? `<g${attrs}>${inner}</g>` : inner;
  }).join("");

  const body = write(ops);
  const [x, y, w, h] = box.map(n);
  const background = options.background ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${options.background}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">`
    + (options.title ? `<title>${esc(options.title)}</title>` : "")
    + (defs.length ? `<defs>${defs.join("")}</defs>` : "") + background + body + "</svg>\n";
}
