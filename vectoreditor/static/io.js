// Files in and out: importing, placing, the clipboard, pictures and exports.
import * as api from "./api.js";
import * as g from "./core.js";
import * as model from "./model.js";
import * as ir from "./ir.js";
import * as text from "./text.js";
import * as gen from "./generate.js";
import { readSvg } from "./svgin.js";
import { writeSvg } from "./svgout.js";
import { writePdf } from "./pdfout.js";
import { readPdf } from "./pdfin.js";
import { readDxf, writeDxf } from "./dxf.js";
import { draw } from "./draw.js";
import { el, toast, download, labelled } from "./ui.js";
import { choose, check, num } from "./forms.js";
import { dialog } from "./dialog.js";

export const ACCEPT = ".svg,.pdf,.ai,.dxf,.vec,.json,image/svg+xml,image/png,image/jpeg,image/webp,application/pdf";
const MAX_PICTURE = 24e6; // pixels

export async function loadFonts() {
  for (const f of await api.fonts()) text.addUploaded(f.family, "fonts/" + f.id);
}

const deflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());

// ---- Reading --------------------------------------------------------------

async function bitmapOf(blob) {
  let image;
  try { image = await createImageBitmap(blob); } catch { throw new Error("That picture could not be read"); }
  if (image.width * image.height > MAX_PICTURE) throw new Error("Pictures are limited to 24 megapixels");
  return image;
}

// read turns a file into {kind, width, height, nodes | doc, pictures,
// dropped}. Pictures still need to be stored in a drawing.
export async function read(file, askPage = true) {
  const name = file.name || "picture";
  if (file.size > 40e6) throw new Error("That file is too large");
  if (/\.(vec|json)$/i.test(name)) {
    const data = JSON.parse(await file.text());
    const doc = model.sanitise(model.parse(JSON.stringify(data.doc || data)));
    const pictures = [];
    model.walk(model.allRoots(doc), (n) => {
      if (n.type !== "image") return;
      // A picture the file does not carry is dropped, never looked up.
      const stored = data.pictures?.[n.parts?.join()];
      n.parts = [];
      pictures.push({ node: n, data: /^data:image\/(png|jpeg|webp);base64,/.test(stored) ? stored : "" });
    });
    return { kind: "project", doc, pictures, dropped: [] };
  }
  if (/\.svg$/i.test(name) || file.type === "image/svg+xml") {
    const result = readSvg(await file.text());
    return { kind: "drawing", ...result, pictures: result.images.map((node) => ({ node, data: node.data })) };
  }
  if (/\.(pdf|ai)$/i.test(name) || file.type === "application/pdf") {
    const { pages, dropped } = await readPdf(new Uint8Array(await file.arrayBuffer()));
    let index = 0;
    if (pages.length > 1 && askPage) {
      index = await new Promise((resolve, reject) => {
        const page = num(1, null, { min: 1, max: pages.length, step: 1 });
        dialog(`Which page? (1 to ${pages.length})`, [labelled("Page", page)], "Import", () => resolve(Math.max(0, Math.min(pages.length - 1, Math.round(+page.value) - 1))), { cancel: () => reject(new Error("Import cancelled")) });
      });
    }
    return { kind: "drawing", ...pages[index], pictures: [], dropped };
  }
  if (/\.dxf$/i.test(name)) return { kind: "drawing", ...readDxf(await file.text()), pictures: [] };
  if (/\.eps$/i.test(name)) throw new Error("EPS files are not supported");
  const image = await bitmapOf(file);
  const node = { id: model.uid(), type: "image", m: [1, 0, 0, 1, 0, 0], w: image.width, h: image.height, parts: [], name: name.slice(0, 80) };
  return { kind: "drawing", width: image.width, height: image.height, nodes: [node], pictures: [{ node, blob: file }], dropped: [] };
}

