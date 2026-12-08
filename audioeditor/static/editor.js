// The editor: state, undo, autosave, the waveform, transport and meters.
import * as api from "./api.js";
import * as io from "./io.js";
import { el, button, toast } from "./ui.js";
import { Source, splice, slice, zeroCrossing, SILENCE } from "./model.js";
import { WaveView, colours, formatTime, parseTime, RULER } from "./view.js";
import { Player } from "./player.js";
import { commands, menus } from "./commands.js";
import { panels } from "./panels.js";
import { drawMeters } from "./meters.js";

export const clipboards = { slots: [null, null, null, null, null], current: 0 };
export const player = new Player();
const HISTORY_MAX = 300;
const DEFAULT_KEYS = {
  play: "Space", stop: "Escape", start: "Home", end: "End", loop: "L", undo: "Ctrl+Z", redo: "Ctrl+Shift+Z", redo2: "Ctrl+Y",
  cut: "Ctrl+X", copy: "Ctrl+C", paste: "Ctrl+V", mixpaste: "Ctrl+Shift+V", delete: "Delete", crop: "Ctrl+T", silence: "Ctrl+Shift+S",
  selectAll: "Ctrl+A", deselect: "Ctrl+D", zoomIn: "=", zoomOut: "-", zoomFit: "0", zoomSel: "Ctrl+0", marker: "M", rangeMarker: "Shift+M",
  export: "Ctrl+E", search: "Ctrl+K", spectral: "Shift+D", repeat: "F3", bleep: "Ctrl+B", fadeIn: "Ctrl+Shift+I", fadeOut: "Ctrl+Shift+O",
  normalize: "Ctrl+Shift+N", rewind: "F9", playPause: "F10", forward: "F8", nextMarker: "Ctrl+ArrowRight", prevMarker: "Ctrl+ArrowLeft",
  nudgeLeft: "ArrowLeft", nudgeRight: "ArrowRight", toStartSel: "Shift+Home", toEndSel: "Shift+End",
};

export function keyName(e) {
  let k = e.key === " " ? "Space" : e.key;
  if (!k || ["Control", "Shift", "Alt", "Meta"].includes(k)) return null;
  if (k.length === 1) k = k.toUpperCase();
  // Shift is part of a symbol key itself ("+" rather than Shift+=).
  const shift = e.shiftKey && (k.length > 1 || /[A-Z]/.test(k));
  return [(e.ctrlKey || e.metaKey) && "Ctrl", e.altKey && "Alt", shift && "Shift", k].filter(Boolean).join("+");
}

// Export, with the shared upward arrow.
function exportButton(onclick) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "uc-i");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", "M8 10V2M4.5 5.5 8 2l3.5 3.5M3 13.5h10");
  svg.append(path);
  const b = button("Export", onclick, "primary");
  b.prepend(svg);
  return b;
}

