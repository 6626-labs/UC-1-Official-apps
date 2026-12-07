// Row and column positions with sparse custom sizes: position lookups are
// binary searches, so a sheet of a million rows costs nothing to lay out.
import { MAXR, MAXC } from '../engine/core.js';

class Axis {
  constructor(count, def, sizeOf, custom) {
    this.count = count; this.def = def;
    // Sorted indexes with a non-default size and the running sum of
    // (size - default) up to and including each.
    const idx = [...custom].sort((a, b) => a - b);
    this.idx = Int32Array.from(idx);
    this.acc = new Float64Array(idx.length);
    let s = 0;
    for (let i = 0; i < idx.length; i++) { s += sizeOf(idx[i]) - def; this.acc[i] = s; }
    this.sizeOf = sizeOf;
  }
  // Number of custom indexes < i.
  rank(i) {
    let lo = 0, hi = this.idx.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.idx[m] < i) lo = m + 1; else hi = m; }
    return lo;
  }
  pos(i) {
    const k = this.rank(i);
    return i * this.def + (k ? this.acc[k - 1] : 0);
  }
  size(i) { return this.sizeOf(i); }
  // Index whose span contains position p.
  at(p) {
    if (p <= 0) return 0;
    let lo = 0, hi = this.count - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (this.pos(m) <= p) lo = m; else hi = m - 1;
    }
    // Skip hidden (zero-size) entries.
    while (lo < this.count - 1 && this.size(lo) === 0) lo++;
    return lo;
  }
}

const cache = new WeakMap();
export function layout(sheet) {
  let l = cache.get(sheet);
  if (l && l.v === sheet.layoutVersion && l.dw === sheet.defW && l.dh === sheet.defH) return l;
  const cols = new Set([...sheet.colW.keys(), ...sheet.hiddenCols]);
  const rows = new Set([...sheet.rowH.keys(), ...sheet.hiddenRows, ...sheet.filterRows]);
  l = {
    v: sheet.layoutVersion, dw: sheet.defW, dh: sheet.defH,
    cols: new Axis(MAXC, sheet.defW, (c) => sheet.colWidth(c), cols),
    rows: new Axis(MAXR, sheet.defH, (r) => sheet.rowHeight(r), rows),
  };
  cache.set(sheet, l);
  return l;
}