// The page's security policy does not allow fetching data: addresses.
function fromDataUrl(url) {
  const m = /^data:(image\/[a-z]+);base64,/.exec(url);
  try {
    return new Blob([Uint8Array.from(atob(url.slice(m[0].length).replace(/\s/g, "")), (c) => c.charCodeAt(0))], { type: m[1] });
  } catch {
    throw new Error("A picture inside that file could not be read");
  }
}

// storePictures uploads the pictures of an import into a drawing. It returns
// the nodes whose picture could not be read.
async function storePictures(id, pictures, cache) {
  const failed = new Set();
  for (const { node, data, blob } of pictures) {
    let source, image;
    try {
      source = blob || fromDataUrl(data);
      image = await bitmapOf(source);
    } catch (e) {
      if (blob) throw e;
      failed.add(node);
      continue;
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(source.type)) {
      const c = new OffscreenCanvas(image.width, image.height);
      c.getContext("2d").drawImage(image, 0, 0);
      source = await c.convertToBlob({ type: "image/png" });
    }
    delete node.data;
    node.parts = await api.putBlob(id, source);
    node.mime = source.type;
    cache?.set(node.parts.join(), image);
  }
  return failed;
}

// without drops some nodes from a list and everything inside it.
const without = (nodes, drop) => nodes.filter((n) => {
  if (drop.has(n)) return false;
  if (n.children) n.children = without(n.children, drop);
  return true;
});

const note = (dropped) => { if (dropped.length) toast("Imported. Left out: " + dropped.join(", ")); };

// create saves a new drawing and returns its address.
export async function create(name, doc, pictures = [], folder = "") {
  const project = await api.create(name.slice(0, 200) || "Untitled");
  const failed = await storePictures(project.id, pictures);
  if (failed.size) doc.layers = without(doc.layers, failed);
  await api.update(project.id, { content: model.serialize(doc), blobs: model.imageParts(doc), revision: project.revision, ...(folder ? { folder } : {}) });
  return project.id;
}

export async function projectFromFile(file, folder) {
  const result = await read(file);
  const name = (file.name || "Pasted").replace(/\.[^.]+$/, "");
  let doc = result.doc;
  if (!doc) {
    doc = model.newDoc(Math.round(result.width * 1000) / 1000, Math.round(result.height * 1000) / 1000);
    doc.layers[0].children = result.nodes;
  }
  const id = await create(name, doc, result.pictures, folder);
  note(result.dropped);
  return id;
}

// place adds a file's content to the open drawing, centred on a point.
export async function place(ed, file, at) {
  const result = await read(file);
  const failed = await storePictures(ed.id, result.pictures, ed.images);
  const nodes = without(result.doc ? result.doc.layers.flatMap((l) => l.children) : result.nodes, failed);
  if (!nodes.length) throw new Error("There is nothing in that file to place");
  if (result.doc) {
    Object.assign(ed.doc.symbols, result.doc.symbols);
    Object.assign(ed.doc.patterns, result.doc.patterns);
  }
  const node = nodes.length === 1 ? nodes[0] : model.group(nodes, { name: (file.name || "Placed").slice(0, 80) });
  await text.load(model.leaves(node).filter((n) => n.type === "text"));
  const box = model.bounds(node, ed.doc, ed.env);
  const a = ed.doc.artboards[ed.artboard];
  const target = at || [a.x + a.w / 2, a.y + a.h / 2];
  model.transformNode(node, g.translation(target[0] - (box[0] + box[2]) / 2, target[1] - (box[1] + box[3]) / 2));
  ed.add(node);
  ed.commit("Place file");
  ed.setTool("select");
  ed.select([node.id]);
  note(result.dropped);
}

// ---- Clipboard ------------------------------------------------------------

const MARK = "vector-editor-objects:";
let held = null; // the last copy, for when the system clipboard is not usable

