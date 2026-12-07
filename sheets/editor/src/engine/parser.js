// Formula tokenizer, parser and reference rewriting. Formulas are kept as
// text (without the leading "="); structural edits rewrite the reference
// tokens in place so a person's spacing and casing survive.

import { MAXR, MAXC, colIndex, colName, quoteSheet, errorFromCode } from './core.js';

const ERRORS = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#SPILL!', '#CALC!', '#GETTING_DATA', '#CIRC!'];
const SHEET_Q = /'((?:[^']|'')+)'!/y;
const SHEET_U = /([A-Za-z_À-￿][\w.À-￿]*)!/y;
const CELL = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/y;
const COLR = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y;
const ROWR = /(\$?)(\d{1,7}):(\$?)(\d{1,7})/y;
const NUM = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const IDENT = /[A-Za-z_\\À-￿][\w.À-￿]*/y;
const TAIL = /[\w.(À-￿]/;

function match(re, s, i) { re.lastIndex = i; return re.exec(s); }

function cellOk(col, row) {
  const c = colIndex(col.toUpperCase()), r = +row - 1;
  return c >= 0 && c < MAXC && r >= 0 && r < MAXR ? { r, c } : null;
}

// Reads a reference (with optional sheet) at i. Returns a token or null.
function readRef(s, i) {
  let sheet = null, j = i, m;
  if ((m = match(SHEET_Q, s, i))) { sheet = m[1].replace(/''/g, "'"); j = i + m[0].length; }
  else if ((m = match(SHEET_U, s, i))) { sheet = m[1]; j = i + m[0].length; }
  if (sheet !== null && s.startsWith('#REF!', j)) return { type: 'err', text: s.slice(i, j + 5), v: '#REF!', start: i, end: j + 5 };
  const after = (k) => k < s.length && TAIL.test(s[k]);
  // A1:B2 or A1
  if ((m = match(CELL, s, j))) {
    const a = cellOk(m[2], m[4]);
    let k = j + m[0].length;
    if (a && s[k] === ':') {
      const m2 = match(CELL, s, k + 1);
      const b = m2 && cellOk(m2[2], m2[4]);
      if (b && !after(k + 1 + m2[0].length)) {
        const end = k + 1 + m2[0].length;
        return { type: 'ref', start: i, end, text: s.slice(i, end), sheet, kind: 'range', r1: a.r, c1: a.c, r2: b.r, c2: b.c, ar1: !!m[3], ac1: !!m[1], ar2: !!m2[3], ac2: !!m2[1] };
      }
    }
    if (a && !after(k) && s[k] !== ':') return { type: 'ref', start: i, end: k, text: s.slice(i, k), sheet, kind: 'cell', r1: a.r, c1: a.c, r2: a.r, c2: a.c, ar1: !!m[3], ac1: !!m[1], ar2: !!m[3], ac2: !!m[1] };
    if (a && !after(k) && s[k] === ':') return { type: 'ref', start: i, end: k, text: s.slice(i, k), sheet, kind: 'cell', r1: a.r, c1: a.c, r2: a.r, c2: a.c, ar1: !!m[3], ac1: !!m[1], ar2: !!m[3], ac2: !!m[1] };
  }
  if ((m = match(COLR, s, j)) && !after(j + m[0].length)) {
    const c1 = colIndex(m[2].toUpperCase()), c2 = colIndex(m[4].toUpperCase());
    if (c1 < MAXC && c2 < MAXC) {
      const end = j + m[0].length;
      return { type: 'ref', start: i, end, text: s.slice(i, end), sheet, kind: 'cols', r1: 0, c1, r2: MAXR - 1, c2, ar1: true, ac1: !!m[1], ar2: true, ac2: !!m[3] };
    }
  }
  if ((m = match(ROWR, s, j)) && !after(j + m[0].length)) {
    const r1 = +m[2] - 1, r2 = +m[4] - 1;
    if (r1 >= 0 && r2 >= 0 && r1 < MAXR && r2 < MAXR) {
      const end = j + m[0].length;
      return { type: 'ref', start: i, end, text: s.slice(i, end), sheet, kind: 'rows', r1, c1: 0, r2, c2: MAXC - 1, ar1: !!m[1], ac1: true, ar2: !!m[3], ac2: true };
    }
  }
  if (sheet !== null && (m = match(IDENT, s, j))) {
    // Sheet-scoped name: Sheet1!Total
    const end = j + m[0].length;
    return { type: 'name', start: i, end, text: s.slice(i, end), name: m[0], sheet };
  }
  return null;
}

// Tokenizes formula text (without "="). Never throws: unknown characters
// become 'bad' tokens so the editor can still colour what it understands.
export function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      out.push({ type: 'ws', text: s.slice(i, j), start: i, end: j });
      i = j; continue;
    }
    if (ch === '"') {
      let j = i + 1, v = '', closed = false;
      while (j < s.length) {
        if (s[j] === '"') { if (s[j + 1] === '"') { v += '"'; j += 2; continue; } closed = true; j++; break; }
        v += s[j++];
      }
      out.push({ type: 'str', v, text: s.slice(i, j), start: i, end: j, open: !closed });
      i = j; continue;
    }
    if (ch === '#') {
      const e = ERRORS.find((x) => s.slice(i, i + x.length).toUpperCase() === x);
      if (e) { out.push({ type: 'err', v: e, text: s.slice(i, i + e.length), start: i, end: i + e.length }); i += e.length; continue; }
    }
    if (ch === "'" || /[A-Za-z_$À-￿\d]/.test(ch)) {
      const r = readRef(s, i);
      if (r) { out.push(r); i = r.end; continue; }
    }
    if (/[\d.]/.test(ch)) {
      const m = match(NUM, s, i);
      if (m) { out.push({ type: 'num', v: parseFloat(m[0]), text: m[0], start: i, end: i + m[0].length }); i += m[0].length; continue; }
    }
    if (/[A-Za-z_\\À-￿]/.test(ch)) {
      const m = match(IDENT, s, i);
      const end = i + m[0].length;
      const word = m[0];
      if (s[end] === '(') out.push({ type: 'func', name: word.toUpperCase().replace(/^_XLFN\.(_XLWS\.)?|^_XLWS\./, ''), text: word, start: i, end });
      else if (/^(TRUE|FALSE)$/i.test(word)) out.push({ type: 'bool', v: word.toUpperCase() === 'TRUE', text: word, start: i, end });
      else out.push({ type: 'name', name: word, sheet: null, text: word, start: i, end });
      i = end; continue;
    }
    const two = s.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') { out.push({ type: 'op', v: two, text: two, start: i, end: i + 2 }); i += 2; continue; }
    if ('+-*/^&=<>%:@'.includes(ch)) { out.push({ type: 'op', v: ch, text: ch, start: i, end: i + 1 }); i++; continue; }
    const simple = { '(': 'lp', ')': 'rp', ',': 'comma', ';': 'semi', '{': 'lb', '}': 'rb' }[ch];
    out.push({ type: simple || 'bad', text: ch, start: i, end: i + 1 });
    i++;
  }
  return out;
}

