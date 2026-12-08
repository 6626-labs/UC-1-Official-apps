// A vector PDF writer for a drawing list. Text is already outlines, so no
// fonts are embedded. No DOM.
import * as g from "./core.js";
import { hexToRgb } from "./model.js";

const n = (v) => String(Math.round(v * 10000) / 10000);
const rgb = (hex) => hexToRgb(hex).map((v) => n(v / 255)).join(" ");

function pathOps(subs) {
  let out = "";
  for (const s of subs) {
    if (!s.pts.length) continue;
    out += `${n(s.pts[0].x)} ${n(s.pts[0].y)} m\n`;
    for (const c of g.segments(s)) {
      if (c[0] === c[2] && c[1] === c[3] && c[4] === c[6] && c[5] === c[7]) out += `${n(c[6])} ${n(c[7])} l\n`;
      else out += `${n(c[2])} ${n(c[3])} ${n(c[4])} ${n(c[5])} ${n(c[6])} ${n(c[7])} c\n`;
    }
    if (s.closed) out += "h\n";
  }
  return out;
}

const BLEND = { multiply: "Multiply", screen: "Screen", overlay: "Overlay", darken: "Darken", lighten: "Lighten", "color-dodge": "ColorDodge", "color-burn": "ColorBurn", "hard-light": "HardLight", "soft-light": "SoftLight", difference: "Difference", exclusion: "Exclusion", hue: "Hue", saturation: "Saturation", color: "Color", luminosity: "Luminosity" };

