// Pixel operations on RGBA cels. A cel is a Uint8ClampedArray of width*height*4
// bytes, row by row, top left first. Nothing here touches the page, so the
// same code runs in the browser and in the Node tests.

export function newCel(w, h) {
  return new Uint8ClampedArray(w * h * 4);
}

export function cloneCel(cel) {
  return new Uint8ClampedArray(cel);
}

export function hexToRgba(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

export function rgbaToHex(px) {
  const h = (v) => v.toString(16).padStart(2, '0');
  return '#' + h(px[0]) + h(px[1]) + h(px[2]);
}

export const CLEAR = [0, 0, 0, 0];

function put(cel, w, h, x, y, px) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const i = (y * w + x) * 4;
  cel[i] = px[0];
  cel[i + 1] = px[1];
  cel[i + 2] = px[2];
  cel[i + 3] = px[3];
}

export function pixelAt(cel, w, x, y) {
  const i = (y * w + x) * 4;
  return [cel[i], cel[i + 1], cel[i + 2], cel[i + 3]];
}

// Bresenham line, both ends included.
export function linePoints(x0, y0, x1, y1) {
  const pts = [];
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0, y = y0;
  for (;;) {
    pts.push([x, y]);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return pts;
}

export function drawLine(cel, w, h, x0, y0, x1, y1, px) {
  for (const [x, y] of linePoints(x0, y0, x1, y1)) put(cel, w, h, x, y, px);
}

export function drawRect(cel, w, h, x0, y0, x1, y1, px) {
  const [a, b] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [c, d] = [Math.min(y0, y1), Math.max(y0, y1)];
  for (let x = a; x <= b; x++) { put(cel, w, h, x, c, px); put(cel, w, h, x, d, px); }
  for (let y = c; y <= d; y++) { put(cel, w, h, a, y, px); put(cel, w, h, b, y, px); }
}

// Outline of the ellipse inscribed in the box (x0,y0)-(x1,y1). Points come
// from both rows and columns so the outline has no gaps.
export function ellipsePoints(x0, y0, x1, y1) {
  const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
  const ya = Math.min(y0, y1), yb = Math.max(y0, y1);
  const pts = new Map();
  const add = (x, y) => pts.set(x + ',' + y, [x, y]);
  const cx = (xa + xb) / 2, cy = (ya + yb) / 2;
  const rx = (xb - xa) / 2, ry = (yb - ya) / 2;
  for (let y = ya; y <= yb; y++) {
    const dy = ry === 0 ? 0 : (y - cy) / ry;
    const d = Math.sqrt(Math.max(0, 1 - dy * dy)) * rx;
    add(Math.round(cx - d), y);
    add(Math.round(cx + d), y);
  }
  for (let x = xa; x <= xb; x++) {
    const dx = rx === 0 ? 0 : (x - cx) / rx;
    const d = Math.sqrt(Math.max(0, 1 - dx * dx)) * ry;
    add(x, Math.round(cy - d));
    add(x, Math.round(cy + d));
  }
  return [...pts.values()];
}

export function drawEllipse(cel, w, h, x0, y0, x1, y1, px) {
  for (const [x, y] of ellipsePoints(x0, y0, x1, y1)) put(cel, w, h, x, y, px);
}

// Flood fill of the contiguous area that has the same colour as (x, y).
export function floodFill(cel, w, h, x, y, px) {
  if (x < 0 || y < 0 || x >= w || y >= h) return 0;
  const target = pixelAt(cel, w, x, y);
  if (target.every((v, i) => v === px[i])) return 0;
  const seen = new Uint8Array(w * h);
  const stack = [[x, y]];
  let n = 0;
  while (stack.length) {
    const [cx, cy] = stack.pop();
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
    const k = cy * w + cx;
    if (seen[k]) continue;
    seen[k] = 1;
    const i = k * 4;
    if (cel[i] !== target[0] || cel[i + 1] !== target[1] || cel[i + 2] !== target[2] || cel[i + 3] !== target[3]) continue;
    cel[i] = px[0]; cel[i + 1] = px[1]; cel[i + 2] = px[2]; cel[i + 3] = px[3];
    n++;
    stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
  }
  return n;
}

// A rectangle {x, y, w, h} clipped to the cel. Returns null when empty.
export function clipRect(r, w, h) {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y);
  const x1 = Math.min(w, r.x + r.w), y1 = Math.min(h, r.y + r.h);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function normRect(x0, y0, x1, y1) {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0) + 1, h: Math.abs(y1 - y0) + 1 };
}

export function copyRect(cel, w, r) {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let row = 0; row < r.h; row++) {
    const src = ((r.y + row) * w + r.x) * 4;
    out.set(cel.subarray(src, src + r.w * 4), row * r.w * 4);
  }
  return out;
}

export function clearRect(cel, w, r) {
  for (let row = 0; row < r.h; row++) {
    const at = ((r.y + row) * w + r.x) * 4;
    cel.fill(0, at, at + r.w * 4);
  }
}

// Paste a block of pixels with its top left at (x, y); transparent pixels are
// skipped so a moved selection leaves nothing behind unless it is cleared.
export function pasteBlock(cel, w, h, block, bw, bh, x, y) {
  for (let row = 0; row < bh; row++) {
    for (let col = 0; col < bw; col++) {
      const si = (row * bw + col) * 4;
      if (block[si + 3] === 0) continue;
      put(cel, w, h, x + col, y + row, [block[si], block[si + 1], block[si + 2], block[si + 3]]);
    }
  }
}

// Stack the visible layers of one frame, bottom layer first, with normal
// "over" blending. cels are ordered like the layers.
export function composite(cels, layers, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let l = 0; l < cels.length; l++) {
    if (layers[l] && !layers[l].visible) continue;
    const src = cels[l];
    for (let i = 0; i < out.length; i += 4) {
      const a = src[i + 3];
      if (a === 0) continue;
      if (a === 255 || out[i + 3] === 0) {
        out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2]; out[i + 3] = a;
        continue;
      }
      const ba = out[i + 3] / 255, fa = a / 255, oa = fa + ba * (1 - fa);
      for (let c = 0; c < 3; c++) {
        out[i + c] = Math.round((src[i + c] * fa + out[i + c] * ba * (1 - fa)) / oa);
      }
      out[i + 3] = Math.round(oa * 255);
    }
  }
  return out;
}

// Nearest-neighbour enlargement by an integer factor.
export function scaleRgba(src, w, h, s) {
  if (s === 1) return new Uint8ClampedArray(src);
  const W = w * s;
  const out = new Uint8ClampedArray(W * h * s * 4);
  for (let y = 0; y < h * s; y++) {
    for (let x = 0; x < W; x++) {
      const si = (Math.floor(y / s) * w + Math.floor(x / s)) * 4;
      const di = (y * W + x) * 4;
      out[di] = src[si]; out[di + 1] = src[si + 1]; out[di + 2] = src[si + 2]; out[di + 3] = src[si + 3];
    }
  }
  return out;
}

// Base64 of raw bytes and back, in browsers and in Node.
export function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function fromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8ClampedArray(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Lay an RGBA image over a solid colour (or leave it as it is for null), so
// formats without good transparency get the background the user picked.
export function flatten(rgba, bg) {
  if (!bg) return rgba;
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    out[i] = Math.round(rgba[i] * a + bg[0] * (1 - a));
    out[i + 1] = Math.round(rgba[i + 1] * a + bg[1] * (1 - a));
    out[i + 2] = Math.round(rgba[i + 2] * a + bg[2] * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}