export async function editor(root, id) {
  document.body.classList.add("editing");
  const status = el("span", { className: "savestate", textContent: "Opening…" });
  root.replaceChildren(el("div", { className: "loading" }, el("p", { textContent: "Opening…" })));
  const settings = { keys: {}, timeFormat: "time", speed: 1, rewind: 2, presets: {}, racks: {}, favourites: [], snapZero: false, snapMarkers: true, followPlay: true, ...(await api.settings().catch(() => ({}))) };
  const { project, doc, audio } = await io.open(id, (m) => (root.querySelector(".loading p").textContent = m));

  const ed = {
    project, doc, audio, settings, player, clipboards, status,
    sel: null, cursor: doc.cursor || 0,
    view: { start: 0, spp: 1, vzoom: 1, spectral: false, logFreq: true, fftSize: 2048 },
    history: [], at: 0, version: 0, lastEffect: null, print: null, spectralSel: null, activeMarker: null,
    keys: { ...DEFAULT_KEYS, ...settings.keys },
  };
  const snapshot = (label) => ({ label, list: audio.list, markers: doc.markers.map((m) => ({ ...m })), meta: { ...doc.meta }, rate: audio.rate, channels: audio.channels, sel: ed.sel && [...ed.sel], cursor: ed.cursor });
  ed.history = [snapshot("Open")];

  // ---------------------------------------------------------------- Changes
  ed.range = () => (ed.sel && ed.sel[1] > ed.sel[0] ? [...ed.sel] : [0, audio.length]);
  ed.hasSel = () => !!(ed.sel && ed.sel[1] > ed.sel[0]);
  ed.reader = (a, b) => ({ length: b - a, read: (at, n) => { const out = audio.read(a + at, Math.min(n, Math.max(0, b - a - at))); if (out[0].length < n) return out.map((x) => { const y = new Float32Array(n); y.set(x); return y; }); return out; } });
  ed.addSource = (chs, info = {}) => {
    if (chs.length !== audio.channels) throw new Error("Channel count does not match");
    const sid = io.newId();
    audio.add(new Source(sid, chs, { kind: "render", ...info }));
    return sid;
  };
  ed.log = (op, detail = "") => doc.log.push({ t: io.now(), op, detail: String(detail).slice(0, 2000) });
  ed.commit = (label, change = {}, detail = "") => {
    if (change.rate) { audio.rate = change.rate; doc.rate = change.rate; }
    if (change.channels) { audio.channels = change.channels; doc.channels = change.channels; }
    if (change.list) { audio.set(change.list); doc.list = change.list; }
    if (change.markers) doc.markers = change.markers;
    if (change.meta) doc.meta = change.meta;
    if ("sel" in change) ed.sel = change.sel;
    if ("cursor" in change) ed.cursor = change.cursor;
    ed.history.length = ed.at + 1;
    ed.history.push(snapshot(label));
    ed.at++;
    if (ed.history.length > HISTORY_MAX) { ed.history.shift(); ed.at--; }
    ed.log(label, detail);
    changed();
  };
  // Replace [a, b) with new audio (sel follows the new audio).
  ed.replace = (a, b, chs, label, detail = "") => {
    const sid = ed.addSource(chs);
    const n = chs[0].length;
    ed.commit(label, { list: splice(audio.list, a, b, [{ s: sid, o: 0, n }]), sel: n ? [a, a + n] : null, cursor: a }, detail || `${fmt(a)}–${fmt(b)}`);
  };
  ed.restore = (i) => {
    if (i < 0 || i >= ed.history.length || i === ed.at) return;
    player.stop();
    ed.at = i;
    const h = ed.history[i];
    audio.rate = doc.rate = h.rate; audio.channels = doc.channels = h.channels;
    audio.set(h.list); doc.list = h.list;
    doc.markers = h.markers.map((m) => ({ ...m })); doc.meta = { ...h.meta };
    ed.sel = h.sel && [...h.sel]; ed.cursor = Math.min(h.cursor, audio.length);
    ed.log("Go to history", h.label);
    changed();
  };
  ed.undo = () => ed.restore(ed.at - 1);
  ed.redo = () => ed.restore(ed.at + 1);

  // Sources nobody can reach any more are dropped from memory.
  const prune = () => {
    const keep = new Set();
    for (const h of ed.history) for (const g of h.list) if (g.s !== SILENCE) keep.add(g.s);
    for (const sid of [...audio.sources.keys()]) if (!keep.has(sid)) audio.sources.delete(sid);
  };

  const fmt = (f) => formatTime(f, audio.rate, settings.timeFormat);
  ed.fmt = fmt;
  ed.parse = (t) => parseTime(t, audio.rate, settings.timeFormat);

  // ---------------------------------------------------------------- Saving
  let saveTimer = 0, saving = null, dirty = false, closed = false;
  const setStatus = (t, bad = false) => { status.textContent = t; status.classList.toggle("bad", bad); };
  ed.save = async (version = null) => {
    clearTimeout(saveTimer);
    if (saving) { await saving; if (!dirty && !version) return; }
    dirty = false;
    setStatus("Saving…");
    saving = (async () => {
      doc.cursor = ed.cursor;
      const extra = { thumb: thumb() };
      if (version) extra.version = version;
      const p = await io.save(project.id, doc, audio, project.revision, extra);
      project.revision = p.revision;
      setStatus("Saved");
    })().catch((e) => { dirty = true; setStatus("Not saved: " + e.message, true); if (e.status === 409) toast("This project was changed in another tab. Reopen it to keep editing.", true); }).finally(() => { saving = null; });
    await saving;
  };
  const schedule = () => { dirty = true; setStatus("Edited"); clearTimeout(saveTimer); saveTimer = setTimeout(() => ed.save(), 1500); };
  const thumb = () => {
    if (!audio.length) return undefined;
    const c = el("canvas", { width: 300, height: 120 }), g = c.getContext("2d");
    g.fillStyle = getComputedStyle(document.body).getPropertyValue("--accent").trim();
    const cols = Array.from({ length: audio.channels }, (_, ch) => audio.columns(ch, 0, audio.length / 300, 300));
    for (let x = 0; x < 300; x++) {
      let lo = 0, hi = 0;
      for (const o of cols) { lo = Math.min(lo, o.min[x] || 0); hi = Math.max(hi, o.max[x] || 0); }
      g.fillRect(x, 60 - hi * 56, 1, Math.max(1, (hi - lo) * 56));
    }
    return c.toDataURL("image/png");
  };
  ed.saveSettings = () => { clearTimeout(ed.settingsTimer); ed.settingsTimer = setTimeout(() => api.putSettings(settings).catch((e) => toast("Settings not saved: " + e.message, true)), 600); };

  function changed() {
    ed.version++;
    prune();
    clampView();
    schedule();
    redraw();
    refresh();
  }

  // ---------------------------------------------------------------- Layout
  const wave = el("canvas", { className: "wave", tabIndex: 0, ariaLabel: "Waveform. Drag to select, click to place the cursor." });
  const overview = el("canvas", { className: "overview", ariaLabel: "Overview of the whole file" });
  const view = new WaveView(wave, overview);
  const meterCanvas = el("canvas", { className: "meters", title: "Levels. Click to reset the clip lights." });
  const timeBig = el("output", { className: "bigtime" });
  const selFields = ["Start", "End", "Length"].map((label) => el("input", { className: "timefield", ariaLabel: "Selection " + label.toLowerCase(), title: label }));
  const playBtn = button("", () => ed.toggle(), "tbtn play");
  playBtn.innerHTML = icons.play;
  playBtn.title = "Play / stop (Space)";
  const loopBtn = button("", () => ed.setLoop(!ed.loop), "tbtn");
  ed.setLoop = (on) => { ed.loop = on; loopBtn.classList.toggle("on", on); if (player.playing && player.src === ed.playSrc) ed.play(player.position()); };
  loopBtn.innerHTML = icons.loop; loopBtn.title = "Loop the selection (L)";
  const ib = (icon, title, fn) => { const b = button("", fn, "tbtn"); b.innerHTML = icons[icon]; b.title = title; b.ariaLabel = title; return b; };
  const speed = el("select", { title: "Playback speed (pitch kept)", ariaLabel: "Playback speed" }, ...[0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3].map((s) => el("option", { value: s, textContent: s + "×" })));
  speed.value = settings.speed;
  speed.onchange = () => { settings.speed = player.speed = +speed.value; ed.saveSettings(); if (player.playing) ed.play(player.position()); };
  player.speed = settings.speed;
  const rec = ib("rec", "Recording needs the UC-1 to serve apps over HTTPS; browsers block the microphone on plain HTTP.", () => toast("Recording needs HTTPS on the UC-1: browsers block the microphone on plain HTTP.", true));
  rec.classList.add("rec");
  const volume = el("input", { type: "range", min: 0, max: 1.5, step: 0.01, value: 1, title: "Monitor volume (not saved in the file)", ariaLabel: "Monitor volume" });
  volume.oninput = () => player.setVolume(+volume.value);
  const tool = el("select", { title: "What dragging in the spectral view selects", ariaLabel: "Spectral selection tool", hidden: true }, el("option", { value: "time", textContent: "Time selection" }), el("option", { value: "box", textContent: "Frequency box" }));

  const transport = el("div", { className: "transport" },
    el("div", { className: "group" }, ib("start", "Go to start (Home)", () => ed.seek(0)), ib("back", "Back 5 s (F9 rewinds)", () => ed.nudge(-5)), playBtn, ib("stop", "Stop (Esc)", () => ed.stop(true)), ib("fwd", "Forward 5 s", () => ed.nudge(5)), ib("end", "Go to end (End)", () => ed.seek(audio.length)), loopBtn, rec),
    timeBig,
    el("div", { className: "group sel" }, el("label", { textContent: "Selection" }), ...selFields),
    el("div", { className: "group" }, speed, el("label", { className: "vol" }, el("span", { textContent: "Vol" }), volume)),
    el("div", { className: "group zoom" }, tool, ib("zoomout", "Zoom out (−)", () => ed.zoom(2)), ib("zoomin", "Zoom in (=)", () => ed.zoom(0.5)), ib("fit", "Whole file (0)", () => ed.zoomFit()), ib("zoomsel", "Zoom to selection (Ctrl+0)", () => ed.zoomSel())));

  const menubar = el("nav", { className: "menus", ariaLabel: "Menus" });
  const name = el("input", { className: "title", value: project.name, maxLength: 200, ariaLabel: "Project name" });
  name.onchange = () => api.update(project.id, { name: name.value }).then(() => toast("Renamed")).catch((e) => toast(e.message, true));
  const searchBtn = button("Search commands", () => ed.run("search"), "searchbtn");
  searchBtn.title = "Ctrl+K";
  const side = el("aside", { className: "side" });
  const statusbar = el("footer", { className: "status" });
  const stage = el("div", { className: "stage" }, wave);
  const shell = el("div", { className: "editor" },
    el("div", { className: "top" }, button("‹ Library", () => { location.hash = ""; }), name, menubar, el("span", { className: "spacer" }), status, searchBtn, exportButton(() => ed.run("export"))),
    el("div", { className: "body" },
      el("div", { className: "wavecol" }, overview, stage, transport, meterCanvas),
      side),
    statusbar);
  root.replaceChildren(shell);
  ed.root = shell;

  // ---------------------------------------------------------------- Drawing
  let needDraw = true;
  const redraw = () => { needDraw = true; };
  ed.redraw = redraw;
  let col = colours();
  const themeQuery = matchMedia("(prefers-color-scheme: dark)");
  const onTheme = () => { col = colours(); redraw(); };
  themeQuery.addEventListener("change", onTheme);
  const width = () => wave.getBoundingClientRect().width || 800;
  function clampView() {
    const w = width();
    const maxSpp = Math.max(1, (audio.length || audio.rate) / w * 1.05);
    ed.view.spp = Math.min(Math.max(ed.view.spp, 1 / 64), maxSpp);
    ed.view.start = Math.max(0, Math.min(ed.view.start, Math.max(0, audio.length - w * ed.view.spp * 0.5)));
    if (ed.sel) ed.sel = [Math.max(0, Math.min(ed.sel[0], audio.length)), Math.max(0, Math.min(ed.sel[1], audio.length))];
    ed.cursor = Math.max(0, Math.min(ed.cursor, audio.length));
  }
  ed.zoom = (factor, at = null) => {
    const w = width();
    const anchor = at ?? (player.playing ? player.position() : ed.cursor);
    const ax = Math.max(0, Math.min(w, (anchor - ed.view.start) / ed.view.spp));
    ed.view.spp *= factor;
    clampView();
    ed.view.start = anchor - ax * ed.view.spp;
    clampView();
    redraw();
  };
  ed.zoomFit = () => { ed.view.spp = Math.max(1 / 64, (audio.length || audio.rate) / width()); ed.view.start = 0; clampView(); redraw(); };
  ed.zoomSel = () => {
    if (!ed.hasSel()) return ed.zoomFit();
    const [a, b] = ed.sel, pad = (b - a) * 0.05;
    ed.view.spp = (b - a + 2 * pad) / width(); ed.view.start = a - pad; clampView(); redraw();
  };
  ed.reveal = (f) => {
    const w = width() * ed.view.spp;
    if (f < ed.view.start || f > ed.view.start + w) { ed.view.start = f - w * 0.1; clampView(); }
    redraw();
  };

  const frame = () => {
    if (closed) return;
    requestAnimationFrame(frame);
    const playing = player.playing;
    const pos = playing && player.src === ed.playSrc ? player.position() : null;
    if (pos != null && settings.followPlay) {
      const w = width() * ed.view.spp;
      if (pos > ed.view.start + w * 0.95 || pos < ed.view.start) { ed.view.start = pos - w * 0.05; clampView(); needDraw = true; }
    }
    timeBig.textContent = fmt(pos ?? ed.cursor);
    if (needDraw || playing) {
      needDraw = false;
      view.draw({ audio, start: ed.view.start, spp: ed.view.spp, width: width(), sel: ed.hasSel() ? ed.sel : null, cursor: ed.cursor, playhead: pos, markers: doc.markers, colours: col, timeFormat: settings.timeFormat, spectral: ed.view.spectral, logFreq: ed.view.logFreq, fftSize: ed.view.fftSize, vzoom: ed.view.vzoom, spectralSel: ed.spectralSel, version: ed.version, activeMarker: ed.activeMarker });
    }
    drawMeters(meterCanvas, player, col, audio.channels);
    ed.onFrame?.();
  };

  // ---------------------------------------------------------------- Transport
  ed.playSrc = null;
  const docSrc = () => ({ read: (a, n) => audio.read(a, n), length: audio.length, rate: audio.rate, channels: audio.channels });
  let lastStop = null;
  ed.play = async (from = null, opts = {}) => {
    if (!audio.length) return;
    let start = from ?? ed.cursor;
    if (from == null && lastStop != null && lastStop === ed.cursor && settings.rewind > 0) start = Math.max(0, start - settings.rewind * audio.rate);
    const sel = ed.hasSel() ? ed.sel : null;
    let to = audio.length, loop = null;
    if (sel && start >= sel[0] && start < sel[1]) { if (ed.loop) loop = sel; else to = sel[1]; }
    if (start >= audio.length) start = sel ? sel[0] : 0;
    ed.playSrc = docSrc();
    try { await player.play(ed.playSrc, start, { loop: opts.loop ?? loop, to }); } catch (e) { toast(e.message, true); }
    playBtn.innerHTML = icons.pause;
  };
  ed.stop = (toCursor = false) => {
    const pos = player.playing && player.src === ed.playSrc ? player.position() : null;
    player.stop();
    if (pos != null && !toCursor) { ed.cursor = Math.min(pos, audio.length); lastStop = ed.cursor; }
    redraw();
  };
  ed.toggle = () => (player.playing ? ed.stop() : ed.play());
  ed.seek = (f) => {
    ed.cursor = Math.max(0, Math.min(audio.length, Math.round(f)));
    lastStop = null;
    if (player.playing && player.src === ed.playSrc) ed.play(ed.cursor);
    ed.reveal(ed.cursor);
  };
  ed.nudge = (secs) => ed.seek((player.playing && player.src === ed.playSrc ? player.position() : ed.cursor) + secs * audio.rate);
  const offPlayer = player.on(() => { playBtn.innerHTML = player.playing ? icons.pause : icons.play; if (!player.playing) redraw(); });

  // ---------------------------------------------------------------- Selection fields
  const showSel = () => {
    const s = ed.hasSel() ? ed.sel : [ed.cursor, ed.cursor];
    [s[0], s[1], s[1] - s[0]].forEach((v, i) => { if (document.activeElement !== selFields[i]) selFields[i].value = fmt(v); });
  };
  selFields.forEach((f, i) => {
    f.onchange = () => {
      try {
        const v = ed.parse(f.value);
        let [a, b] = ed.hasSel() ? ed.sel : [ed.cursor, ed.cursor];
        if (i === 0) a = v; else if (i === 1) b = v; else b = a + v;
        a = Math.max(0, Math.min(audio.length, a)); b = Math.max(0, Math.min(audio.length, b));
        if (b < a) [a, b] = [b, a];
        ed.sel = b > a ? [a, b] : null;
        ed.cursor = a;
        ed.reveal(a); refresh();
      } catch (e) { toast(e.message, true); showSel(); }
    };
    f.onkeydown = (e) => { if (e.key === "Enter") f.blur(); e.stopPropagation(); };
  });

  // ---------------------------------------------------------------- Mouse
  const frameAt = (clientX) => {
    const r = wave.getBoundingClientRect();
    return Math.round(ed.view.start + (clientX - r.left) * ed.view.spp);
  };
  const snap = (f, shift = false) => {
    f = Math.max(0, Math.min(audio.length, f));
    if (settings.snapMarkers && !shift) {
      const reach = 6 * ed.view.spp;
      for (const m of doc.markers) for (const t of [m.start, m.end]) if (Math.abs(t - f) < reach) return t;
      if (ed.cursor && Math.abs(ed.cursor - f) < reach) return ed.cursor;
    }
    if (settings.snapZero) return zeroCrossing(audio, f, Math.max(64, Math.round(4 * ed.view.spp)));
    return f;
  };
  let drag = null;
  wave.onpointerdown = (e) => {
    if (e.button !== 0) return;
    wave.focus();
    wave.setPointerCapture(e.pointerId);
    const r = wave.getBoundingClientRect(), y = e.clientY - r.top, x = e.clientX - r.left;
    const f = frameAt(e.clientX);
    if (y < RULER) {
      const m = doc.markers.find((m) => Math.abs((m.start - ed.view.start) / ed.view.spp - x) < 6 || (m.end > m.start && Math.abs((m.end - ed.view.start) / ed.view.spp - x) < 6));
      if (m) {
        const edge = m.end > m.start && Math.abs((m.end - ed.view.start) / ed.view.spp - x) < 6 ? "end" : "start";
        drag = { kind: "marker", m, edge, before: doc.markers.map((k) => ({ ...k })), moved: false };
        ed.activeMarker = m.id;
      } else {
        drag = { kind: "seek" };
        ed.seek(snap(f));
      }
      redraw();
      return;
    }
    if (ed.view.spectral && tool.value === "box") {
      const lane = view.lanes({ audio }, r.height).find((l) => y >= l.top && y < l.top + l.h) || view.lanes({ audio }, r.height)[0];
      const fq = view.yFreq(y, lane, { audio, logFreq: ed.view.logFreq });
      drag = { kind: "box", a: f, f0: fq, lane };
      ed.spectralSel = [f, f, fq, fq];
      ed.sel = null;
      return;
    }
    const near = (t) => ed.hasSel() && Math.abs((t - ed.view.start) / ed.view.spp - x) < 5;
    if (near(ed.sel?.[0])) drag = { kind: "edge", fixed: ed.sel[1] };
    else if (near(ed.sel?.[1])) drag = { kind: "edge", fixed: ed.sel[0] };
    else if (e.shiftKey) drag = { kind: "edge", fixed: f < (ed.hasSel() ? (ed.sel[0] + ed.sel[1]) / 2 : ed.cursor) ? (ed.hasSel() ? ed.sel[1] : ed.cursor) : (ed.hasSel() ? ed.sel[0] : ed.cursor) };
    else drag = { kind: "new", fixed: snap(f), x: e.clientX };
    ed.spectralSel = null;
    if (drag.kind === "edge") wave.onpointermove(e);
  };
  wave.onpointermove = (e) => {
    const r = wave.getBoundingClientRect(), x = e.clientX - r.left;
    if (!drag) {
      const y = e.clientY - r.top;
      const edge = ed.hasSel() && [ed.sel[0], ed.sel[1]].some((t) => Math.abs((t - ed.view.start) / ed.view.spp - x) < 5);
      wave.style.cursor = y < RULER ? "pointer" : edge ? "ew-resize" : "text";
      return;
    }
    // Scroll when dragging past the edges.
    if (x < 0) { ed.view.start += x * ed.view.spp * 0.2; clampView(); }
    if (x > r.width) { ed.view.start += (x - r.width) * ed.view.spp * 0.2; clampView(); }
    const f = Math.max(0, Math.min(audio.length, frameAt(e.clientX)));
    if (drag.kind === "seek") ed.seek(snap(f));
    else if (drag.kind === "marker") {
      drag.moved = true;
      const t = snap(f, true);
      if (drag.edge === "end") drag.m.end = Math.max(drag.m.start, t);
      else { const len = drag.m.end - drag.m.start; drag.m.start = t; if (len > 0) drag.m.end = t + len; else drag.m.end = t; }
    } else if (drag.kind === "box") {
      const fq = view.yFreq(e.clientY - r.top, drag.lane, { audio, logFreq: ed.view.logFreq });
      const a = Math.min(drag.a, f), b = Math.max(drag.a, f);
      ed.spectralSel = [a, b, Math.max(0, Math.min(drag.f0, fq)), Math.min(audio.rate / 2, Math.max(drag.f0, fq))];
      ed.sel = [a, b];
    } else {
      if (drag.kind === "new" && !drag.moved && Math.abs(e.clientX - drag.x) < 3) return;
      drag.moved = true;
      const t = snap(f, e.altKey);
      ed.sel = [Math.min(drag.fixed, t), Math.max(drag.fixed, t)];
      ed.cursor = ed.sel[0];
    }
    redraw(); showSel();
  };
  wave.onpointerup = () => {
    if (!drag) return;
    if (drag.kind === "new" && !drag.moved) {
      ed.sel = null;
      ed.seek(drag.fixed);
    } else if (drag.kind === "new" || drag.kind === "edge") {
      if (player.playing && player.src === ed.playSrc && ed.hasSel()) ed.play(ed.sel[0]);
    }
    if (drag.kind === "marker" && drag.moved) {
      const markers = doc.markers.map((m) => ({ ...m }));
      doc.markers = drag.before;
      ed.commit("Move marker", { markers }, drag.m.name);
    }
    drag = null;
    redraw(); refresh();
  };
  wave.ondblclick = (e) => {
    const r = wave.getBoundingClientRect();
    if (e.clientY - r.top < RULER) return;
    // Between the markers around the click, or the whole view.
    const f = frameAt(e.clientX);
    const times = [0, audio.length, ...doc.markers.flatMap((m) => [m.start, m.end])].sort((a, b) => a - b);
    const a = Math.max(...times.filter((t) => t <= f)), b = Math.min(...times.filter((t) => t > f));
    ed.sel = [a, b]; ed.cursor = a; redraw(); refresh();
  };
  wave.onwheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) ed.zoom(e.deltaY > 0 ? 1.25 : 0.8, frameAt(e.clientX));
    else if (e.altKey) { ed.view.vzoom = Math.max(1, Math.min(32, ed.view.vzoom * (e.deltaY > 0 ? 0.8 : 1.25))); redraw(); }
    else { ed.view.start += (e.deltaX || e.deltaY) * ed.view.spp; clampView(); redraw(); }
  };
  let ovDrag = false;
  const ovSeek = (e) => {
    const r = overview.getBoundingClientRect(), w = width() * ed.view.spp;
    ed.view.start = ((e.clientX - r.left) / r.width) * audio.length - w / 2;
    clampView(); redraw();
  };
  overview.onpointerdown = (e) => { ovDrag = true; overview.setPointerCapture(e.pointerId); ovSeek(e); };
  overview.onpointermove = (e) => ovDrag && ovSeek(e);
  overview.onpointerup = () => (ovDrag = false);
  meterCanvas.onclick = () => { player.clip = null; };

  // ---------------------------------------------------------------- Keys
  ed.commands = commands(ed);
  ed.run = (cmdId) => {
    const c = ed.commands.find((x) => x.id === cmdId);
    if (!c) return;
    if (c.enabled && !c.enabled()) return toast(c.why || "Not available now");
    Promise.resolve().then(() => c.run()).catch((e) => toast(e.message, true));
  };
  const onKey = (e) => {
    if (document.querySelector("dialog[open].modal") || e.defaultPrevented) return;
    const t = e.target;
    if (t.closest?.("input, select, textarea, [contenteditable]") && !(t.type === "range" || t.type === "checkbox")) return;
    const k = keyName(e);
    if (!k) return;
    const entry = Object.entries(ed.keys).find(([, v]) => v === k);
    if (!entry) return;
    e.preventDefault();
    ed.run(entry[0] === "redo2" ? "redo" : entry[0]);
  };
  document.addEventListener("keydown", onKey);
  const onResize = () => { clampView(); redraw(); };
  addEventListener("resize", onResize);
  const ro = new ResizeObserver(onResize);
  ro.observe(stage);

  // ---------------------------------------------------------------- Panels, menus
  const refreshPanels = panels(ed, side);
  const refresh = () => {
    showSel();
    refreshPanels();
    const sel = ed.hasSel() ? `Selected ${fmt(ed.sel[1] - ed.sel[0])}` : `Cursor ${fmt(ed.cursor)}`;
    statusbar.textContent = [`${audio.rate} Hz`, audio.channels === 1 ? "Mono" : "Stereo", `${doc.bits || 24}-bit source`, `Length ${fmt(audio.length)}`, sel, ed.view.spectral ? "Spectral view" : "Waveform view", settings.snapZero ? "Snap to zero crossings" : null, player.speed !== 1 ? `Speed ${player.speed}×` : null].filter(Boolean).join("  ·  ");
    tool.hidden = !ed.view.spectral;
  };
  ed.refresh = refresh;
  menus(ed, menubar);

  const onUnload = (e) => { if (dirty || saving) { ed.save(); e.preventDefault(); } };
  addEventListener("beforeunload", onUnload);

  requestAnimationFrame(() => { ed.zoomFit(); refresh(); setStatus("Saved"); frame(); wave.focus(); });
  if (audio.length > io.MAX_FRAMES_HINT) toast("This file is long: editing may be slow and use a lot of this browser's memory.", true);

  return async () => {
    closed = true;
    player.stop();
    document.removeEventListener("keydown", onKey);
    removeEventListener("resize", onResize);
    removeEventListener("beforeunload", onUnload);
    themeQuery.removeEventListener("change", onTheme);
    ro.disconnect();
    offPlayer();
    document.querySelectorAll("dialog").forEach((d) => d.remove());
    document.body.classList.remove("editing");
    if (dirty || saving) await ed.save();
  };
}

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const icons = {
  play: svg('<path d="M7 5v14l12-7z" class="fill"/>'),
  pause: svg('<path d="M7 5h4v14H7zM13 5h4v14h-4z" class="fill"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="1.5" class="fill"/>'),
  start: svg('<path d="M6 5v14M18 5 9 12l9 7z"/>'),
  end: svg('<path d="M18 5v14M6 5l9 7-9 7z"/>'),
  back: svg('<path d="M11 6 4 12l7 6zM20 6l-7 6 7 6z"/>'),
  fwd: svg('<path d="m13 6 7 6-7 6zM4 6l7 6-7 6z"/>'),
  loop: svg('<path d="M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4"/>'),
  rec: svg('<circle cx="12" cy="12" r="6" class="fill"/>'),
  zoomin: svg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8 11h6M11 8v6"/>'),
  zoomout: svg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8 11h6"/>'),
  fit: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  zoomsel: svg('<path d="M8 4H4v16h4M16 4h4v16h-4M9 12h6"/>'),
};