export class ParseError extends Error {}

// Parses formula text into an AST. Throws ParseError.
export function parse(text) {
  const toks = tokenize(text).filter((t) => t.type !== 'ws');
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => toks[p] && toks[p].type === 'op' && toks[p].v === v;
  const fail = (msg) => { throw new ParseError(msg || 'There is a problem with this formula.'); };

  function expr() { return comparison(); }
  function comparison() {
    let a = concat();
    while (peek() && peek().type === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
      const op = toks[p++].v; a = { t: 'bin', op, a, b: concat() };
    }
    return a;
  }
  function concat() {
    let a = additive();
    while (isOp('&')) { p++; a = { t: 'bin', op: '&', a, b: additive() }; }
    return a;
  }
  function additive() {
    let a = mult();
    while (isOp('+') || isOp('-')) { const op = toks[p++].v; a = { t: 'bin', op, a, b: mult() }; }
    return a;
  }
  function mult() {
    let a = power();
    while (isOp('*') || isOp('/')) { const op = toks[p++].v; a = { t: 'bin', op, a, b: power() }; }
    return a;
  }
  function power() {
    let a = percent();
    while (isOp('^')) { p++; a = { t: 'bin', op: '^', a, b: percent() }; }
    return a;
  }
  function percent() {
    let a = unary();
    while (isOp('%')) { p++; a = { t: 'pct', a }; }
    return a;
  }
  function unary() {
    if (isOp('-')) { p++; return { t: 'neg', a: unary() }; }
    if (isOp('+')) { p++; return unary(); }
    if (isOp('@')) { p++; return { t: 'at', a: unary() }; }
    return range();
  }
  function range() {
    let a = primary();
    while (isOp(':')) { p++; a = { t: 'bin', op: ':', a, b: primary() }; }
    return a;
  }
  function primary() {
    const t = toks[p++];
    if (!t) fail('The formula ends too early.');
    switch (t.type) {
      case 'num': return { t: 'num', v: t.v };
      case 'str': if (t.open) fail('A text value is missing its closing quote.'); return { t: 'str', v: t.v };
      case 'bool': return { t: 'bool', v: t.v };
      case 'err': return { t: 'err', v: t.v };
      case 'ref': return { t: 'ref', ref: t };
      case 'name': return { t: 'name', name: t.name, sheet: t.sheet };
      case 'func': {
        p++; // (
        const args = [];
        if (peek() && peek().type === 'rp') { p++; return { t: 'fn', name: t.name, args }; }
        for (;;) {
          if (peek() && (peek().type === 'comma' || peek().type === 'rp')) args.push({ t: 'empty' });
          else args.push(expr());
          const n = toks[p++];
          if (!n) fail('A closing parenthesis is missing.');
          if (n.type === 'rp') break;
          if (n.type !== 'comma') fail('Something is missing between the function arguments.');
        }
        return { t: 'fn', name: t.name, args };
      }
      case 'lp': {
        const e = expr();
        if (!toks[p] || toks[p].type !== 'rp') fail('A closing parenthesis is missing.');
        p++;
        return { t: 'paren', a: e };
      }
      case 'lb': {
        const rows = [[]];
        for (;;) {
          let neg = false;
          if (isOp('-')) { p++; neg = true; }
          const v = toks[p++];
          if (!v || !['num', 'str', 'bool', 'err'].includes(v.type)) fail('Arrays can only hold numbers, text, TRUE/FALSE or errors.');
          rows[rows.length - 1].push(v.type === 'num' ? (neg ? -v.v : v.v) : v.type === 'err' ? errorFromCode(v.v) : v.v);
          const n = toks[p++];
          if (!n) fail('An array is missing its closing brace.');
          if (n.type === 'rb') break;
          if (n.type === 'semi') rows.push([]);
          else if (n.type !== 'comma') fail('Separate array items with commas and rows with semicolons.');
        }
        return { t: 'arr', rows };
      }
      default: fail(t.type === 'rp' ? 'There is an extra closing parenthesis.' : `“${t.text}” is not expected here.`);
    }
  }
  const ast = expr();
  if (p < toks.length) fail(toks[p].type === 'rp' ? 'There is an extra closing parenthesis.' : `“${toks[p].text}” is not expected here.`);
  return ast;
}