export function copy(ed) {
  const nodes = ed.selected();
  if (!nodes.length) return false;
  const symbols = {}, patterns = {};
  model.walk(nodes, (n) => {
    if (n.type === "use") symbols[n.symbol] = ed.doc.symbols[n.symbol];
  });
  model.eachPaint(nodes, (p) => { if (p.type === "pattern") patterns[p.pattern] = ed.doc.patterns[p.pattern]; });
  held = MARK + JSON.stringify({ from: ed.id, nodes, symbols, patterns });
  // The clipboard API needs a secure page; the copy is still kept here.
  navigator.clipboard?.writeText(held).catch(() => {});
  return true;
}

export function pasteHeld(ed, inPlace = false, source = held) {
  if (!source) return toast("Nothing has been copied");
  const data = model.sanitise(JSON.parse(source.slice(MARK.length)));
  const nodes = data.nodes.map((n) => model.clone(n));
  const pictures = [];
  model.walk(nodes, (n) => { if (n.type === "image") pictures.push(n); });
  if (pictures.some((n) => !n.parts?.every((h) => /^[0-9a-f]{64}$/.test(h)))) throw new Error("That copy is damaged");
  if (data.from !== ed.id && pictures.length) throw new Error("Pictures cannot be pasted between drawings. Place the file instead.");
  for (const key of ["symbols", "patterns"]) for (const [k, v] of Object.entries(data[key] || {})) if (v && !ed.doc[key][k]) ed.doc[key][k] = v;
  if (!inPlace) for (const n of nodes) model.transformNode(n, g.translation(10 / ed.zoom, 10 / ed.zoom));
  for (const n of nodes) ed.add(n);
  ed.commit("Paste");
  ed.select(nodes.map((n) => n.id));
}

export async function paste(ed, data) {
  const file = [...data.files].find((f) => f.type.startsWith("image/"));
  if (file) return place(ed, file);
  const value = data.getData("text/plain");
  if (value.startsWith(MARK)) return pasteHeld(ed, false, value);
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(value)) return place(ed, new File([value], "Pasted.svg", { type: "image/svg+xml" }));
  if (held && !value) return pasteHeld(ed);
  if (value.trim()) {
    const a = ed.doc.artboards[ed.artboard];
    const node = model.textNode(a.x + 20, a.y + 40, value.slice(0, 5000));
    ed.add(node);
    ed.commit("Paste text");
    ed.select([node.id]);
  } else pasteHeld(ed);
}

// ---- Writing --------------------------------------------------------------

// nodesFor lists what an export covers: everything, or the selection.
const opsFor = (ed, selectionOnly) => (selectionOnly
  ? ed.selected().flatMap((n) => ir.build(n, ed.env))
  : ed.doc.layers.flatMap((l) => ir.build(l, ed.env)));

export function rasterise(ed, box, scale, background, selectionOnly = false) {
  const w = Math.max(1, Math.round((box[2] - box[0]) * scale)), h = Math.max(1, Math.round((box[3] - box[1]) * scale));
  if (w > 16384 || h > 16384 || w * h > 60e6) throw new Error("That size is too large for the browser. Choose a smaller scale.");
  const c = el("canvas", { width: w, height: h });
  const ctx = c.getContext("2d");
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, w, h); }
  ctx.setTransform(w / (box[2] - box[0]), 0, 0, h / (box[3] - box[1]), (-box[0] * w) / (box[2] - box[0]), (-box[1] * h) / (box[3] - box[1]));
  draw(ctx, opsFor(ed, selectionOnly), { images: (n) => ed.images.get(n.parts.join()), k: w / (box[2] - box[0]), visible: box });
  return c;
}

const blobOf = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be made"))), type, quality));
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

const dataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(blob);
});

async function pictureData(ed) {
  const out = new Map(), nodes = [];
  model.walk(model.allRoots(ed.doc), (n) => { if (n.type === "image") nodes.push(n); });
  for (const n of nodes) out.set(n.parts.join(), await dataUrl(await api.getBlob(ed.id, n.parts, n.mime)));
  return out;
}

