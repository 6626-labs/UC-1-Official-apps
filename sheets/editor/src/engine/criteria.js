// Criteria for COUNTIF, SUMIFS, AVERAGEIFS, database functions and
// filters: "<>5", ">=2026-01-01", "app*", "", TRUE, 7.
import { isErr, XErr, Ref, ERR, parseNumberText, compare, errorFromCode } from './core.js';
import { wildcard, toArr } from './eval.js';

export function criteria(crit) {
  if (crit instanceof Ref) crit = null;
  if (crit === null || crit === undefined) {
    const f = (v) => v === null || v === '';
    f.matchesBlank = true;
    return f;
  }
  if (typeof crit === 'number') return (v) => v === crit || (typeof v === 'string' && parseNumberText(v)?.v === crit);
  if (typeof crit === 'boolean') return (v) => v === crit;
  if (isErr(crit)) return (v) => v === crit;
  const s = String(crit);
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(s);
  const op = m[1] || '=';
  const rest = m[2];
  let f;
  if (rest === '' && op === '=') { f = (v) => v === null || v === ''; f.matchesBlank = true; return f; }
  if (rest === '' && op === '<>') return (v) => v !== null && v !== '';
  const num = parseNumberText(rest);
  const err = errorFromCode(rest);
  const up = rest.toUpperCase();
  if (num) {
    const x = num.v;
    const cmp = (v) => {
      if (typeof v === 'number') return Math.sign(v - x);
      if (typeof v === 'string' && op === '=' ) { const p = parseNumberText(v); return p && p.v === x ? 0 : null; }
      return null;
    };
    f = opTest(op, cmp);
  } else if (up === 'TRUE' || up === 'FALSE') {
    const b = up === 'TRUE';
    f = opTest(op, (v) => (typeof v === 'boolean' ? (v === b ? 0 : v ? 1 : -1) : null));
  } else if (err) {
    f = opTest(op, (v) => (v === err ? 0 : null));
  } else if ((op === '=' || op === '<>') && /[*?~]/.test(rest)) {
    const re = wildcard(rest);
    f = op === '=' ? (v) => typeof v === 'string' && re.test(v) : (v) => !(typeof v === 'string' && re.test(v));
  } else {
    f = opTest(op, (v) => (typeof v === 'string' ? compare(v, rest) : null));
  }
  if (op === '<>') {
    const g = f;
    f = (v) => g(v);
    f.matchesBlank = true;
  }
  return f;
}

function opTest(op, cmp) {
  switch (op) {
    case '=': return (v) => cmp(v) === 0;
    case '<>': return (v) => cmp(v) !== 0;
    case '<': return (v) => { const c = cmp(v); return c !== null && c < 0; };
    case '>': return (v) => { const c = cmp(v); return c !== null && c > 0; };
    case '<=': return (v) => { const c = cmp(v); return c !== null && c <= 0; };
    case '>=': return (v) => { const c = cmp(v); return c !== null && c >= 0; };
  }
}

// Shared engine for *IFS functions: target (Ref or array) and pairs of
// (range, criterion). Calls f(value of target) for each matching position.
export function matchIfs(target, rest, ctx, f) {
  if (rest.length % 2) return ERR.VALUE;
  const pairs = [];
  for (let i = 0; i < rest.length; i += 2) {
    let crit = rest[i + 1];
    if (crit instanceof Ref) crit = ctx.book.cellValue(crit.sheet, crit.r1, crit.c1, ctx);
    pairs.push([rest[i], criteria(crit)]);
  }
  const dims = (x) => (x instanceof Ref ? [x.rows, x.cols] : x && x.rows ? [x.rows, x.cols] : [1, 1]);
  const [R, C] = dims(target ?? rest[0]);
  for (const [rg] of pairs) { const [r, c] = dims(rg); if (r !== R || c !== C) return ERR.VALUE; }
  // Walk the stored cells of the first range when blanks cannot match, so
  // whole-column criteria stay fast.
  const get = (x, i, j) => {
    if (x instanceof Ref) return ctx.book.cellValue(x.sheet, x.r1 + i, x.c1 + j, ctx);
    return x.get ? x.get(i, j) : x;
  };
  const [first, test0] = pairs[0];
  const check = (i, j) => {
    for (let k = 1; k < pairs.length; k++) if (!pairs[k][1](get(pairs[k][0], i, j))) return;
    f(target === null ? null : get(target, i, j), i, j);
  };
  if (first instanceof Ref && !test0.matchesBlank) {
    ctx.book.forEachCell(first.sheet, first.r1, first.c1, first.r2, first.c2, ctx, (v, r, c) => { if (test0(v)) check(r - first.r1, c - first.c1); });
    return null;
  }
  let maxR = R;
  if (first instanceof Ref) maxR = Math.min(R, first.sheet.usedSize().rows - first.r1);
  const fa = first instanceof Ref ? null : toArr(first, ctx);
  for (let i = 0; i < maxR; i++) for (let j = 0; j < C; j++) {
    const v = fa ? fa.get(i, j) : ctx.book.cellValue(first.sheet, first.r1 + i, first.c1 + j, ctx);
    if (test0(v)) check(i, j);
  }
  return null;
}
