// The canvas grid: draws only what is visible (cells, gridlines, borders,
// merges, conditional formats, frozen panes, headers, selection) over a
// native scroll container, and turns pointer input into editor actions.
import { layout } from './layout.js';
import { cfFor } from './cf.js';
import { formatValue } from '../engine/numfmt.js';
import { colName, isErr, MAXR, MAXC } from '../engine/core.js';

export const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
export const CH = 24; // column header height
export const PT = 1.3; // CSS px per point at 100% zoom

const measureCache = new Map();
function measure(ctx, font, text) {
  const k = font + '\u0001' + text;
  let w = measureCache.get(k);
  if (w === undefined) {
    ctx.font = font;
    w = ctx.measureText(text).width;
    if (measureCache.size > 20000) measureCache.clear();
    measureCache.set(k, w);
  }
  return w;
}

export function fontOf(st, z = 1) {
  const px = (st.fs || 11) * PT * z;
  const fam = st.ff ? `"${st.ff}", ${FONT}` : FONT;
  return `${st.i ? 'italic ' : ''}${st.b ? '600 ' : ''}${px.toFixed(2)}px ${fam}`;
}

// Text, colour and alignment of a cell, cached on the cell.
export function display(book, cell) {
  if (cell.d && cell.d.s === cell.s && cell.d.v === cell.v) return cell.d;
  const st = book.style(cell.s);
  const v = cell.v;
  let f = { text: '' };
  if (v !== null && v !== undefined) {
    if (v && typeof v === 'object' && !isErr(v)) f = { text: '' };
    else f = formatValue(v, st.nf);
  }
  let ha = st.ha;
  if (!ha || ha === 'general') ha = typeof v === 'number' ? 'right' : typeof v === 'boolean' || isErr(v) ? 'center' : 'left';
  cell.d = { s: cell.s, v, text: f.text, color: f.color, fill: f.fill, ha, num: typeof v === 'number' };
  return cell.d;
}

function themeColors(el) {
  const cs = getComputedStyle(el);
  const g = (n, d) => (cs.getPropertyValue(n).trim() || d);
  return {
    paper: g('--paper', '#fff'), text: g('--cell-text', '#1d1d1f'), grid: g('--gridline', '#e3e3e6'),
    head: g('--head', '#f6f6f8'), headText: g('--muted', '#6e6e73'), headSel: g('--head-sel', '#dfe9fb'), headSelText: g('--accent', '#0071e3'),
    headLine: g('--head-line', '#d9d9de'), accent: g('--accent', '#0071e3'), selFill: g('--sel-fill', 'rgba(0,113,227,.1)'), frozen: g('--frozen', '#b9b9c0'),
  };
}