export async function svgOf(ed, box, options = {}) {
  const pictures = await pictureData(ed);
  return writeSvg(opsFor(ed, options.selection), [box[0], box[1], box[2] - box[0], box[3] - box[1]], {
    digits: options.digits ?? 3, background: options.background, title: options.title, imageData: (n) => pictures.get(n.parts.join()),
  });
}

async function pdfImage(ed, node) {
  const image = ed.images.get(node.parts.join());
  if (!image) return null;
  const c = el("canvas", { width: image.width, height: image.height });
  const ctx = c.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  const rgb = new Uint8Array(c.width * c.height * 3), alpha = new Uint8Array(c.width * c.height);
  let seeThrough = false;
  for (let i = 0; i < alpha.length; i++) {
    rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3);
    alpha[i] = data[i * 4 + 3];
    seeThrough ||= alpha[i] < 255;
  }
  return { width: c.width, height: c.height, rgb, alpha: seeThrough ? alpha : null };
}

export async function pdfOf(ed, boards, options = {}) {
  const pages = boards.map((a) => ({
    ops: opsFor(ed, options.selection), x: a.x, y: a.y, w: a.w, h: a.h,
    background: a.bg && a.bg !== "#ffffff" && !options.transparent ? a.bg : null,
    bleed: options.bleed ? ed.doc.bleed : 0, marks: options.marks,
  }));
  return writePdf(pages, { images: (n) => pdfImage(ed, n), deflate: typeof CompressionStream === "function" ? deflate : null, title: ed.name });
}

export async function projectFile(ed) {
  const pictures = await pictureData(ed);
  return JSON.stringify({ doc: JSON.parse(model.serialize(ed.doc)), pictures: Object.fromEntries(pictures) });
}

function dxfOf(ed, a, selectionOnly) {
  const list = [];
  const visit = (node, layer) => {
    if (node.hidden) return;
    if (node.type === "layer") node.children.forEach((c) => visit(c, node.name));
    else if (node.children && !node.bool) node.children.forEach((c) => visit(c, layer));
    else if (node.type !== "image") list.push({ layer, subs: g.transformSubs(ir.geometry(node, ed.env), g.translation(-a.x, -a.y)) });
  };
  (selectionOnly ? ed.selected() : ed.doc.layers).forEach((n) => visit(n, n.name || "0"));
  return writeDxf(list, a.h);
}

const safe = (name) => String(name).replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").trim().slice(0, 80) || "drawing";

// ---- Export dialogs -------------------------------------------------------

