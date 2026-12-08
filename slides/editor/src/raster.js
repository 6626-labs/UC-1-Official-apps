// Rasterises a slide: its DOM goes into an SVG <foreignObject> with the
// slide CSS and every picture inlined as a data URL, and the SVG is drawn
// on a canvas. Used for library thumbnails, PNG export and .pptx images.
import { renderSlide, SLIDE_CSS } from "./render.js";

const dataUrls = new Map(); // blob URL -> data URL

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function inline(url) {
  if (!url || url.startsWith("data:")) return url;
  if (dataUrls.has(url)) return dataUrls.get(url);
  const d = await blobToDataURL(await (await fetch(url)).blob());
  if (dataUrls.size > 200) dataUrls.clear();
  dataUrls.set(url, d);
  return d;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("The picture could not be drawn."));
    img.src = src;
  });
}

// slideCanvas draws a slide at width px (height follows the slide ratio).
export async function slideCanvas(deck, slide, media, width) {
  const { w, h } = deck.size;
  const names = new Set();
  const el = renderSlide(deck, slide, { mode: "thumb", media: (n, v) => (v ? "" : (names.add(n), media.url(n))) });
  await media.ready(names);
  // Render again now that every picture has a URL.
  const el2 = renderSlide(deck, slide, { mode: "thumb", media: (n, v) => (v ? "" : media.url(n)) });
  void el;
  for (const img of el2.querySelectorAll("img")) img.setAttribute("src", await inline(img.getAttribute("src")));
  for (const d of el2.querySelectorAll("[style*='url(']")) {
    const s = d.getAttribute("style");
    const m = s.match(/url\("([^"]+)"\)/);
    if (m) d.setAttribute("style", s.replace(m[1], await inline(m[1])));
  }
  el2.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const xhtml = new XMLSerializer().serializeToString(el2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><foreignObject x="0" y="0" width="${w}" height="${h}"><div xmlns="http://www.w3.org/1999/xhtml"><style>${SLIDE_CSS}</style>${xhtml}</div></foreignObject></svg>`;
  const img = await loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  const scale = width / w;
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

export function canvasBlob(c, type = "image/png", q = 0.85) {
  return new Promise((resolve, reject) => {
    try {
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("The browser could not make the picture."))), type, q);
    } catch (e) {
      reject(e);
    }
  });
}

// svgToPng draws SVG markup (an icon, an SVG picture) as a PNG data URL.
export async function svgToPng(svg, w, h) {
  const img = await loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  const c = document.createElement("canvas");
  const k = Math.min(4, Math.max(1, 1200 / Math.max(w, h)));
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/png").replace(/^data:/, "");
}

export async function imageSize(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    return { w: img.naturalWidth || 800, h: img.naturalHeight || 600 };
  } finally {
    URL.revokeObjectURL(url);
  }
}
