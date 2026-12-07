// Data validation rules: lists, whole and decimal numbers, dates, times,
// text length and custom formulas.
import { parse, shiftFormula } from '../engine/parser.js';
import { evaluate, toArr } from '../engine/eval.js';
import { toStr, toBool, isErr, compare, parseNumberText, Ref } from '../engine/core.js';

function evalText(ed, sheet, text, r, c, g) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (!t.startsWith('=')) { const n = parseNumberText(t); return n ? n.v : t; }
  try {
    const f = g ? shiftFormula(t.slice(1), r - g.r1, c - g.c1) : t.slice(1);
    return evaluate(parse(f), { book: ed.book, sheet, r, c, needs: [], locals: null });
  } catch { return null; }
}

export function listItems(ed, dv) {
  const src = String(dv.list || '').trim();
  if (src.startsWith('=')) {
    try {
      const sheet = ed.book.sheetById(dv.sheetId) || ed.sheet;
      const ast = parse(src.slice(1));
      const ctx = { book: ed.book, sheet, r: 0, c: 0, needs: [], locals: null };
      const v = evaluate(ast, ctx);
      const a = toArr(v, ctx);
      const out = [];
      for (const x of a.data) if (x !== null && x !== '' && !isErr(x)) { const s = toStr(x); if (!out.includes(s)) out.push(s); }
      return out;
    } catch { return []; }
  }
  return src.split(/\s*,\s*/).filter(Boolean);
}

export function validate(ed, dv, v, sheet, r, c) {
  if (v === null || v === '') return dv.allowBlank !== false;
  const g = dv.ranges.find((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
  const a = evalText(ed, sheet, dv.a, r, c, g), b = evalText(ed, sheet, dv.b, r, c, g);
  const cmp = (x) => {
    switch (dv.op || 'between') {
      case 'between': return compare(x, a) >= 0 && compare(x, b) <= 0;
      case 'notBetween': return compare(x, a) < 0 || compare(x, b) > 0;
      case 'eq': return compare(x, a) === 0;
      case 'ne': return compare(x, a) !== 0;
      case 'gt': return compare(x, a) > 0;
      case 'lt': return compare(x, a) < 0;
      case 'ge': return compare(x, a) >= 0;
      case 'le': return compare(x, a) <= 0;
    }
    return true;
  };
  switch (dv.type) {
    case 'list': { const items = listItems(ed, dv).map((s) => s.toLowerCase()); return items.includes(toStr(v).toLowerCase()); }
    case 'whole': return typeof v === 'number' && Number.isInteger(v) && cmp(v);
    case 'decimal': return typeof v === 'number' && cmp(v);
    case 'date': return typeof v === 'number' && cmp(Math.floor(v));
    case 'time': return typeof v === 'number' && cmp(v % 1);
    case 'length': return cmp(toStr(v).length);
    case 'custom': { const x = evalText(ed, sheet, dv.formula, r, c, g); return toBool(x) === true; }
  }
  return true;
}