// writePdf builds one page per entry of pages: {ops, x, y, w, h (user units),
// background, bleed, marks}. images(node) returns {width, height, rgb,
// alpha} or {width, height, jpeg}. deflate(bytes) is optional.
// px are 1/96 in; PDF points are 1/72 in.
export async function writePdf(pages, { images, deflate, title = "" } = {}) {
  const objects = [];
  const add = (body, stream) => { objects.push({ body, stream }); return objects.length; };
  const stream = async (dict, data) => {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    if (deflate && !dict.includes("/Filter")) return add(`<<${dict} /Filter /FlateDecode`, await deflate(bytes));
    return add(`<<${dict}`, bytes);
  };
  const catalog = add(""), tree = add("");
  const pageIds = [];
  const imageIds = new Map();

  for (const page of pages) {
    const res = { gs: new Map(), shading: [], xobject: new Map() };
    const gstate = (dict) => {
      if (!res.gs.has(dict)) res.gs.set(dict, "G" + res.gs.size);
      return res.gs.get(dict);
    };
    const opacity = (a, blend) => (a < 0.999 || blend ? `/${gstate(`/ca ${n(a)} /CA ${n(a)}${blend ? ` /BM /${BLEND[blend] || "Normal"}` : ""}`)} gs\n` : "");

    const shading = (p) => {
      const stops = p.stops.length === 1 ? [p.stops[0], { ...p.stops[0], o: 1 }] : p.stops;
      const all = [...stops];
      if (all[0].o > 0) all.unshift({ ...all[0], o: 0 });
      if (all.at(-1).o < 1) all.push({ ...all.at(-1), o: 1 });
      const parts = [];
      for (let i = 0; i + 1 < all.length; i++) parts.push(`<< /FunctionType 2 /Domain [0 1] /C0 [${rgb(all[i].color)}] /C1 [${rgb(all[i + 1].color)}] /N 1 >>`);
      const bounds = all.slice(1, -1).map((s) => n(Math.max(0.00001, Math.min(0.99999, s.o))));
      for (let i = 1; i < bounds.length; i++) if (+bounds[i] <= +bounds[i - 1]) bounds[i] = n(+bounds[i - 1] + 0.00001);
      const fn = parts.length === 1 ? parts[0] : `<< /FunctionType 3 /Domain [0 1] /Functions [${parts.join(" ")}] /Bounds [${bounds.join(" ")}] /Encode [${parts.map(() => "0 1").join(" ")}] >>`;
      const coords = p.type === "linear"
        ? `/ShadingType 2 /Coords [${[p.x1, p.y1, p.x2, p.y2].map(n).join(" ")}]`
        : `/ShadingType 3 /Coords [${[p.x1, p.y1, 0, p.x1, p.y1, Math.hypot(p.x2 - p.x1, p.y2 - p.y1)].map(n).join(" ")}]`;
      const id = add(`<< ${coords} /ColorSpace /DeviceRGB /Function ${fn} /Extend [true true] >>`);
      res.shading.push(id);
      return "S" + (res.shading.length - 1);
    };

    const image = async (node) => {
      const key = node.parts.join() || node.data;
      if (!imageIds.has(key)) {
        const data = await images?.(node);
        if (!data) return null;
        const dict = ` /Type /XObject /Subtype /Image /Width ${data.width} /Height ${data.height} /BitsPerComponent 8`;
        if (data.jpeg) imageIds.set(key, await stream(`${dict} /ColorSpace /DeviceRGB /Filter /DCTDecode`, data.jpeg));
        else {
          const mask = data.alpha ? await stream(`${dict} /ColorSpace /DeviceGray`, data.alpha) : 0;
          imageIds.set(key, await stream(`${dict} /ColorSpace /DeviceRGB${mask ? ` /SMask ${mask} 0 R` : ""}`, data.rgb));
        }
      }
      const id = imageIds.get(key);
      res.xobject.set("I" + id, id);
      return "I" + id;
    };

    // Opacity of a group is applied to each member, which differs from a true
    // group only where members overlap.
    const write = async (ops, alpha, mode) => {
      let out = "";
      for (const op of ops) {
        const a = alpha * (op.alpha ?? 1), blend = op.blend && op.blend !== "normal" ? op.blend : mode;
        if (op.t === "group") {
          out += "q\n";
          for (const clip of op.clip || []) out += pathOps(clip.subs) + (clip.rule === "evenodd" ? "W* n\n" : "W n\n");
          out += (await write(op.ops, a, blend)) + "Q\n";
        } else if (op.t === "fill") {
          const star = op.rule === "evenodd" ? "*" : "";
          out += "q\n";
          if (op.paint.type === "solid") out += opacity(a * op.paint.a, blend) + `${rgb(op.paint.color)} rg\n` + pathOps(op.subs) + `f${star}\n`;
          else {
            const mean = op.paint.stops.reduce((s, x) => s + (x.a ?? 1), 0) / op.paint.stops.length;
            out += opacity(a * mean, blend) + pathOps(op.subs) + `W${star} n\n/${shading(op.paint)} sh\n`;
          }
          out += "Q\n";
        } else if (op.t === "stroke") {
          out += "q\n" + opacity(a * op.paint.a, blend) + `${rgb(op.paint.color)} RG\n${n(op.width)} w\n`
            + `${{ butt: 0, round: 1, square: 2 }[op.cap]} J ${{ miter: 0, round: 1, bevel: 2 }[op.join]} j ${n(Math.max(1, op.miter))} M\n`
            + (op.dash.length ? `[${op.dash.map(n).join(" ")}] 0 d\n` : "") + pathOps(op.subs) + "S\nQ\n";
        } else if (op.t === "image") {
          const name = await image(op.node);
          if (!name) continue;
          const m = g.mul(op.m, [op.node.w, 0, 0, -op.node.h, 0, op.node.h]);
          out += `q\n${opacity(a, blend)}${m.map(n).join(" ")} cm\n/${name} Do\nQ\n`;
        }
      }
      return out;
    };

    const k = 72 / 96, bleed = page.bleed || 0, margin = page.marks ? 24 : 0;
    const edge = bleed + margin;
    const width = (page.w + edge * 2) * k, height = (page.h + edge * 2) * k;
    let body = `q\n${n(k)} 0 0 ${n(-k)} ${n((edge - page.x) * k)} ${n(height - (edge - page.y) * k)} cm\n`;
    body += `q\n${pathOps(g.rect(page.x - bleed, page.y - bleed, page.w + bleed * 2, page.h + bleed * 2))}W n\n`;
    if (page.background) body += `${rgb(page.background)} rg\n${pathOps(g.rect(page.x - bleed, page.y - bleed, page.w + bleed * 2, page.h + bleed * 2))}f\n`;
    body += (await write(page.ops, 1)) + "Q\n";
    if (page.marks) {
      body += "0 0 0 RG\n0.5 w\n";
      const gap = bleed + 4, long = margin + bleed;
      for (const [x, dx] of [[page.x, -1], [page.x + page.w, 1]]) {
        for (const [y, dy] of [[page.y, -1], [page.y + page.h, 1]]) {
          body += `${n(x + dx * gap)} ${n(y)} m ${n(x + dx * long)} ${n(y)} l S\n${n(x)} ${n(y + dy * gap)} m ${n(x)} ${n(y + dy * long)} l S\n`;
        }
      }
    }
    body += "Q\n";
    const content = await stream("", body);
    const dict = (map) => [...map].map(([key, id]) => `/${key} ${id} 0 R`).join(" ");
    const gs = [...res.gs].map(([d, name]) => `/${name} << ${d} >>`).join(" ");
    const sh = res.shading.map((id, i) => `/S${i} ${id} 0 R`).join(" ");
    const box = (inset) => `[${[inset, inset, width - inset, height - inset].map(n).join(" ")}]`;
    pageIds.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${n(width)} ${n(height)}] /TrimBox ${box(edge * k)} /BleedBox ${box(margin * k)}`
      + ` /Resources << /ExtGState << ${gs} >> /Shading << ${sh} >> /XObject << ${dict(res.xobject)} >> >> /Contents ${content} 0 R >>`));
  }

  objects[catalog - 1].body = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1].body = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => id + " 0 R").join(" ")}] >>`;
  const info = add(`<< /Producer (Vector Editor) /Title <FEFF${Array.from(title, (c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}> >>`);

  const chunks = [], offsets = [];
  let length = 0;
  const push = (x) => { const b = typeof x === "string" ? new TextEncoder().encode(x) : x; chunks.push(b); length += b.length; };
  push("%PDF-1.6\n%âãÏÓ\n");
  objects.forEach((o, i) => {
    offsets.push(length);
    if (o.stream) { push(`${i + 1} 0 obj\n${o.body} /Length ${o.stream.length} >>\nstream\n`); push(o.stream); push("\nendstream\nendobj\n"); }
    else push(`${i + 1} 0 obj\n${o.body}\nendobj\n`);
  });
  const xref = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}`);
  push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
