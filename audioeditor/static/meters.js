// Level meters (peak, RMS, hold, clip lights) and the frequency graph.
import { gainToDb } from "./dsp.js";

const FLOOR = -60;
const pos = (db) => Math.max(0, Math.min(1, (db - FLOOR) / -FLOOR));
const state = { shown: [], hold: [], holdAt: [] };

export function drawMeters(canvas, player, col, channels) {
  const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  const W = r.width, H = r.height;
  if (!W) return;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = col.surface; g.fillRect(0, 0, W, H);
  const cur = player.current();
  const now = performance.now();
  const left = 22, right = 150, barW = W - left - right;
  const rowH = (H - 14) / channels;
  player.clip ||= [];
  for (let c = 0; c < channels; c++) {
    const lv = cur?.block.levels[c] || { peak: 0, rms: 0 };
    const peakDb = gainToDb(lv.peak), rmsDb = gainToDb(lv.rms);
    // Fall back gently.
    const shown = state.shown[c] ?? FLOOR;
    state.shown[c] = Math.max(peakDb, shown - 1.2);
    if (!(state.hold[c] > peakDb) || now - (state.holdAt[c] || 0) > 1500) { state.hold[c] = Math.max(peakDb, FLOOR); state.holdAt[c] = now; }
    if (lv.peak >= 0.999) player.clip[c] = true;
    const y = 2 + c * rowH, h = rowH - 3;
    g.fillStyle = col.muted; g.font = `600 10px ${col.mono}`;
    g.fillText(channels === 1 ? "M" : c ? "R" : "L", 6, y + h / 2 + 4);
    // segments
    const segs = 60;
    for (let i = 0; i < segs; i++) {
      const db = FLOOR + (i / segs) * -FLOOR, x = left + (i / segs) * barW, w = barW / segs - 1;
      const lit = db < state.shown[c];
      g.fillStyle = !lit ? col.surface2 : db > -3 ? col.bad : db > -12 ? col.warn : col.good;
      g.fillRect(x, y, w, h);
    }
    // RMS line and hold
    g.fillStyle = col.text; g.fillRect(left + pos(rmsDb) * barW - 1, y + h - 3, 2, 3);
    g.fillStyle = col.text; g.fillRect(left + pos(state.hold[c]) * barW - 1, y, 2, h);
    g.fillStyle = player.clip[c] ? col.bad : col.surface2;
    g.fillRect(left + barW + 4, y, 10, h);
    g.fillStyle = col.muted; g.font = `10px ${col.mono}`;
    g.fillText(Number.isFinite(state.hold[c]) && state.hold[c] > FLOOR ? state.hold[c].toFixed(1) : "−∞", left + barW + 18, y + h / 2 + 4);
  }
  g.fillStyle = col.muted; g.font = `9px ${col.mono}`;
  for (const db of [-60, -48, -36, -24, -18, -12, -6, -3, 0]) g.fillText(String(db), left + pos(db) * barW - 6, H - 2);
  if (cur) {
    const m = cur.block.momentary, s = cur.block.shortTerm;
    g.fillStyle = col.text; g.font = `600 10px ${col.mono}`;
    g.fillText(`M ${Number.isFinite(m) ? m.toFixed(1) : "–"}`, W - 72, 14);
    g.fillText(`S ${Number.isFinite(s) ? s.toFixed(1) : "–"}`, W - 72, 27);
    g.fillStyle = col.muted; g.fillText("LUFS", W - 72, 40);
  }
}

// Frequency graph: spectra is a list of { db: Float32Array of bins, colour }.
export function drawSpectrum(canvas, spectra, rate, col) {
  const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  const W = r.width, H = r.height;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = col.bg; g.fillRect(0, 0, W, H);
  const lo = Math.log10(20), hi = Math.log10(rate / 2);
  const X = (f) => ((Math.log10(Math.max(20, f)) - lo) / (hi - lo)) * W;
  const Y = (db) => ((0 - db) / 100) * H;
  g.strokeStyle = col.border; g.fillStyle = col.muted; g.font = `9px ${col.mono}`;
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    if (f > rate / 2) continue;
    g.beginPath(); g.moveTo(X(f), 0); g.lineTo(X(f), H); g.stroke();
    g.fillText(f >= 1000 ? f / 1000 + "k" : String(f), X(f) + 2, H - 3);
  }
  for (const db of [-20, -40, -60, -80]) { g.beginPath(); g.moveTo(0, Y(db)); g.lineTo(W, Y(db)); g.stroke(); g.fillText(String(db), 2, Y(db) - 2); }
  for (const { db, colour } of spectra) {
    g.strokeStyle = colour; g.lineWidth = 1.3; g.beginPath();
    const bins = db.length;
    for (let x = 0; x < W; x++) {
      const f = 10 ** (lo + (x / W) * (hi - lo)), k = Math.min(bins - 1, Math.round((f / (rate / 2)) * bins));
      const y = Y(db[k]);
      if (x) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  }
}

// Response curve for filters and envelopes in effect dialogs.
export function drawResponse(canvas, fn, rate, col, range = [-24, 24]) {
  const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1, W = r.width, H = r.height;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = col.bg; g.fillRect(0, 0, W, H);
  const lo = Math.log10(20), hi = Math.log10(Math.min(22000, rate / 2));
  const Y = (db) => H - ((db - range[0]) / (range[1] - range[0])) * H;
  g.strokeStyle = col.border; g.fillStyle = col.muted; g.font = `9px ${col.mono}`;
  for (const f of [100, 1000, 10000]) { const x = ((Math.log10(f) - lo) / (hi - lo)) * W; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + "k" : String(f), x + 2, H - 3); }
  g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke();
  g.strokeStyle = col.accent; g.lineWidth = 2; g.beginPath();
  for (let x = 0; x <= W; x++) {
    const f = 10 ** (lo + (x / W) * (hi - lo)), y = Y(Math.max(range[0], Math.min(range[1], fn(f))));
    if (x) g.lineTo(x, y); else g.moveTo(x, y);
  }
  g.stroke();
}