// ---- reference text ----------------------------------------------------------

export function formatRef(ref, withSheet = true) {
  const sh = withSheet && ref.sheet != null ? quoteSheet(ref.sheet) + '!' : '';
  const c = (abs, i) => (abs ? '$' : '') + colName(i);
  const r = (abs, i) => (abs ? '$' : '') + (i + 1);
  switch (ref.kind) {
    case 'cols': return sh + c(ref.ac1, ref.c1) + ':' + c(ref.ac2, ref.c2);
    case 'rows': return sh + r(ref.ar1, ref.r1) + ':' + r(ref.ar2, ref.r2);
    case 'cell': return sh + c(ref.ac1, ref.c1) + r(ref.ar1, ref.r1);
    default: return sh + c(ref.ac1, ref.c1) + r(ref.ar1, ref.r1) + ':' + c(ref.ac2, ref.c2) + r(ref.ar2, ref.r2);
  }
}

// Rewrites every reference in formula text. fn(ref) returns a new ref
// object, null for #REF!, or undefined to keep it.
export function rewriteRefs(text, fn) {
  const toks = tokenize(text);
  let out = '', changed = false;
  for (const t of toks) {
    if (t.type === 'ref') {
      const n = fn(t);
      if (n === undefined) { out += t.text; continue; }
      changed = true;
      out += n === null ? (t.sheet != null ? quoteSheet(t.sheet) + '!' : '') + '#REF!' : formatRef(n);
      continue;
    }
    if (t.type === 'name' && t.sheet != null && fn.sheetRename) {
      const n = fn.sheetRename(t.sheet);
      if (n !== undefined) { changed = true; out += quoteSheet(n) + '!' + t.name; continue; }
    }
    out += t.text;
  }
  return changed ? out : text;
}

