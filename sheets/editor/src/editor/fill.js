// Fill handle series: numbers (linear trend), dates, times, weekdays,
// months, text with numbers, custom lists; formulas move like copies.
import { shiftFormula } from '../engine/parser.js';
import { isDateFormat } from '../engine/numfmt.js';

const LISTS = [
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  ['Q1', 'Q2', 'Q3', 'Q4'],
];

function listOf(s) {
  if (typeof s !== 'string') return null;
  const t = s.trim().toLowerCase();
  for (const l of LISTS) { const i = l.findIndex((x) => x.toLowerCase() === t); if (i >= 0) return { l, i, upper: s === s.toUpperCase(), lower: s === s.toLowerCase() }; }
  return null;
}
function caseAs(word, ref) { return ref.upper ? word.toUpperCase() : ref.lower ? word.toLowerCase() : word; }

// src: array of cell snapshots {v, f, s, n} in fill direction order (may contain null).
// Returns a function k -> snapshot for the k-th new cell (k >= 0, counted from
// the end of the source; negative direction handled by the caller).
export function series(src, book, copyOnly, back = false) {
  const n = src.length;
  const cells = src.map((x) => x || null);
  const vals = cells.map((x) => (x && x.f == null ? x.v : undefined));
  const style = (k) => cells[((k % n) + n) % n];
  if (!copyOnly && n && cells.every((x) => x && x.f == null && typeof x.v === 'number')) {
    const nums = vals;
    let step;
    if (n === 1) {
      const fmt = book.style(cells[0].s).nf;
      step = isDateFormat(fmt) ? 1 : 0;
      if (step === 0) return (k, dist) => ({ ...cells[0] });
    } else {
      // Least-squares line, like Excel's linear trend.
      const mx = (n - 1) / 2, my = nums.reduce((a, b) => a + b, 0) / n;
      let sxy = 0, sxx = 0;
      nums.forEach((y, i) => { sxy += (i - mx) * (y - my); sxx += (i - mx) ** 2; });
      step = sxy / sxx;
      const a = my - step * mx;
      return (k, dist) => ({ ...style(k), v: round(a + step * (back ? -dist : n - 1 + dist)) });
    }
    return (k, dist) => ({ ...style(k), v: round(nums[back ? 0 : n - 1] + step * (back ? -dist : dist)) });
  }
  if (!copyOnly && n && cells.every((x) => x && x.f == null && typeof x.v === 'string')) {
    const lists = vals.map(listOf);
    if (lists.every((l) => l && l.l === lists[0].l)) {
      const len = lists[0].l.length;
      const step = n > 1 ? ((lists[n - 1].i - lists[n - 2].i) % len + len) % len || 1 : 1;
      const base = back ? lists[0] : lists[n - 1];
      return (k, dist) => ({ ...style(k), v: caseAs(base.l[(((base.i + (back ? -step : step) * dist) % len) + len) % len], base) });
    }
    const m = vals.map((v) => /^(.*?)(\d+)(\D*)$/.exec(v));
    if (m.every((x) => x && x[1] === m[0][1] && x[3] === m[0][3])) {
      const nums = m.map((x) => +x[2]);
      const step = n > 1 ? nums[n - 1] - nums[n - 2] : 1;
      const width = m[n - 1][2].length;
      const base = back ? nums[0] : nums[n - 1];
      return (k, dist) => {
        let v = base + (back ? -step : step) * dist;
        if (v < 0) v = Math.abs(v);
        const s = String(v).padStart(m[0][2].startsWith('0') ? width : 0, '0');
        return { ...style(k), v: m[0][1] + s + m[0][3] };
      };
    }
  }
  // Copy the pattern; formulas move by their distance.
  return (k, dist, dr, dc) => {
    const x = style(k);
    if (!x) return null;
    if (x.f != null) return { ...x, f: shiftFormula(x.f, dr, dc) };
    return { ...x };
  };
}
function round(v) { return parseFloat(v.toPrecision(15)); }
