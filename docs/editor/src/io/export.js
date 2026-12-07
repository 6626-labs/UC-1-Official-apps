// Export orchestration in the browser (lazily loaded): fetch the pictures
// from the UC-1, run a converter, hand the file to the browser.
import { zipSync, strToU8 } from "fflate";
import { api } from "../api.js";
import { download, safeFileName, toast } from "../ui.js";
import { toText, toMarkdown, toHTML } from "./formats.js";

async function loadImage(docId, src) {
  const res = await fetch(api.imageURL(docId, src));
  if (!res.ok) return null;
  return res.blob();
}

async function bitmapSize(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const s = { w: bmp.width, h: bmp.height, bmp };
    return s;
  } catch {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { resolve({ w: img.naturalWidth || 300, h: img.naturalHeight || 200, img }); URL.revokeObjectURL(url); };
      img.onerror = () => { resolve({ w: 0, h: 0 }); URL.revokeObjectURL(url); };
      img.src = url;
    });
  }
}

// docxImage returns bytes Word accepts: PNG, JPEG and GIF as they are,
// anything else (WebP, SVG) redrawn as PNG.
async function docxImage(docId, src) {
  const blob = await loadImage(docId, src);
  if (!blob) return null;
  const size = await bitmapSize(blob);
  const type = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp" }[blob.type];
  if (type) return { data: new Uint8Array(await blob.arrayBuffer()), type, w: size.w, h: size.h };
  const w = size.w || 600, hh = size.h || 400;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = hh;
  const ctx = canvas.getContext("2d");
  if (size.bmp) ctx.drawImage(size.bmp, 0, 0);
  else if (size.img) ctx.drawImage(size.img, 0, 0, w, hh);
  const png = await new Promise((r) => canvas.toBlob(r, "image/png"));
  return png ? { data: new Uint8Array(await png.arrayBuffer()), type: "png", w, h: hh } : null;
}

function imageSrcs(env) {
  const out = new Set();
  const walk = (n) => { if (n.type === "image" && n.attrs && n.attrs.src) out.add(n.attrs.src); (n.content || []).forEach(walk); };
  walk(env.content);
  return [...out];
}

const dataURL = (blob) => new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(blob); });

export async function downloadEnvelope(env, docId, title, fmt, layout) {
  const name = safeFileName(title);
  if (fmt === "docx") {
    toast("Making the Word document…");
    const { toDocx } = await import("./docx-export.js");
    const bytes = await toDocx({ ...env, __title: title }, (src) => docxImage(docId, src), layout);
    download(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), name + ".docx");
    return;
  }
  if (fmt === "txt") {
    download(new Blob([toText(env)], { type: "text/plain;charset=utf-8" }), name + ".txt");
    return;
  }
  if (fmt === "html") {
    const map = new Map();
    for (const src of imageSrcs(env)) { const b = await loadImage(docId, src); if (b) map.set(src, await dataURL(b)); }
    download(new Blob([toHTML(env, title, (s) => map.get(s) || "")], { type: "text/html;charset=utf-8" }), name + ".html");
    return;
  }
  if (fmt === "md") {
    const srcs = imageSrcs(env);
    if (!srcs.length) {
      download(new Blob([toMarkdown(env)], { type: "text/markdown;charset=utf-8" }), name + ".md");
      return;
    }
    // With pictures: a .zip holding the Markdown and an images folder.
    const files = {};
    const names = new Map();
    for (const src of srcs) {
      const b = await loadImage(docId, src);
      if (!b) continue;
      const fname = "images/" + src.split("/").pop();
      names.set(src, fname);
      files[fname] = new Uint8Array(await b.arrayBuffer());
    }
    files[name + ".md"] = strToU8(toMarkdown(env, (s) => names.get(s) || s));
    download(new Blob([zipSync(files, { level: 6 })], { type: "application/zip" }), name + ".zip");
  }
}