export function exportDialog(ed) {
  ed.finishText?.();
  const format = choose([["svg", "SVG"], ["svgmin", "SVG, smallest"], ["png", "PNG"], ["jpeg", "JPEG"], ["webp", "WebP"], ["pdf", "PDF (vector)"], ["dxf", "DXF"], ["vec", "Vector Editor file"]], ed.settings.exportFormat || "svg", () => update());
  const what = choose([["one", "This artboard"], ...(ed.doc.artboards.length > 1 ? [["all", "Every artboard"]] : []), ...(ed.sel.size ? [["selection", "Selection only"]] : [])], "one", () => update());
  const scales = el("input", { value: "1, 2", ariaLabel: "Scales" });
  const transparent = check("Transparent background", false);
  const bleed = check("Include the bleed", ed.doc.bleed > 0), marks = check("Trim marks", false);
  const scaleField = labelled("Scales (for example 1, 2, 3)", scales), pdfOptions = el("div", {}, bleed, marks, el("p", { className: "hint", textContent: "PDF leaves out shadows, glows and blurs." }));
  const update = () => {
    scaleField.hidden = !["png", "jpeg", "webp"].includes(format.value);
    pdfOptions.hidden = format.value !== "pdf";
    what.disabled = format.value === "vec";
  };
  update();
  dialog("Export", [labelled("Format", format), labelled("What", what), scaleField, transparent, pdfOptions], "Download", async () => {
    await ed.loadAssets();
    const kind = format.value, selection = what.value === "selection";
    ed.settings.exportFormat = kind;
    ed.saveSettings();
    if (kind === "vec") return download(safe(ed.name) + ".vec", await projectFile(ed), "application/json");
    let boards = what.value === "all" ? ed.doc.artboards : [ed.doc.artboards[ed.artboard]];
    if (selection) {
      const b = ed.selectionBox();
      boards = [{ name: "selection", x: b[0], y: b[1], w: Math.max(1, b[2] - b[0]), h: Math.max(1, b[3] - b[1]), bg: null }];
    }
    const background = (a) => (transparent.input.checked ? null : a.bg);
    const files = [];
    const base = (a) => (boards.length > 1 ? `${safe(ed.name)}-${safe(a.name)}` : safe(ed.name));
    if (kind === "pdf") {
      files.push({ name: safe(ed.name) + ".pdf", data: await pdfOf(ed, boards, { selection, bleed: bleed.input.checked, marks: marks.input.checked, transparent: transparent.input.checked }), type: "application/pdf" });
    } else {
      for (const a of boards) {
        const box = [a.x, a.y, a.x + a.w, a.y + a.h];
        if (kind === "svg" || kind === "svgmin") {
          const svg = await svgOf(ed, box, { selection, digits: kind === "svgmin" ? 2 : 4, title: kind === "svg" ? ed.name : "", background: background(a) && background(a) !== "#ffffff" ? background(a) : null });
          files.push({ name: base(a) + ".svg", data: new TextEncoder().encode(svg), type: "image/svg+xml" });
        } else if (kind === "dxf") {
          files.push({ name: base(a) + ".dxf", data: new TextEncoder().encode(dxfOf(ed, a, selection)), type: "application/dxf" });
        } else {
          const list = [...new Set(scales.value.split(/[,\s]+/).map(Number).filter((s) => s > 0 && s <= 32))].slice(0, 8);
          if (!list.length) throw new Error("Give at least one scale between 0 and 32");
          for (const s of list) {
            const c = rasterise(ed, box, s, background(a) || (kind === "jpeg" ? "#ffffff" : null), selection);
            files.push({ name: `${base(a)}${s === 1 ? "" : "@" + s + "x"}.${kind === "jpeg" ? "jpg" : kind}`, data: await bytesOf(await blobOf(c, "image/" + kind, 0.92)), type: "image/" + kind });
          }
        }
      }
    }
    if (files.length === 1) download(files[0].name, files[0].data, files[0].type);
    else download(safe(ed.name) + ".zip", gen.writeZip(files), "application/zip");
  });
}

// iconFiles renders an artboard at several sizes, centred in a square.
async function iconFiles(ed, a, sizes, name) {
  const side = Math.max(a.w, a.h);
  const box = [a.x - (side - a.w) / 2, a.y - (side - a.h) / 2, a.x + (side + a.w) / 2, a.y + (side + a.h) / 2];
  const bg = a.bg && a.bg !== "#ffffff" ? a.bg : null;
  const out = [];
  for (const size of sizes) out.push({ size, name: name(size), data: await bytesOf(await blobOf(rasterise(ed, box, size / side, bg), "image/png")) });
  return { files: out, svg: await svgOf(ed, box, { digits: 2, background: bg }) };
}