// Moves relative references by (dr, dc), as copying a formula does.
// References that fall off the sheet become #REF!.
export function shiftFormula(text, dr, dc) {
  if (!dr && !dc) return text;
  return rewriteRefs(text, (t) => {
    const n = { ...t };
    if (t.kind !== 'cols') { if (!t.ar1) n.r1 += dr; if (!t.ar2) n.r2 += dr; }
    if (t.kind !== 'rows') { if (!t.ac1) n.c1 += dc; if (!t.ac2) n.c2 += dc; }
    if (n.r1 < 0 || n.r2 < 0 || n.c1 < 0 || n.c2 < 0 || n.r1 >= MAXR || n.r2 >= MAXR || n.c1 >= MAXC || n.c2 >= MAXC) return null;
    if (n.r1 === t.r1 && n.r2 === t.r2 && n.c1 === t.c1 && n.c2 === t.c2) return undefined;
    return n;
  });
}

// Adjusts references for inserted or deleted rows/columns on a sheet.
// axis 'r' or 'c'; at = first index; n > 0 inserts, n < 0 deletes -n.
// ownSheet: true when the formula lives on that sheet (unqualified refs
// point there).
export function adjustFormula(text, sheetName, ownSheet, axis, at, n) {
  const lower = sheetName.toLowerCase();
  return rewriteRefs(text, (t) => {
    const on = t.sheet == null ? ownSheet : t.sheet.toLowerCase() === lower;
    if (!on) return undefined;
    const k1 = axis === 'r' ? 'r1' : 'c1', k2 = axis === 'r' ? 'r2' : 'c2';
    if ((axis === 'r' && t.kind === 'cols') || (axis === 'c' && t.kind === 'rows')) return undefined;
    let a = t[k1], b = t[k2];
    if (n > 0) {
      if (a >= at) a += n;
      if (b >= at) b += n;
      const max = axis === 'r' ? MAXR : MAXC;
      if (a >= max) return null;
      if (b >= max) b = max - 1;
    } else {
      const d = -n, end = at + d - 1;
      if (a >= at && b <= end) return null; // whole reference deleted
      const map = (x, isEnd) => (x < at ? x : x > end ? x - d : isEnd ? at - 1 : at);
      a = map(a, false); b = map(b, true);
      if (b < a) return null;
    }
    if (a === t[k1] && b === t[k2]) return undefined;
    return { ...t, [k1]: a, [k2]: b };
  });
}

// Renames a sheet inside references.
export function renameSheetIn(text, from, to) {
  const lower = from.toLowerCase();
  const fn = (t) => (t.sheet != null && t.sheet.toLowerCase() === lower ? { ...t, sheet: to } : undefined);
  fn.sheetRename = (s) => (s.toLowerCase() === lower ? to : undefined);
  return rewriteRefs(text, fn);
}

// Every reference node in an AST (for dependency tracking).
export function collectRefs(ast, out = [], names = [], fns = new Set()) {
  if (!ast) return out;
  switch (ast.t) {
    case 'ref': out.push(ast.ref); break;
    case 'name': names.push(ast); break;
    case 'fn': fns.add(ast.name); for (const a of ast.args) collectRefs(a, out, names, fns); break;
    case 'bin': collectRefs(ast.a, out, names, fns); collectRefs(ast.b, out, names, fns); break;
    case 'neg': case 'pct': case 'paren': case 'at': collectRefs(ast.a, out, names, fns); break;
  }
  return out;
}