export class Grid {
  constructor(host, ed) {
    this.ed = ed;
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'grid-canvas';
    this.scroller = document.createElement('div');
    this.scroller.className = 'grid-scroll';
    this.scroller.tabIndex = -1;
    this.spacer = document.createElement('div');
    this.spacer.className = 'grid-spacer';
    // Charts float over the scrolling part of the sheet, clipped so they
    // never cover frozen rows or columns.
    this.clipBox = document.createElement('div');
    this.clipBox.className = 'grid-clip';
    this.layer = document.createElement('div');
    this.layer.className = 'grid-layer';
    this.clipBox.append(this.layer);
    this.scroller.append(this.spacer);
    host.append(this.canvas, this.scroller, this.clipBox);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.extentR = 200; this.extentC = 30;
    this.pending = false;
    this.colors = themeColors(host);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { this.colors = themeColors(host); this.render(); });
    new ResizeObserver(() => this.resize()).observe(host);
    this.scroller.addEventListener('scroll', () => { this.growExtent(); this.render(); ed.onScroll && ed.onScroll(); }, { passive: true });
    this.bindPointer();
    this.resize();
  }

  get sheet() { return this.ed.sheet; }
  get z() { return this.ed.zoom; }
  get L() { return layout(this.sheet); }

  rowHeadW() {
    const last = this.visibleRows ? this.visibleRows[1] + 1 : 100;
    const digits = String(Math.max(last, 100)).length;
    return Math.round((digits * 7.5 + 18) * Math.max(0.8, Math.min(1.2, this.z)));
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    this.w = Math.max(1, Math.floor(r.width)); this.h = Math.max(1, Math.floor(r.height));
    const dpr = window.devicePixelRatio || 1;
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = this.w + 'px'; this.canvas.style.height = this.h + 'px';
    this.updateSpacer();
    this.render(true);
  }

  growExtent() {
    const s = this.scroller;
    if (s.scrollTop + s.clientHeight > s.scrollHeight - 600 && this.extentR < MAXR) { this.extentR = Math.min(MAXR, this.extentR + 2000); this.updateSpacer(); }
    if (s.scrollLeft + s.clientWidth > s.scrollWidth - 400 && this.extentC < MAXC) { this.extentC = Math.min(MAXC, this.extentC + 20); this.updateSpacer(); }
  }

  updateSpacer() {
    const sh = this.sheet;
    if (!sh) return;
    const used = sh.usedSize();
    const sel = this.ed.sel;
    this.extentR = Math.max(this.extentR, used.rows + 100, sel ? sel.r + 50 : 0);
    this.extentC = Math.max(this.extentC, used.cols + 10, sel ? sel.c + 10 : 0);
    this.extentR = Math.min(this.extentR, MAXR); this.extentC = Math.min(this.extentC, MAXC);
    const L = this.L, z = this.z, RH = this.rowHeadW();
    const fr = sh.frozen.r, fc = sh.frozen.c;
    const fw = L.cols.pos(fc), fh = L.rows.pos(fr);
    const W = RH + fw * z + (L.cols.pos(this.extentC) - fw) * z;
    const H = CH + fh * z + (L.rows.pos(this.extentR) - fh) * z;
    // Browsers cap element sizes (~33M px); beyond that rows are reached by keyboard.
    this.spacer.style.width = Math.min(W, 3.3e7) + 'px';
    this.spacer.style.height = Math.min(H, 3.3e7) + 'px';
    this.RH = RH;
  }

  // Mappings from row/column index to screen position for the frozen and
  // scrolling parts.
  maps() {
    const sh = this.sheet, L = this.L, z = this.z, RH = this.RH || this.rowHeadW();
    const fr = sh.frozen.r, fc = sh.frozen.c;
    const fw = L.cols.pos(fc), fh = L.rows.pos(fr);
    const sx = this.scroller.scrollLeft / z, sy = this.scroller.scrollTop / z;
    const colF = (c) => RH + L.cols.pos(c) * z;
    const colM = (c) => RH + (fw + L.cols.pos(c) - fw - sx) * z;
    const rowF = (r) => CH + L.rows.pos(r) * z;
    const rowM = (r) => CH + (fh + L.rows.pos(r) - fh - sy) * z;
    return { RH, fr, fc, fw, fh, sx, sy, colF, colM, rowF, rowM };
  }

  regions() {
    const m = this.maps(), L = this.L, z = this.z;
    const out = [];
    const mainX0 = m.RH + m.fw * z, mainY0 = CH + m.fh * z;
    const colsMain = [L.cols.at(m.fw + m.sx), L.cols.at(m.fw + m.sx + Math.max(0, this.w - mainX0) / z)];
    const rowsMain = [L.rows.at(m.fh + m.sy), L.rows.at(m.fh + m.sy + Math.max(0, this.h - mainY0) / z)];
    if (colsMain[0] < m.fc) colsMain[0] = m.fc;
    if (rowsMain[0] < m.fr) rowsMain[0] = m.fr;
    const colsF = [0, m.fc - 1], rowsF = [0, m.fr - 1];
    const mk = (rows, cols, row, col, x0, y0, x1, y1) => ({ rows, cols, row, col, clip: [x0, y0, x1, y1] });
    out.push(mk(rowsMain, colsMain, m.rowM, m.colM, mainX0, mainY0, this.w, this.h));
    if (m.fc) out.push(mk(rowsMain, colsF, m.rowM, m.colF, m.RH, mainY0, mainX0, this.h));
    if (m.fr) out.push(mk(rowsF, colsMain, m.rowF, m.colM, mainX0, CH, this.w, mainY0));
    if (m.fr && m.fc) out.push(mk(rowsF, colsF, m.rowF, m.colF, m.RH, CH, mainX0, mainY0));
    this.visibleRows = rowsMain; this.visibleCols = colsMain;
    return { m, regs: out };
  }

  render(now = false) {
    if (now) { this.pending = false; this.draw(); return; }
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.draw(); });
  }

  draw() {
    const sh = this.sheet;
    if (!sh) return;
    const t0 = performance.now();
    const ctx = this.ctx, C = this.colors;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = C.paper;
    ctx.fillRect(0, 0, this.w, this.h);
    const { m, regs } = this.regions();
    for (const g of regs) this.drawCells(ctx, g);
    for (const g of regs) this.drawOverlay(ctx, g);
    this.drawHeaders(ctx, m, regs);
    // Freeze lines.
    ctx.fillStyle = C.frozen;
    if (m.fc) ctx.fillRect(m.RH + m.fw * this.z - 1, CH, 1.5, this.h);
    if (m.fr) ctx.fillRect(m.RH, CH + m.fh * this.z - 1, this.w, 1.5);
    const cl = m.RH + m.fw * this.z, ct = CH + m.fh * this.z;
    Object.assign(this.clipBox.style, { left: cl + 'px', top: ct + 'px', width: Math.max(0, this.scroller.clientWidth - cl) + 'px', height: Math.max(0, this.scroller.clientHeight - ct) + 'px' });
    this.layer.style.transform = `translate(${-this.scroller.scrollLeft}px, ${-this.scroller.scrollTop}px)`;
    this.lastDraw = performance.now() - t0;
    this.ed.afterRender && this.ed.afterRender();
  }

  mergeIndex() {
    const sh = this.sheet;
    if (this._mergeFor === sh.merges) return this._merges;
    const map = new Map();
    for (const mg of sh.merges) {
      if ((mg.r2 - mg.r1 + 1) * (mg.c2 - mg.c1 + 1) > 200000) continue;
      for (let r = mg.r1; r <= mg.r2; r++) for (let c = mg.c1; c <= mg.c2; c++) map.set(r * 16384 + c, mg);
    }
    this._mergeFor = sh.merges; this._merges = map;
    return map;
  }

  tableStyleAt(r, c) {
    for (const t of this.sheet.tables) if (r >= t.r1 && r <= t.r2 && c >= t.c1 && c <= t.c2) return t;
    return null;
  }

  drawCells(ctx, g) {
    const sh = this.sheet, book = this.ed.book, C = this.colors, z = this.z, L = this.L;
    const [x0, y0, x1, y1] = g.clip;
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();
    const rows = [], cols = [];
    for (let r = g.rows[0]; r <= g.rows[1] && r < MAXR; r++) { const hgt = L.rows.size(r) * z; if (hgt > 0) rows.push([r, g.row(r), hgt]); }
    for (let c = g.cols[0]; c <= g.cols[1] && c < MAXC; c++) { const w = L.cols.size(c) * z; if (w > 0) cols.push([c, g.col(c), w]); }
    if (!rows.length || !cols.length) { ctx.restore(); return; }
    const merges = this.mergeIndex();
    const right = cols[cols.length - 1][1] + cols[cols.length - 1][2], bottom = rows[rows.length - 1][1] + rows[rows.length - 1][2];
    // Fills (table bands, cell fill, conditional fill).
    for (const [r, y, hh] of rows) {
      for (const [c, x, w] of cols) {
        const cell = sh.get(r, c);
        const t = sh.tables.length ? this.tableStyleAt(r, c) : null;
        let bg = null;
        if (t) bg = tableFill(t, r, c);
        if (cell) {
          const st = book.style(cell.s);
          if (st.bg) bg = st.bg;
          const cf = sh.cf.length ? cfFor(book, sh, r, c, cell.v) : null;
          if (cf && cf.bg) bg = cf.bg;
          cell._cf = cf;
        }
        if (bg && !merges.has(r * 16384 + c)) { ctx.fillStyle = bg; ctx.fillRect(x, y, w, hh); }
      }
    }
    // Gridlines.
    if (sh.gridlines && !this.printing) {
      ctx.fillStyle = C.grid;
      for (const [, y, hh] of rows) ctx.fillRect(cols[0][1], Math.round(y + hh) - 1, right - cols[0][1], 1);
      for (const [, x, w] of cols) ctx.fillRect(Math.round(x + w) - 1, rows[0][1], 1, bottom - rows[0][1]);
    }
    // Merged areas: cover their inner lines, then draw them as one cell.
    const seen = new Set();
    for (const mg of sh.merges) {
      if (mg.r2 < g.rows[0] || mg.r1 > g.rows[1] || mg.c2 < g.cols[0] || mg.c1 > g.cols[1]) continue;
      if (seen.has(mg)) continue;
      seen.add(mg);
      const x = g.col(mg.c1), y = g.row(mg.r1), w = g.col(mg.c2 + 1) - x, hh = g.row(mg.r2 + 1) - y;
      const cell = sh.get(mg.r1, mg.c1);
      const st = cell ? book.style(cell.s) : {};
      const cf = cell && sh.cf.length ? cfFor(book, sh, mg.r1, mg.c1, cell.v) : null;
      ctx.fillStyle = (cf && cf.bg) || st.bg || C.paper;
      ctx.fillRect(x, y, w - 1, hh - 1);
      if (cell) this.drawText(ctx, cell, x, y, w, hh, w, 0, cf);
    }
    // Text with overflow into empty neighbours.
    const cMin = Math.max(0, cols[0][0] - 12), cMax = cols[cols.length - 1][0] + 12;
    for (const [r, y, hh] of rows) {
      const row = sh.rows[r];
      if (!row) continue;
      for (let c = cMin; c <= cMax && c < row.length; c++) {
        const cell = row[c];
        if (!cell || cell.v === null || cell.v === '') continue;
        if (merges.size && merges.has(r * 16384 + c)) continue;
        if (c < cols[0][0] || c > cols[cols.length - 1][0]) {
          // Off-screen cell: only left-aligned text overflowing in matters.
          if (typeof cell.v !== 'string') continue;
        }
        const x = g.col(c), w = L.cols.size(c) * z;
        if (w === 0) continue;
        const d = display(book, cell);
        const st = book.style(cell.s);
        let spanL = 0, spanR = w;
        if (!st.w && !d.num && !st.rot && d.text) {
          const font = fontOf(st, z);
          const tw = measure(ctx, font, d.text) + 6 * z;
          if (tw > w) {
            const ha = d.ha;
            if (ha === 'left' || ha === 'center') {
              let k = c + 1, extra = 0;
              while (extra + w < tw && k < c + 40) { const nx = row[k]; if ((nx && nx.v !== null && nx.v !== '') || merges.has(r * 16384 + k)) break; extra += L.cols.size(k) * z; k++; }
              spanR = w + (ha === 'center' ? Math.min(extra, (tw - w) / 2) : extra);
            }
            if (ha === 'right' || ha === 'center') {
              let k = c - 1, extra = 0;
              while (extra + w < tw && k >= Math.max(0, c - 40)) { const nx = row[k]; if ((nx && nx.v !== null && nx.v !== '') || merges.has(r * 16384 + k)) break; extra += L.cols.size(k) * z; k--; }
              spanL = ha === 'center' ? Math.min(extra, (tw - w) / 2) : extra;
            }
            if (spanR > w || spanL > 0) {
              // Cover the gridlines the text runs over.
              ctx.fillStyle = (cell._cf && cell._cf.bg) || st.bg || C.paper;
              ctx.fillRect(x - spanL, y, spanL + spanR - 1, hh - 1);
            }
          }
        }
        this.drawText(ctx, cell, x, y, w, hh, spanR, spanL, cell._cf);
      }
    }
    // Borders.
    for (const [r, y, hh] of rows) {
      const row = sh.rows[r];
      if (!row) continue;
      for (const [c, x, w] of cols) {
        const cell = row[c];
        if (!cell || !cell.s) continue;
        const st = book.style(cell.s);
        if (!(st.bt || st.bb || st.bl || st.br)) continue;
        let bx = x, by = y, bw = w, bh = hh;
        const mg = merges.get(r * 16384 + c);
        if (mg) { if (mg.r1 !== r || mg.c1 !== c) continue; bx = g.col(mg.c1); by = g.row(mg.r1); bw = g.col(mg.c2 + 1) - bx; bh = g.row(mg.r2 + 1) - by; }
        drawBorders(ctx, st, bx, by, bw, bh, C.text);
      }
    }
    // Notes, list arrows.
    for (const [r, y] of rows) {
      const row = sh.rows[r];
      if (!row) continue;
      for (const [c, x, w] of cols) {
        const cell = row[c];
        if (cell && cell.n) {
          ctx.fillStyle = '#e8a200';
          ctx.beginPath(); ctx.moveTo(x + w - 7 * z, y); ctx.lineTo(x + w - 1, y); ctx.lineTo(x + w - 1, y + 7 * z); ctx.closePath(); ctx.fill();
        }
      }
    }
    // Filter buttons.
    const f = sh.filter;
    if (f && f.r1 >= g.rows[0] && f.r1 <= g.rows[1]) {
      const y = g.row(f.r1), hh = L.rows.size(f.r1) * z;
      for (let c = Math.max(f.c1, g.cols[0]); c <= Math.min(f.c2, g.cols[1]); c++) {
        const x = g.col(c), w = L.cols.size(c) * z;
        const s = Math.min(16 * z, hh - 4);
        const bx = x + w - s - 3, by = y + (hh - s) / 2;
        const active = f.cols && f.cols[c - f.c1];
        ctx.fillStyle = active ? C.accent : C.head;
        roundRect(ctx, bx, by, s, s, 3); ctx.fill();
        ctx.strokeStyle = active ? '#fff' : C.headText; ctx.lineWidth = 1.4;
        ctx.beginPath();
        if (active) { ctx.moveTo(bx + s * 0.25, by + s * 0.3); ctx.lineTo(bx + s * 0.75, by + s * 0.3); ctx.lineTo(bx + s * 0.55, by + s * 0.55); ctx.lineTo(bx + s * 0.55, by + s * 0.75); ctx.lineTo(bx + s * 0.45, by + s * 0.7); ctx.lineTo(bx + s * 0.45, by + s * 0.55); ctx.closePath(); ctx.stroke(); }
        else { ctx.moveTo(bx + s * 0.3, by + s * 0.42); ctx.lineTo(bx + s * 0.5, by + s * 0.62); ctx.lineTo(bx + s * 0.7, by + s * 0.42); ctx.stroke(); }
      }
    }
    ctx.restore();
  }

  drawText(ctx, cell, x, y, w, hh, spanR, spanL, cf) {
    const book = this.ed.book, z = this.z;
    const st = book.style(cell.s);
    const d = display(book, cell);
    const C = this.colors;
    // Data bar and icon first.
    if (cf && cf.bar) {
      const pad = 2 * z, bw = (w - 2 * pad);
      const x0 = x + pad + bw * cf.bar.zero, len = bw * (cf.bar.frac - cf.bar.zero);
      const g = ctx.createLinearGradient(x0, 0, x0 + Math.abs(len) + 1, 0);
      const col = cf.bar.neg ? '#e06666' : cf.bar.color;
      g.addColorStop(0, col); g.addColorStop(1, cf.bar.gradient ? col + '40' : col);
      ctx.fillStyle = g;
      ctx.fillRect(Math.min(x0, x0 + len), y + 3 * z, Math.abs(len), hh - 6 * z);
    }
    let iconW = 0;
    if (cf && cf.icon) { iconW = 16 * z; drawIcon(ctx, cf.icon, x + 3 * z, y + hh / 2, 11 * z); }
    let text = d.text;
    if (!text) return;
    const font = fontOf(st, z);
    ctx.font = font;
    ctx.fillStyle = (cf && cf.fc) || d.color || st.fc || C.text;
    const pad = 3 * z + (st.ind ? st.ind * 9 * z : 0);
    const va = st.va || 'bottom';
    const px = (st.fs || 11) * PT * z;
    const lineH = px * 1.25;
    ctx.save();
    ctx.beginPath(); ctx.rect(x - spanL, y, spanL + spanR - 1, hh - 1); ctx.clip();
    if (st.rot) {
      const ang = (st.rot === 255 ? -90 : -st.rot) * Math.PI / 180;
      ctx.translate(x + w / 2, y + hh / 2); ctx.rotate(ang);
      ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
      ctx.fillText(text, 0, 0);
      ctx.restore();
      return;
    }
    let lines = [text];
    if (st.w) lines = wrapLines(ctx, font, text, w - 2 * pad);
    else if (text.includes('\n')) lines = text.split('\n');
    // Numbers that do not fit show ###.
    if (d.num && !st.w) {
      const tw = measure(ctx, font, text);
      if (tw > w - 2 * pad + 1 && !d.fill) { const hw = measure(ctx, font, '#'); text = '#'.repeat(Math.max(1, Math.floor((w - 2 * pad) / hw))); lines = [text]; }
    }
    const total = lines.length * lineH;
    let ty;
    if (va === 'top') ty = y + 2 * z + lineH / 2;
    else if (va === 'middle' || va === 'center') ty = y + hh / 2 - total / 2 + lineH / 2;
    else ty = y + hh - 3 * z - total + lineH / 2;
    ctx.textBaseline = 'middle';
    for (const line of lines) {
      if (d.fill && lines.length === 1) {
        ctx.textAlign = 'left'; ctx.fillText(d.fill.left, x + pad, ty + 1);
        ctx.textAlign = 'right'; ctx.fillText(d.fill.right, x + w - pad, ty + 1);
      } else {
        let tx, align = d.ha;
        if (align === 'center' || align === 'centerContinuous') { tx = x + w / 2; ctx.textAlign = 'center'; }
        else if (align === 'right') { tx = x + w - pad; ctx.textAlign = 'right'; }
        else if (align === 'fill') { ctx.textAlign = 'left'; const tw = measure(ctx, font, line) || 1; ctx.fillText(line.repeat(Math.max(1, Math.floor((w - 2 * pad) / tw))), x + pad, ty + 1); ty += lineH; continue; }
        else { tx = x + pad + iconW; ctx.textAlign = 'left'; }
        ctx.fillText(line, tx, ty + 1);
        if (st.u || (cf && cf.u) || st.st) {
          const tw = measure(ctx, font, line);
          const lx = ctx.textAlign === 'center' ? tx - tw / 2 : ctx.textAlign === 'right' ? tx - tw : tx;
          ctx.fillRect(lx, st.st ? ty : ty + px * 0.45, tw, Math.max(1, z));
          if (st.u === 'double') ctx.fillRect(lx, ty + px * 0.45 + 2 * z, tw, Math.max(1, z));
        }
      }
      ty += lineH;
    }
    ctx.restore();
  }

  drawOverlay(ctx, g) {
    const ed = this.ed, C = this.colors, z = this.z, sh = this.sheet;
    const [x0, y0, x1, y1] = g.clip;
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.clip();
    const rect = (r1, c1, r2, c2) => {
      const L = this.L;
      const a = Math.max(r1, 0), b = Math.min(r2, MAXR - 1);
      return [g.col(c1), g.row(a), g.col(c2 + 1) - g.col(c1), g.row(b + 1) - g.row(a)];
    };
    // Reference highlights while editing a formula.
    for (const h of ed.refHighlights || []) {
      if (h.sheet !== sh) continue;
      const [x, y, w, hh] = rect(h.r1, h.c1, h.r2, h.c2);
      ctx.fillStyle = h.color + '1f'; ctx.fillRect(x, y, w, hh);
      ctx.strokeStyle = h.color; ctx.lineWidth = 1.5; ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, hh - 1.5);
      ctx.fillStyle = h.color;
      for (const [cx, cy] of [[x, y], [x + w, y], [x, y + hh], [x + w, y + hh]]) ctx.fillRect(cx - 2.5, cy - 2.5, 5, 5);
    }
    const sel = ed.sel;
    if (sel && !ed.hideSelection) {
      const multi = sel.ranges.length > 1;
      const am = sh.mergeAt(sel.r, sel.c) || { r1: sel.r, c1: sel.c, r2: sel.r, c2: sel.c };
      const [ax, ay, aw, ah] = rect(am.r1, am.c1, am.r2, am.c2);
      ctx.fillStyle = C.selFill;
      for (const rg of sel.ranges) {
        if (rg.r1 === rg.r2 && rg.c1 === rg.c2 && !multi) continue;
        const [x, y, w, hh] = rect(rg.r1, rg.c1, rg.r2, rg.c2);
        // The active cell stays clear, like Excel.
        ctx.beginPath(); ctx.rect(x, y, w, hh);
        if (sel.r >= rg.r1 && sel.r <= rg.r2 && sel.c >= rg.c1 && sel.c <= rg.c2) ctx.rect(ax, ay, aw, ah);
        ctx.fill('evenodd');
      }
      const last = sel.ranges[sel.ranges.length - 1];
      const [lx, ly, lw, lh] = rect(last.r1, last.c1, last.r2, last.c2);
      ctx.strokeStyle = C.accent; ctx.lineWidth = 2;
      ctx.strokeRect(lx, ly, lw - 1, lh - 1);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(ax + 1, ay + 1, aw - 3, ah - 3);
      if (!multi && !ed.editing) {
        ctx.fillStyle = C.accent;
        ctx.fillRect(lx + lw - 4.5, ly + lh - 4.5, 7, 7);
        ctx.fillStyle = C.paper;
        ctx.fillRect(lx + lw - 4.5, ly + lh - 4.5, 7, 1); ctx.fillRect(lx + lw - 4.5, ly + lh - 4.5, 1, 7);
      }
    }
    if (ed.copyRange && ed.copyRange.sheet === sh) {
      const c = ed.copyRange;
      const [x, y, w, hh] = rect(c.r1, c.c1, c.r2, c.c2);
      ctx.setLineDash([4, 3]); ctx.lineDashOffset = -(performance.now() / 60) % 7;
      ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5; ctx.strokeRect(x + 1, y + 1, w - 2, hh - 2);
      ctx.setLineDash([]);
    }
    if (ed.fillPreview) {
      const f = ed.fillPreview;
      const [x, y, w, hh] = rect(f.r1, f.c1, f.r2, f.c2);
      ctx.setLineDash([3, 2]); ctx.strokeStyle = C.headText; ctx.lineWidth = 1.5; ctx.strokeRect(x + 1, y + 1, w - 2, hh - 2); ctx.setLineDash([]);
    }
    if (ed.painter) {
      const p = ed.painter;
      const [x, y, w, hh] = rect(p.r1, p.c1, p.r2, p.c2);
      ctx.setLineDash([2, 2]); ctx.strokeStyle = '#e8a200'; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, w - 2, hh - 2); ctx.setLineDash([]);
    }
    if (ed.printArea && sh.print.area) {
      const a = sh.print.area;
      const [x, y, w, hh] = rect(a.r1, a.c1, a.r2, a.c2);
      ctx.setLineDash([6, 4]); ctx.strokeStyle = C.headText; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, hh - 1); ctx.setLineDash([]);
    }
    ctx.restore();
  }

  drawHeaders(ctx, m, regs) {
    const C = this.colors, z = this.z, L = this.L, sh = this.sheet, sel = this.ed.sel;
    const RH = m.RH;
    ctx.fillStyle = C.head;
    ctx.fillRect(0, 0, this.w, CH);
    ctx.fillRect(0, 0, RH, this.h);
    const selCols = new Set(), selRows = new Set(), fullCols = new Set(), fullRows = new Set();
    if (sel) for (const rg of sel.ranges) {
      for (let c = rg.c1; c <= Math.min(rg.c2, rg.c1 + 500); c++) { selCols.add(c); if (rg.r1 === 0 && rg.r2 >= MAXR - 1) fullCols.add(c); }
      for (let r = rg.r1; r <= Math.min(rg.r2, rg.r1 + 2000); r++) { selRows.add(r); if (rg.c1 === 0 && rg.c2 >= MAXC - 1) fullRows.add(r); }
    }
    const fsz = Math.max(9, Math.min(14, 11 * z));
    ctx.font = `500 ${fsz}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const seenC = new Set(), seenR = new Set();
    for (const g of regs) {
      // Column headers.
      if (!seenC.has(g.cols)) {
        seenC.add(g.cols);
        ctx.save(); ctx.beginPath(); ctx.rect(g.clip[0], 0, g.clip[2] - g.clip[0], CH); ctx.clip();
        for (let c = g.cols[0]; c <= g.cols[1]; c++) {
          const w = L.cols.size(c) * z;
          const x = g.col(c);
          if (w === 0) { ctx.fillStyle = C.accent; ctx.fillRect(x - 1, 4, 2, CH - 8); continue; }
          if (selCols.has(c)) { ctx.fillStyle = fullCols.has(c) ? C.accent : C.headSel; ctx.fillRect(x, 0, w, CH); }
          ctx.fillStyle = fullCols.has(c) ? '#fff' : selCols.has(c) ? C.headSelText : C.headText;
          if (w > 14) ctx.fillText(colName(c), x + w / 2, CH / 2 + 0.5);
          ctx.fillStyle = C.headLine; ctx.fillRect(Math.round(x + w) - 1, 4, 1, CH - 8);
        }
        ctx.restore();
      }
      if (!seenR.has(g.rows)) {
        seenR.add(g.rows);
        ctx.save(); ctx.beginPath(); ctx.rect(0, g.clip[1], RH, g.clip[3] - g.clip[1]); ctx.clip();
        for (let r = g.rows[0]; r <= g.rows[1]; r++) {
          const hh = L.rows.size(r) * z;
          const y = g.row(r);
          if (hh === 0) { if (sh.hiddenRows.has(r)) { ctx.fillStyle = C.accent; ctx.fillRect(4, y - 1, RH - 8, 2); } continue; }
          if (selRows.has(r)) { ctx.fillStyle = fullRows.has(r) ? C.accent : C.headSel; ctx.fillRect(0, y, RH, hh); }
          ctx.fillStyle = fullRows.has(r) ? '#fff' : selRows.has(r) ? C.headSelText : sh.filterRows.size && sh.filter && r > sh.filter.r1 && r <= sh.filter.r2 ? C.accent : C.headText;
          if (hh > 9) ctx.fillText(String(r + 1), RH / 2, y + hh / 2 + 0.5);
          ctx.fillStyle = C.headLine; ctx.fillRect(4, Math.round(y + hh) - 1, RH - 8, 1);
        }
        ctx.restore();
      }
    }
    ctx.fillStyle = C.headLine;
    ctx.fillRect(0, CH - 1, this.w, 1);
    ctx.fillRect(RH - 1, 0, 1, this.h);
    // Corner: select all.
    ctx.fillStyle = C.head; ctx.fillRect(0, 0, RH - 1, CH - 1);
    ctx.fillStyle = C.headText;
    ctx.beginPath(); ctx.moveTo(RH - 6, CH - 6); ctx.lineTo(RH - 6, CH - 13); ctx.lineTo(RH - 13, CH - 6); ctx.closePath(); ctx.fill();
  }

  // ---- geometry for the editor ----

  // Screen rectangle of a cell (relative to the host), merged areas included.
  cellRect(r, c) {
    const m = this.maps();
    const mg = this.sheet.mergeAt(r, c) || { r1: r, c1: c, r2: r, c2: c };
    const col = mg.c1 < m.fc ? m.colF : m.colM, row = mg.r1 < m.fr ? m.rowF : m.rowM;
    const x = col(mg.c1), y = row(mg.r1);
    return { x, y, w: col(mg.c2 + 1) - x, h: row(mg.r2 + 1) - y };
  }

  hit(px, py) {
    const m = this.maps(), L = this.L, z = this.z;
    const inFrozenX = px < m.RH + m.fw * z, inFrozenY = py < CH + m.fh * z;
    const sheetX = inFrozenX ? (px - m.RH) / z : m.fw + m.sx + (px - m.RH - m.fw * z) / z;
    const sheetY = inFrozenY ? (py - CH) / z : m.fh + m.sy + (py - CH - m.fh * z) / z;
    let c = L.cols.at(Math.max(0, sheetX)), r = L.rows.at(Math.max(0, sheetY));
    if (!inFrozenX && c < m.fc) c = m.fc;
    if (!inFrozenY && r < m.fr) r = m.fr;
    const col = c < m.fc ? m.colF : m.colM, row = r < m.fr ? m.rowF : m.rowM;
    const res = { r, c, x: px, y: py };
    if (py < CH && px < m.RH) return { ...res, area: 'corner' };
    if (py < CH) {
      // Near a column edge: resize.
      const left = col(c), right = col(c + 1);
      if (right - px <= 4 * Math.max(1, z)) return { ...res, area: 'colhead', edge: c };
      if (px - left <= 3 && c > 0) { let k = c - 1; while (k > 0 && L.cols.size(k) === 0) k--; return { ...res, area: 'colhead', edge: k }; }
      return { ...res, area: 'colhead' };
    }
    if (px < m.RH) {
      const top = row(r), bottom = row(r + 1);
      if (bottom - py <= 4) return { ...res, area: 'rowhead', edge: r };
      if (py - top <= 3 && r > 0) { let k = r - 1; while (k > 0 && L.rows.size(k) === 0) k--; return { ...res, area: 'rowhead', edge: k }; }
      return { ...res, area: 'rowhead' };
    }
    const sh = this.sheet;
    const f = sh.filter;
    if (f && r === f.r1 && c >= f.c1 && c <= f.c2) {
      const x = col(c), w = L.cols.size(c) * z, y = row(r), hh = L.rows.size(r) * z;
      const s = Math.min(16 * z, hh - 4);
      if (px >= x + w - s - 4 && px <= x + w - 2 && py >= y + (hh - s) / 2 - 2 && py <= y + (hh + s) / 2 + 2) return { ...res, area: 'filter' };
    }
    const sel = this.ed.sel;
    if (sel && sel.ranges.length === 1 && !this.ed.editing) {
      const last = sel.ranges[0];
      const rc = this.cellRect(last.r2, last.c2);
      if (Math.abs(px - (rc.x + rc.w)) <= 5 && Math.abs(py - (rc.y + rc.h)) <= 5) return { ...res, area: 'fill' };
      // Border of the selection: drag to move.
      const tl = this.cellRect(last.r1, last.c1);
      const bx0 = tl.x, by0 = tl.y, bx1 = rc.x + rc.w, by1 = rc.y + rc.h;
      const nearV = (Math.abs(px - bx0) <= 3 || Math.abs(px - bx1) <= 3) && py >= by0 && py <= by1;
      const nearH = (Math.abs(py - by0) <= 3 || Math.abs(py - by1) <= 3) && px >= bx0 && px <= bx1;
      if ((nearV || nearH) && !(last.r1 === 0 && last.r2 >= MAXR - 1) && !(last.c1 === 0 && last.c2 >= MAXC - 1)) return { ...res, area: 'move' };
    }
    return { ...res, area: 'cell' };
  }

  // Scrolls so a cell is visible.
  scrollTo(r, c) {
    const m = this.maps(), L = this.L, z = this.z, s = this.scroller;
    if (r >= this.extentR - 20 || c >= this.extentC - 5) { this.extentR = Math.min(MAXR, Math.max(this.extentR, r + 200)); this.extentC = Math.min(MAXC, Math.max(this.extentC, c + 20)); this.updateSpacer(); }
    const viewW = (s.clientWidth - m.RH - m.fw * z) / z, viewH = (s.clientHeight - CH - m.fh * z) / z;
    if (c >= m.fc) {
      const x = L.cols.pos(c) - m.fw, w = L.cols.size(c);
      if (x < m.sx) s.scrollLeft = x * z;
      else if (x + w > m.sx + viewW) s.scrollLeft = Math.min(x, x + w - viewW) * z;
    }
    if (r >= m.fr) {
      const y = L.rows.pos(r) - m.fh, hh = L.rows.size(r);
      if (y < m.sy) s.scrollTop = y * z;
      else if (y + hh > m.sy + viewH) s.scrollTop = Math.min(y, y + hh - viewH) * z;
    }
  }
  pageRows() { const z = this.z; return Math.max(1, Math.floor((this.h - CH) / (this.sheet.defH * z)) - 1); }

  // ---- pointer input ----
  bindPointer() {
    const s = this.scroller;
    let drag = null;
    const pos = (e) => { const r = this.host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    s.addEventListener('pointermove', (e) => {
      if (drag) return;
      const [x, y] = pos(e);
      const h = this.hit(x, y);
      let cur = 'cell';
      if ((h.area === 'colhead' && h.edge !== undefined)) cur = 'col-resize';
      else if (h.area === 'rowhead' && h.edge !== undefined) cur = 'row-resize';
      else if (h.area === 'fill') cur = 'crosshair';
      else if (h.area === 'move') cur = 'move';
      else if (h.area === 'filter') cur = 'pointer';
      else if (h.area === 'colhead' || h.area === 'rowhead' || h.area === 'corner') cur = 'default';
      s.style.cursor = cur === 'cell' ? '' : cur;
      if (s.dataset.cursor !== cur) s.dataset.cursor = cur;
      this.ed.onHover && this.ed.onHover(h, e);
    });
    s.addEventListener('pointerleave', () => this.ed.onHover && this.ed.onHover(null));
    s.addEventListener('pointerdown', (e) => {
      if (e.target !== s && e.target !== this.spacer) return; // charts handle themselves
      if (e.button === 2) {
        const [x, y] = pos(e);
        this.ed.onContext(this.hit(x, y), e);
        return;
      }
      if (e.button !== 0) return;
      if (e.pointerType === 'touch') return this.touchStart(e);
      const [x, y] = pos(e);
      const h = this.hit(x, y);
      e.preventDefault();
      drag = this.ed.onPointerDown(h, e) || null;
      if (drag) {
        s.setPointerCapture(e.pointerId);
        let lastE = e;
        const auto = () => {
          if (!drag) return;
          const [px, py] = pos(lastE);
          const m = this.maps();
          let dx = 0, dy = 0;
          if (px > this.w - 10) dx = px - this.w + 10; else if (px < m.RH + m.fw * this.z && drag.scrollX !== false && px < m.RH) dx = px - m.RH;
          if (py > this.h - 10) dy = py - this.h + 10; else if (py < CH && drag.scrollY !== false) dy = py - CH;
          if (dx || dy) { s.scrollLeft += dx * 0.6; s.scrollTop += dy * 0.6; drag.move && drag.move(this.hit(Math.max(m.RH + 1, Math.min(px, this.w - 2)), Math.max(CH + 1, Math.min(py, this.h - 2))), lastE); }
          drag.raf = requestAnimationFrame(auto);
        };
        drag.raf = requestAnimationFrame(auto);
        const move = (ev) => { lastE = ev; const [px, py] = pos(ev); drag && drag.move && drag.move(this.hit(px, py), ev); };
        const up = (ev) => {
          s.removeEventListener('pointermove', move);
          s.removeEventListener('pointerup', up);
          s.removeEventListener('pointercancel', up);
          if (drag) { cancelAnimationFrame(drag.raf); const [px, py] = pos(ev); drag.end && drag.end(this.hit(px, py), ev); }
          drag = null;
        };
        s.addEventListener('pointermove', move);
        s.addEventListener('pointerup', up);
        s.addEventListener('pointercancel', up);
      }
    });
    s.addEventListener('dblclick', (e) => {
      const [x, y] = pos(e);
      this.ed.onDoubleClick(this.hit(x, y), e);
    });
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    s.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); this.ed.setZoom(this.ed.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); }
    }, { passive: false });
  }
  touchStart(e) {
    // Let the browser scroll; a tap without movement selects.
    const [x0, y0] = [e.clientX, e.clientY];
    const t0 = performance.now();
    const up = (ev) => {
      this.scroller.removeEventListener('pointerup', up);
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8 && performance.now() - t0 < 600) {
        const r = this.host.getBoundingClientRect();
        const h = this.hit(ev.clientX - r.left, ev.clientY - r.top);
        const d = this.ed.onPointerDown(h, ev);
        d && d.end && d.end(h, ev);
      }
    };
    this.scroller.addEventListener('pointerup', up);
  }

  // Small picture of the top-left of the sheet for the library.
  thumbnail(w = 320, hgt = 200) {
    const c = document.createElement('canvas');
    c.width = w * 2; c.height = hgt * 2;
    const saved = { ctx: this.ctx, w: this.w, h: this.h, dpr: this.dpr, sl: this.scroller.scrollLeft, st: this.scroller.scrollTop, colors: this.colors, sel: this.ed.sel, hide: this.ed.hideSelection, after: this.ed.afterRender };
    this.ctx = c.getContext('2d', { alpha: false }); this.w = w; this.h = hgt; this.dpr = 2;
    this.colors = { ...this.colors, paper: '#ffffff', text: '#1d1d1f', grid: '#e6e6ea', head: '#f5f5f7', headText: '#8e8e93', headLine: '#dedee3', frozen: '#c7c7cc' };
    this.ed.hideSelection = true; this.ed.afterRender = null;
    const sl = this.scroller.scrollLeft, st = this.scroller.scrollTop;
    this.scroller.scrollLeft = 0; this.scroller.scrollTop = 0;
    try { this.draw(); } finally {
      Object.assign(this, { ctx: saved.ctx, w: saved.w, h: saved.h, dpr: saved.dpr, colors: saved.colors });
      this.ed.hideSelection = saved.hide; this.ed.afterRender = saved.after;
      this.scroller.scrollLeft = sl; this.scroller.scrollTop = st;
      this.render(true);
    }
    return c;
  }
}

function tableFill(t, r, c) {
  const pal = TABLE_STYLES[t.style] || TABLE_STYLES.blue;
  if (t.header !== false && r === t.r1) return pal[0];
  if (t.banded === false) return null;
  const i = r - t.r1 - (t.header !== false ? 1 : 0);
  return i % 2 === 0 ? pal[1] : pal[2];
}
export const TABLE_STYLES = {
  blue: ['#4472c4', '#d9e1f2', null], green: ['#70ad47', '#e2efda', null], orange: ['#ed7d31', '#fce4d6', null],
  gray: ['#7f7f7f', '#ededed', null], purple: ['#7030a0', '#e4dfec', null], teal: ['#2e9c9c', '#dbf0f0', null],
  plain: ['#d9d9d9', '#f2f2f2', null],
};

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

const BORDER_W = { hair: 0.5, thin: 1, dotted: 1, dashed: 1, medium: 2, mediumDashed: 2, thick: 3, double: 3 };
function drawBorders(ctx, st, x, y, w, h, fallback) {
  const side = (spec, x1, y1, x2, y2, horiz) => {
    if (!spec) return;
    const [style, color] = spec.split(' ');
    const lw = BORDER_W[style] || 1;
    ctx.strokeStyle = color || fallback;
    ctx.lineWidth = style === 'double' ? 1 : lw;
    ctx.setLineDash(style === 'dotted' ? [1, 2] : style === 'dashed' || style === 'mediumDashed' ? [4, 2] : style === 'hair' ? [1, 1] : []);
    const o = lw % 2 ? 0.5 : 0;
    ctx.beginPath();
    if (style === 'double') {
      if (horiz) { ctx.moveTo(x1, y1 - 1 + 0.5); ctx.lineTo(x2, y2 - 1 + 0.5); ctx.moveTo(x1, y1 + 1 + 0.5); ctx.lineTo(x2, y2 + 1 + 0.5); }
      else { ctx.moveTo(x1 - 1 + 0.5, y1); ctx.lineTo(x2 - 1 + 0.5, y2); ctx.moveTo(x1 + 1 + 0.5, y1); ctx.lineTo(x2 + 1 + 0.5, y2); }
    } else if (horiz) { ctx.moveTo(x1, Math.round(y1) + o - (y1 === y + h ? 1 : 0)); ctx.lineTo(x2, Math.round(y2) + o - (y1 === y + h ? 1 : 0)); }
    else { ctx.moveTo(Math.round(x1) + o - (x1 === x + w ? 1 : 0), y1); ctx.lineTo(Math.round(x2) + o - (x1 === x + w ? 1 : 0), y2); }
    ctx.stroke();
  };
  side(st.bt, x - 0.5, y, x + w, y, true);
  side(st.bb, x - 0.5, y + h, x + w, y + h, true);
  side(st.bl, x, y - 0.5, x, y + h, false);
  side(st.br, x + w, y - 0.5, x + w, y + h, false);
  ctx.setLineDash([]);
}

function wrapLines(ctx, font, text, width) {
  const out = [];
  for (const para of text.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const t = line + w;
      if (measure(ctx, font, t) > width && line.trim()) { out.push(line.trimEnd()); line = w.trimStart(); }
      else line = t;
      // Very long words break by character.
      while (measure(ctx, font, line) > width && line.length > 1) {
        let k = line.length - 1;
        while (k > 1 && measure(ctx, font, line.slice(0, k)) > width) k--;
        out.push(line.slice(0, k)); line = line.slice(k);
      }
    }
    out.push(line);
  }
  return out;
}

function drawIcon(ctx, ic, x, cy, s) {
  ctx.save();
  ctx.fillStyle = ic.color; ctx.strokeStyle = ic.color; ctx.lineWidth = 1.6;
  const cx = x + s / 2;
  ctx.beginPath();
  switch (ic.shape) {
    case 'up': ctx.moveTo(cx, cy - s / 2); ctx.lineTo(cx + s / 2, cy + s / 2 - 2); ctx.lineTo(cx - s / 2, cy + s / 2 - 2); ctx.closePath(); ctx.fill(); break;
    case 'down': ctx.moveTo(cx, cy + s / 2); ctx.lineTo(cx + s / 2, cy - s / 2 + 2); ctx.lineTo(cx - s / 2, cy - s / 2 + 2); ctx.closePath(); ctx.fill(); break;
    case 'side': ctx.moveTo(cx + s / 2, cy); ctx.lineTo(cx - s / 2 + 2, cy - s / 2); ctx.lineTo(cx - s / 2 + 2, cy + s / 2); ctx.closePath(); ctx.fill(); break;
    case 'flag': ctx.moveTo(x + 2, cy + s / 2); ctx.lineTo(x + 2, cy - s / 2); ctx.lineTo(x + s, cy - s / 4); ctx.lineTo(x + 2, cy); ctx.stroke(); ctx.fill(); break;
    case 'check': ctx.moveTo(x, cy); ctx.lineTo(x + s / 3, cy + s / 3); ctx.lineTo(x + s, cy - s / 2.5); ctx.stroke(); break;
    case 'cross': ctx.moveTo(x + 1, cy - s / 2 + 1); ctx.lineTo(x + s - 1, cy + s / 2 - 1); ctx.moveTo(x + s - 1, cy - s / 2 + 1); ctx.lineTo(x + 1, cy + s / 2 - 1); ctx.stroke(); break;
    case 'bang': ctx.arc(cx, cy, s / 2, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#fff'; ctx.fillRect(cx - 0.8, cy - s / 3, 1.6, s / 2.6); ctx.fillRect(cx - 0.8, cy + s / 5, 1.6, 1.6); break;
    case 'star0': case 'star1': case 'star2': {
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? s / 4.5 : s / 2; ctx.lineTo(cx + rr * Math.cos(a), cy + rr * Math.sin(a)); }
      ctx.closePath();
      if (ic.shape === 'star2') ctx.fill(); else ctx.stroke();
      if (ic.shape === 'star1') { ctx.save(); ctx.clip(); ctx.fillRect(x, cy - s, s / 2, 2 * s); ctx.restore(); }
      break;
    }
    default: ctx.arc(cx, cy, s / 2.2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}