export function iconDialog(ed) {
  const sizes = el("input", { value: "16, 24, 32, 48, 64, 128, 256, 512" });
  const all = check("Every artboard", ed.doc.artboards.length > 1);
  const favicon = check("Favicon bundle (favicon.ico, icon.svg, app icons, manifest)", false);
  dialog("Export icons", [labelled("Sizes in pixels", sizes), all, favicon,
    el("p", { className: "hint", textContent: "A white artboard background is exported as transparent." })], "Download ZIP", async () => {
    await ed.loadAssets();
    const boards = all.input.checked ? ed.doc.artboards : [ed.doc.artboards[ed.artboard]];
    const list = [...new Set(sizes.value.split(/[,\s]+/).map(Number).filter((s) => Number.isInteger(s) && s >= 1 && s <= 2048))].slice(0, 20);
    const files = [];
    if (favicon.input.checked) {
      const a = ed.doc.artboards[ed.artboard];
      const made = await iconFiles(ed, a, [16, 32, 48, 180, 192, 512], (s) => s);
      const by = new Map(made.files.map((f) => [f.size, f.data]));
      files.push({ name: "favicon.ico", data: gen.writeIco([16, 32, 48].map((size) => ({ size, data: by.get(size) }))) });
      files.push({ name: "icon.svg", data: new TextEncoder().encode(made.svg) });
      files.push({ name: "apple-touch-icon.png", data: by.get(180) });
      files.push({ name: "icon-192.png", data: by.get(192) });
      files.push({ name: "icon-512.png", data: by.get(512) });
      files.push({ name: "site.webmanifest", data: new TextEncoder().encode(JSON.stringify({ icons: [192, 512].map((s) => ({ src: `/icon-${s}.png`, sizes: `${s}x${s}`, type: "image/png" })) }, null, 2) + "\n") });
      files.push({ name: "head.html", data: new TextEncoder().encode('<link rel="icon" href="/favicon.ico" sizes="32x32">\n<link rel="icon" href="/icon.svg" type="image/svg+xml">\n<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n<link rel="manifest" href="/site.webmanifest">\n') });
    } else {
      if (!list.length) throw new Error("Give at least one size from 1 to 2048");
      const used = new Set();
      for (const a of boards) {
        let folder = safe(a.name);
        while (used.has(folder)) folder += "-2";
        used.add(folder);
        const made = await iconFiles(ed, a, list, (s) => `${folder}/${folder}-${s}.png`);
        files.push(...made.files, { name: `${folder}/${folder}.svg`, data: new TextEncoder().encode(made.svg) });
      }
    }
    download(safe(ed.name) + "-icons.zip", gen.writeZip(files), "application/zip");
  });
}

// trace turns the selected picture into paths.
export function traceDialog(ed, node) {
  const image = ed.images.get(node.parts.join());
  if (!image) throw new Error("The picture has not loaded yet");
  const mode = choose([["bw", "Black and white"], ["colour", "Colour"]], "bw");
  const threshold = num(128, null, { min: 1, max: 255 }), colours = num(6, null, { min: 2, max: 32 }), detail = num(1.2, null, { min: 0.3, max: 8 }), speckle = num(8, null, { min: 0 });
  dialog("Trace picture", [labelled("Mode", mode), labelled("Threshold (black and white)", threshold), labelled("Colours", colours), labelled("Smoothness", detail), labelled("Ignore areas under (pixels)", speckle)], "Trace", async () => {
    const k = Math.min(1, 1200 / Math.max(image.width, image.height));
    const c = el("canvas", { width: Math.max(1, Math.round(image.width * k)), height: Math.max(1, Math.round(image.height * k)) });
    const ctx = c.getContext("2d");
    ctx.drawImage(image, 0, 0, c.width, c.height);
    const paths = gen.trace(ctx.getImageData(0, 0, c.width, c.height), { mode: mode.value, threshold: +threshold.value, colours: +colours.value, detail: +detail.value, speckle: +speckle.value });
    if (!paths.length) throw new Error("Nothing was found to trace. Try another threshold.");
    const group = model.group(paths, { name: "Traced" });
    model.transformNode(group, g.mul(node.m, g.scaling(node.w / c.width, node.h / c.height)));
    const found = model.find(ed.doc, node.id);
    found.list.splice(found.index + 1, 0, group);
    node.hidden = true;
    ed.commit("Trace picture");
    ed.select([group.id]);
  });
}
