// Every command: menus, shortcuts and command search all come from here.
import * as api from "./api.js";
import * as io from "./io.js";
import * as dsp from "./dsp.js";
import { el, button, toast, labelled, download, pick } from "./ui.js";
import { dialog } from "./dialog.js";
import { Audio, Source, slice, splice, silence, zeroCrossing, length as listLength, SILENCE } from "./model.js";
import { EFFECTS, byId, render, noisePrint, findSilence, findClipping, findClicks } from "./effects.js";
import { Loudness, TARGETS } from "./loudness.js";
import { openEffect, applyEffect, progressRun } from "./effectui.js";
import { keyName } from "./editor.js";
import { sha256, writeZip, hashBlob } from "./codecs.js";

const numberField = (value, min, max, step = "any") => el("input", { type: "number", value, min, max, step });
const opts = (pairs, value) => { const s = el("select", {}, ...pairs.map(([v, t]) => el("option", { value: v, textContent: t }))); if (value !== undefined) s.value = value; return s; };
const check = (text, checked = false) => { const c = el("input", { type: "checkbox", checked }); return [c, el("label", { className: "check" }, c, " " + text)]; };

export function commands(ed) {
  const { audio, doc, settings } = ed;
  const need = (fn, why) => ({ enabled: fn, why });
  const hasSel = need(() => ed.hasSel(), "Select some audio first");
  const hasAudio = need(() => audio.length > 0, "The file is empty");
  const stereo = need(() => audio.channels === 2, "Needs a stereo file");
  const sel = () => ed.range();

  // ---------------------------------------------------------------- Clipboard
  const copy = () => {
    const [a, b] = sel();
    const segs = slice(audio.list, a, b);
    const sources = new Map([...new Set(segs.map((g) => g.s))].filter((s) => s !== SILENCE).map((s) => [s, audio.sources.get(s)]));
    ed.clipboards.slots[ed.clipboards.current] = { segs, sources, rate: audio.rate, channels: audio.channels, frames: b - a, from: ed.project.name };
    toast(`Copied ${ed.fmt(b - a)} to clipboard ${ed.clipboards.current + 1}`);
    ed.refresh();
  };
  const clip = () => {
    const c = ed.clipboards.slots[ed.clipboards.current];
    if (!c) throw new Error(`Clipboard ${ed.clipboards.current + 1} is empty`);
    return c;
  };
  // The clipboard as data in this file's rate and channels.
  const clipData = async (c) => {
    const tmp = new Audio(c.rate, c.channels);
    for (const s of c.sources.values()) tmp.add(s);
    tmp.set(c.segs);
    let chs = tmp.read(0, c.frames);
    chs = io.remix(chs, audio.channels);
    return io.resampleTo(chs, c.rate, audio.rate);
  };
  // The clipboard as segments usable here (shares memory when it can).
  const clipSegs = async (c) => {
    if (c.rate !== audio.rate || c.channels !== audio.channels) {
      const chs = await clipData(c);
      return [{ s: ed.addSource(chs), o: 0, n: chs[0].length }];
    }
    const map = new Map();
    for (const [sid, src] of c.sources) {
      if (audio.sources.get(sid) === src) map.set(sid, sid);
      else { const nid = io.newId(); audio.add(new Source(nid, src.data, { kind: "render" })); map.set(sid, nid); }
    }
    return c.segs.map((g) => ({ ...g, s: g.s === SILENCE ? g.s : map.get(g.s) }));
  };
  const paste = async () => {
    const c = clip(), segs = await clipSegs(c);
    const [a, b] = ed.hasSel() ? ed.sel : [ed.cursor, ed.cursor];
    ed.commit("Paste", { list: splice(audio.list, a, b, segs), sel: [a, a + c.frames], cursor: a }, `clipboard ${ed.clipboards.current + 1} at ${ed.fmt(a)}`);
  };
  const mixPaste = () => {
    const c = clip();
    const mode = opts([["insert", "Insert"], ["overlap", "Overlap (mix)"], ["replace", "Replace"], ["modulate", "Modulate (multiply)"]], settings.mixMode || "overlap");
    const vol = numberField(0, -60, 12, 0.5), copies = numberField(1, 1, 100, 1), fade = numberField(10, 0, 5000, 1);
    dialog("Mix paste", [el("p", { className: "hint", textContent: `Clipboard ${ed.clipboards.current + 1}: ${ed.fmt(c.frames)} from “${c.from}”, at the cursor.` }), labelled("Mode", mode), labelled("Clipboard volume (dB)", vol), labelled("Copies in a row", copies), labelled("Crossfade at the edges (ms)", fade)], "Paste", async () => {
      settings.mixMode = mode.value;
      let data = await clipData(c);
      const k = Math.max(1, Math.round(+copies.value));
      if (k > 1) data = data.map((x) => { const y = new Float32Array(x.length * k); for (let i = 0; i < k; i++) y.set(x, i * x.length); return y; });
      const g = dsp.dbToGain(+vol.value), n = data[0].length, f = Math.min(n / 2, Math.round((+fade.value / 1000) * audio.rate));
      for (const x of data) for (let i = 0; i < n; i++) x[i] *= g * (f ? Math.min(1, i / f, (n - 1 - i) / f) : 1);
      const at = ed.hasSel() ? ed.sel[0] : ed.cursor;
      if (mode.value === "insert") return ed.replace(at, at, data, "Mix paste (insert)");
      if (mode.value === "replace") return ed.replace(at, Math.min(audio.length, at + n), data, "Mix paste (replace)");
      const end = Math.max(audio.length, at + n);
      const base = audio.read(at, Math.min(n, audio.length - at)).map((x) => { const y = new Float32Array(n); y.set(x); return y; });
      for (let ch = 0; ch < base.length; ch++) for (let i = 0; i < n; i++) base[ch][i] = mode.value === "overlap" ? base[ch][i] + data[ch][i] : base[ch][i] * data[ch][i];
      ed.replace(at, Math.min(end, at + n, audio.length), base, mode.value === "overlap" ? "Mix paste (overlap)" : "Mix paste (modulate)");
    });
  };

  // ---------------------------------------------------------------- Edits
  const del = () => { const [a, b] = ed.sel; ed.commit("Delete", { list: splice(audio.list, a, b), sel: null, cursor: a }, `${ed.fmt(a)}–${ed.fmt(b)}`); };
  const crop = () => {
    const [a, b] = ed.sel;
    const markers = doc.markers.filter((m) => m.end > a && m.start < b).map((m) => ({ ...m, start: Math.max(0, m.start - a), end: Math.max(0, Math.min(b, m.end) - a) }));
    ed.commit("Crop", { list: slice(audio.list, a, b), sel: null, cursor: 0, markers }, `kept ${ed.fmt(a)}–${ed.fmt(b)}`);
    ed.zoomFit();
  };
  const silenceSel = () => { const [a, b] = ed.sel; ed.commit("Silence", { list: splice(audio.list, a, b, [silence(b - a)]) }, `${ed.fmt(a)}–${ed.fmt(b)}`); };
  const insertSilence = () => {
    const secs = numberField(1, 0.001, 36000, 0.001);
    dialog("Insert silence", [labelled("Duration (seconds)", secs)], "Insert", () => {
      const n = Math.round(+secs.value * audio.rate);
      if (!(n > 0)) throw new Error("Type a duration");
      const at = ed.cursor;
      ed.commit("Insert silence", { list: splice(audio.list, at, at, [silence(n)]), sel: [at, at + n], markers: shiftMarkers(at, n) }, `${secs.value} s at ${ed.fmt(at)}`);
    });
  };
  const shiftMarkers = (at, n) => doc.markers.map((m) => ({ ...m, start: m.start >= at ? m.start + n : m.start, end: m.end >= at ? m.end + n : m.end }));
  const bleep = () => {
    const [a, b] = ed.sel, n = b - a, x = dsp.tone({ freq: 1000, amp: dsp.dbToGain(-12) }, n, audio.rate), r = Math.min(n / 2, audio.rate * 0.005);
    for (let i = 0; i < n; i++) x[i] *= Math.min(1, i / r, (n - 1 - i) / r);
    ed.replace(a, b, Array.from({ length: audio.channels }, () => x.slice()), "Bleep");
  };
  const zeroSel = () => {
    const [a, b] = ed.sel;
    ed.sel = [zeroCrossing(audio, a), zeroCrossing(audio, b)];
    ed.redraw(); ed.refresh();
  };
  const fade = (direction) => applyEffect(ed, byId.fade, { direction, shape: settings.fadeShape || "cosine" });

  const generate = (kind) => {
    const dur = numberField(kind === "dtmf" ? "" : 5, 0.001, 36000, 0.001), amp = numberField(-12, -96, 0, 0.5);
    const fields = [];
    const colour = opts([["white", "White"], ["pink", "Pink"], ["brown", "Brown"], ["grey", "Grey (approximate)"]], "pink");
    const wave = opts([["sine", "Sine"], ["square", "Square"], ["sawtooth", "Sawtooth"], ["triangle", "Triangle"]]);
    const f1 = numberField(1000, 1, audio.rate / 2, 0.1), f2 = numberField("", 0, audio.rate / 2, 0.1);
    const [logC, logL] = check("Sweep in octaves (logarithmic)", true);
    const digits = el("input", { value: "0123456789", maxLength: 200 }), toneMs = numberField(100, 20, 2000, 1), gapMs = numberField(60, 0, 2000, 1);
    const [repC, repL] = check("Replace the selection", false);
    if (kind === "noise") fields.push(labelled("Colour", colour), labelled("Duration (seconds)", dur));
    if (kind === "tone") fields.push(labelled("Wave", wave), labelled("Frequency (Hz)", f1), labelled("Sweep to (Hz, empty for none)", f2), logL, labelled("Duration (seconds)", dur));
    if (kind === "dtmf") fields.push(labelled("Digits", digits), labelled("Tone (ms)", toneMs), labelled("Gap (ms)", gapMs));
    fields.push(labelled("Level (dBFS)", amp));
    if (ed.hasSel()) fields.push(repL);
    dialog({ noise: "Generate noise", tone: "Generate tone", dtmf: "Generate DTMF tones" }[kind], fields, "Generate", () => {
      const a = dsp.dbToGain(+amp.value), rate = audio.rate;
      let x;
      if (kind === "dtmf") x = dsp.dtmf(digits.value, +toneMs.value, +gapMs.value, a, rate);
      else {
        const n = Math.round(+dur.value * rate);
        if (!(n > 0)) throw new Error("Type a duration");
        x = kind === "noise" ? dsp.noise(colour.value, n, a, Date.now() & 0xffff) : dsp.tone({ wave: wave.value, freq: +f1.value, to: +f2.value || 0, amp: a, log: logC.checked }, n, rate);
      }
      const chs = Array.from({ length: audio.channels }, (_, c) => (kind === "noise" && c ? dsp.noise(colour.value, x.length, a, (Date.now() + 77) & 0xffff) : x.slice()));
      const [s, e] = repC.checked && ed.hasSel() ? ed.sel : [ed.cursor, ed.cursor];
      ed.replace(s, e, chs, "Generate " + kind, `${x.length} frames`);
    });
  };

  const convert = () => {
    const rate = opts([8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000].map((r) => [r, r + " Hz"]), audio.rate);
    const ch = opts([[1, "Mono"], [2, "Stereo"]], audio.channels);
    dialog("Convert sample type", [labelled("Sample rate", rate), labelled("Channels", ch), el("p", { className: "hint", textContent: "Bit depth and dither are chosen when you export; editing always uses 32-bit float." })], "Convert", async () => {
      const to = +rate.value, nch = +ch.value;
      if (to === audio.rate && nch === audio.channels) return;
      await progressRun(ed, "Converting…", async () => {
        let chs = audio.read(0, audio.length);
        chs = io.remix(chs, nch);
        chs = await io.resampleTo(chs, audio.rate, to);
        const k = to / audio.rate;
        const sid = io.newId();
        audio.add(new Source(sid, chs, { kind: "render" }));
        ed.commit("Convert sample type", { rate: to, channels: nch, list: [{ s: sid, o: 0, n: chs[0].length }], sel: null, cursor: Math.round(ed.cursor * k), markers: doc.markers.map((m) => ({ ...m, start: Math.round(m.start * k), end: Math.round(m.end * k) })) }, `${to} Hz, ${nch === 1 ? "mono" : "stereo"}`);
        ed.zoomFit();
      });
    });
  };

  // ---------------------------------------------------------------- Files
  const exportDialog = (mode = "all") => {
    const fmtSel = opts(Object.entries(io.FORMATS).map(([k, f]) => [k, f.label]), settings.exportFormat || "wav");
    const depth = el("select");
    const fillDepth = () => { depth.replaceChildren(...io.FORMATS[fmtSel.value].depths.map(([v, t]) => el("option", { value: v, textContent: t }))); depth.value = String(settings.exportDepth || (fmtSel.value === "flac" ? 16 : 24)); if (!depth.value) depth.selectedIndex = 0; };
    fmtSel.onchange = fillDepth; fillDepth();
    const dither = opts([["tpdf", "Triangular (TPDF)"], ["shaped", "TPDF with noise shaping"], ["none", "None (truncate)"]], settings.exportDither || "tpdf");
    const rate = opts([["", `Same (${audio.rate} Hz)`], ...[8000, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000].map((r) => [r, r + " Hz"])], "");
    const ch = opts([["", `Same (${audio.channels === 1 ? "mono" : "stereo"})`], [1, "Mono"], [2, "Stereo"]], "");
    const ranges = doc.markers.filter((m) => m.end > m.start);
    const what = opts([["all", "Whole file"], ...(ed.hasSel() ? [["sel", "Selection"]] : []), ...(ranges.length ? [["ranges", `Each range marker (${ranges.length} files in a ZIP)`]] : [])], mode === "ranges" && ranges.length ? "ranges" : mode === "sel" && ed.hasSel() ? "sel" : "all");
    const target = opts([["", "Leave as is"], ...TARGETS.map((t, i) => [i, `${t.name}: ${t.lufs} LUFS, ${t.peak} dBTP`])], doc.target != null ? "" : "");
    const [metaC, metaL] = check("Write title, artist and other details into the file", settings.exportMeta !== false);
    const fname = el("input", { value: ed.project.name, maxLength: 200 });
    dialog("Export audio", [labelled("File name", fname), labelled("Audio", what), labelled("Format", fmtSel), labelled("Bit depth", depth), labelled("Dither (when reducing bit depth)", dither), labelled("Sample rate", rate), labelled("Channels", ch), labelled("Loudness", target), metaL,
      el("p", { className: "hint", textContent: "MP3, Ogg, Opus and AAC export are not available yet." })], "Export", async () => {
      Object.assign(settings, { exportFormat: fmtSel.value, exportDepth: depth.value, exportDither: dither.value, exportMeta: metaC.checked });
      ed.saveSettings();
      const f = io.FORMATS[fmtSel.value];
      const jobs = what.value === "ranges" ? ranges.map((m) => [m.name, m.start, m.end]) : [[fname.value || "audio", ...(what.value === "sel" ? ed.sel : [0, audio.length])]];
      await progressRun(ed, "Exporting…", async (progress) => {
        const files = [];
        for (const [name, a, b] of jobs) {
          const t = target.value === "" ? null : TARGETS[+target.value];
          const prep = await io.prepare(audio.read(a, b - a), audio.rate, { channels: +ch.value || 0, toRate: +rate.value || 0, target: t, progress });
          const blob = io.encode(fmtSel.value, prep.chs, prep.rate, { depth: depth.value, dither: dither.value, meta: metaC.checked ? doc.meta : null });
          const file = `${name.replace(/[\\/:*?"<>|]+/g, "_")}.${f.ext}`;
          files.push({ name: file, blob, report: prep.report });
        }
        let out, outName;
        if (files.length === 1) { out = files[0].blob; outName = files[0].name; }
        else { out = writeZip(await Promise.all(files.map(async (x) => ({ name: x.name, data: new Uint8Array(await x.blob.arrayBuffer()) })))); outName = `${fname.value || "ranges"}.zip`; }
        const hash = await hashBlob(out);
        download(outName, out, out.type);
        const r = files[0].report;
        ed.log("Export", `${outName}, ${f.label} ${depth.value}, ${gainNote(r)}SHA-256 ${hash}`);
        ed.lastExport = { name: outName, sha256: hash };
        ed.save(); ed.refresh();
        toast(`Exported ${outName}`);
      });
    });
    const gainNote = (r) => (r ? `loudness gain ${r.gain.toFixed(2)} dB, ` : "");
  };

  const markersCsv = () => {
    const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const rows = [["Name", "Start", "Duration", "Type", "Description"].join(",")];
    for (const m of [...doc.markers].sort((a, b) => a.start - b.start)) rows.push([q(m.name), q(ed.fmt(m.start)), q(ed.fmt(m.end - m.start)), m.type, q(m.note || "")].join(","));
    download(`${ed.project.name} markers.csv`, rows.join("\r\n") + "\r\n", "text/csv");
  };
  const report = () => {
    const o = doc.sources[doc.original];
    const lines = [`Edit report: ${ed.project.name}`, `Written ${new Date().toISOString()} by UC-1 Audio Editor.`, "Times come from this computer's clock. The UC-1 has no trusted clock, so they prove nothing on their own.", "This report is not signed.", "",
      o ? `Original: ${o.name}, ${o.format}, ${o.rate} Hz, ${o.size} bytes\nOriginal SHA-256: ${o.sha256}` : "Original: none (started blank)", ed.lastExport ? `Last export: ${ed.lastExport.name}\nExport SHA-256: ${ed.lastExport.sha256}` : "", "", "Operations:",
      ...doc.log.map((e, i) => `${String(i + 1).padStart(4)}  ${e.t}  ${e.op}${e.detail ? ": " + e.detail : ""}`)];
    download(`${ed.project.name} edit report.txt`, lines.join("\n") + "\n", "text/plain");
  };
  const newFromSel = async () => {
    const [a, b] = sel();
    const chs = audio.read(a, b - a);
    const id = await io.projectFromAudio(`${ed.project.name} (excerpt)`, chs, audio.rate, doc.meta, ed.project.folder || "");
    toast("Made a new file from the selection");
    location.hash = id;
  };
  const appendFile = async () => {
    const file = await pick("audio/*,video/*,.wav,.aif,.aiff,.flac,.ogg,.opus,.mp3,.m4a");
    if (!file) return;
    await progressRun(ed, "Adding the file…", async () => {
      const d = await io.decode(new Uint8Array(await file.arrayBuffer()), file.name);
      let chs = io.remix(d.data, audio.channels);
      chs = await io.resampleTo(chs, d.rate, audio.rate);
      const at = audio.length;
      ed.replace(at, at, chs, "Append file", `${file.name} (${d.format}, SHA-256 ${sha256(new Uint8Array(await file.arrayBuffer()))})`);
    });
  };
  const versions = async () => {
    const list = await api.versions(ed.project.id);
    const body = list.length ? list.map((v) => el("div", { className: "row between" }, el("span", { textContent: `${v.label || "Version " + v.n} · ${new Date(v.updated).toLocaleString()}` }), button("Restore", async () => {
      await ed.save("Before restoring " + (v.label || v.n));
      const old = await api.version(ed.project.id, v.n);
      const cur = await api.get(ed.project.id);
      await api.update(ed.project.id, { content: old.content, blobs: old.blobs, revision: cur.revision });
      location.reload();
    }))) : [el("p", { className: "hint", textContent: "No saved versions yet. Use File › Save a version." })];
    dialog("Versions", body, null, () => {});
  };
  const saveVersion = () => {
    const label = el("input", { value: new Date().toLocaleString(), maxLength: 200 });
    dialog("Save a version", [labelled("Label", label), el("p", { className: "hint", textContent: "The last 20 versions are kept on the UC-1." })], "Save", async () => { await ed.save(label.value || "Version"); toast("Version saved"); });
  };

  // ---------------------------------------------------------------- Analysis
  const statistics = async () => {
    const [a, b] = sel(), n = b - a;
    await progressRun(ed, "Measuring…", async (progress) => {
      const win = Math.round(audio.rate * 0.05);
      const st = Array.from({ length: audio.channels }, () => ({ peak: 0, min: Infinity, max: -Infinity, sum: 0, sq: 0, clip: 0, rmsMin: Infinity, rmsMax: 0, w: 0, ws: 0 }));
      for (let at = 0; at < n; at += 1 << 16) {
        const chs = audio.read(a + at, Math.min(1 << 16, n - at));
        chs.forEach((x, c) => {
          const s = st[c];
          for (const v of x) {
            if (v < s.min) s.min = v; if (v > s.max) s.max = v;
            s.sum += v; s.sq += v * v; if (Math.abs(v) >= 0.999) s.clip++;
            s.ws += v * v;
            if (++s.w === win) { const r = Math.sqrt(s.ws / win); if (r > 1e-5) s.rmsMin = Math.min(s.rmsMin, r); s.rmsMax = Math.max(s.rmsMax, r); s.w = 0; s.ws = 0; }
          }
        });
        await progress(at / n);
      }
      const db = (v) => (Number.isFinite(v) && v > 0 ? dsp.gainToDb(v).toFixed(2) + " dB" : "−∞");
      const rows = [["", ...st.map((_, c) => (audio.channels === 1 ? "Mono" : c ? "Right" : "Left"))],
        ["Peak", ...st.map((s) => db(Math.max(Math.abs(s.min), Math.abs(s.max))))],
        ["Lowest sample", ...st.map((s) => s.min.toFixed(4))], ["Highest sample", ...st.map((s) => s.max.toFixed(4))],
        ["Total RMS", ...st.map((s) => db(Math.sqrt(s.sq / n)))], ["Loudest 50 ms RMS", ...st.map((s) => db(s.rmsMax))], ["Quietest 50 ms RMS", ...st.map((s) => db(s.rmsMin))],
        ["Dynamic range", ...st.map((s) => (s.rmsMax > 0 && Number.isFinite(s.rmsMin) ? (dsp.gainToDb(s.rmsMax) - dsp.gainToDb(s.rmsMin)).toFixed(2) + " dB" : "–"))],
        ["DC offset", ...st.map((s) => ((s.sum / n) * 100).toFixed(4) + " %")], ["Samples at full scale", ...st.map((s) => String(s.clip))]];
      dialog("Amplitude statistics", [el("p", { className: "hint", textContent: `${ed.hasSel() ? "Selection" : "Whole file"}, ${ed.fmt(n)}` }), el("table", { className: "stats" }, ...rows.map((r, i) => el("tr", {}, ...r.map((c) => el(i ? "td" : "th", { textContent: c })))))], null, () => {});
    });
  };

  const deleteSilence = () => {
    const thr = numberField(-50, -96, -10, 1), min = numberField(800, 50, 60000, 10), keep = numberField(250, 0, 5000, 10);
    dialog("Delete silence", [el("p", { className: "hint", textContent: "Shortens every quiet stretch, in the selection or the whole file." }), labelled("Quieter than (dBFS)", thr), labelled("For at least (ms)", min), labelled("Leave this much (ms)", keep)], "Delete", async () => {
      const [a, b] = sel();
      const found = findSilence(audio.read(a, b - a), audio.rate, +thr.value, +min.value);
      const k = Math.round((+keep.value / 1000) * audio.rate);
      let list = audio.list, removed = 0;
      for (const [s, e] of [...found].reverse()) {
        const cut0 = a + s + Math.floor(k / 2), cut1 = a + e - Math.ceil(k / 2);
        if (cut1 > cut0) { list = splice(list, cut0, cut1); removed += cut1 - cut0; }
      }
      if (!removed) return toast("No silence found with those settings");
      ed.commit("Delete silence", { list, sel: null }, `${found.length} stretches, ${ed.fmt(removed)} removed`);
      toast(`Removed ${ed.fmt(removed)} from ${found.length} quiet stretches`);
    });
  };

  const capturePrint = () => {
    const [a, b] = ed.sel;
    ed.print = noisePrint(audio.read(a, b - a));
    ed.printInfo = `${ed.fmt(b - a)} at ${ed.fmt(a)}`;
    toast("Noise print captured. Now select what to clean and open Noise reduction.");
    ed.refresh();
  };

  const spectralBox = (gainDb) => async () => {
    const [a, b, f0, f1] = ed.spectralSel;
    await progressRun(ed, "Processing…", async (progress) => {
      const pad = 1024, s = Math.max(0, a - pad), e = Math.min(audio.length, b + pad);
      const fx = { id: "box", name: "Frequency box", params: [], whole: async (chs, p, info, pr) => {
        const size = 2048, hop = size / 4, g = dsp.dbToGain(gainDb), lo = Math.floor((f0 / audio.rate) * size), hi = Math.ceil((f1 / audio.rate) * size);
        const { fft, hann } = dsp, win = hann(size), len = chs[0].length, out = chs.map(() => new Float32Array(len));
        const re = new Float64Array(size), im = new Float64Array(size);
        for (let c = 0; c < chs.length; c++) {
          for (let at = -size; at < len; at += hop) {
            for (let i = 0; i < size; i++) { const k = at + i; re[i] = k >= 0 && k < len ? chs[c][k] * win[i] : 0; im[i] = 0; }
            fft(re, im);
            const centre = at + size / 2, inside = centre >= a - s && centre < b - s;
            if (inside) for (let k = lo; k <= hi && k <= size / 2; k++) { re[k] *= g; im[k] *= g; if (k) { re[size - k] *= g; im[size - k] *= g; } }
            fft(re, im, true);
            for (let i = 0; i < size; i++) { const k = at + i; if (k >= 0 && k < len) out[c][k] += (re[i] * win[i]) / 1.5; }
          }
          await pr(c / chs.length);
        }
        return out;
      } };
      const out = await render(fx, {}, ed.reader(s, e), { rate: audio.rate, channels: audio.channels }, progress);
      ed.replace(s, e, out, gainDb < -70 ? "Delete frequency box" : "Attenuate frequency box", `${Math.round(f0)}–${Math.round(f1)} Hz, ${ed.fmt(a)}–${ed.fmt(b)}`);
      ed.sel = [a, b];
    });
  };

  // ---------------------------------------------------------------- Markers
  const addMarker = (type) => {
    const range = type === "range" && ed.hasSel();
    if (type === "range" && !range) throw new Error("Select the range first");
    const count = doc.markers.filter((m) => m.type === type).length + 1;
    const m = { id: io.newId(), type, name: `${type === "chapter" ? "Chapter" : type === "range" ? "Range" : "Marker"} ${count}`, start: range ? ed.sel[0] : ed.cursor, end: range ? ed.sel[1] : ed.cursor, note: "" };
    ed.activeMarker = m.id;
    ed.commit("Add marker", { markers: [...doc.markers.map((x) => ({ ...x })), m] }, m.name);
  };
  const jumpMarker = (dir) => {
    const times = [...new Set(doc.markers.flatMap((m) => [m.start, m.end]))].sort((a, b) => a - b);
    const t = dir > 0 ? times.find((x) => x > ed.cursor) : [...times].reverse().find((x) => x < ed.cursor);
    if (t !== undefined) ed.seek(t);
  };

  // ---------------------------------------------------------------- Preferences
  const preferences = () => {
    const tf = opts([["time", "Minutes:seconds.ms"], ["seconds", "Seconds"], ["samples", "Samples"], ["smpte30", "SMPTE 30 fps"], ["smpte25", "SMPTE 25 fps"], ["smpte24", "SMPTE 24 fps"]], settings.timeFormat);
    const rw = numberField(settings.rewind, 0, 30, 0.5);
    const [fC, fL] = check("Scroll to follow playback", settings.followPlay);
    const [mC, mL] = check("Snap to markers and the cursor", settings.snapMarkers);
    const [zC, zL] = check("Snap selections to zero crossings", settings.snapZero);
    const fadeShape = opts([["linear", "Linear"], ["log", "Logarithmic"], ["cosine", "Cosine (S-curve)"], ["equal", "Equal power"]], settings.fadeShape || "cosine");
    const keyRows = cmds.filter((c) => c.key !== false).map((c) => {
      const f = el("input", { value: ed.keys[c.id] || "", placeholder: "none", className: "keyfield", readOnly: true, ariaLabel: "Shortcut for " + c.label });
      f.onkeydown = (e) => { e.preventDefault(); e.stopPropagation(); if (e.key === "Backspace") { f.value = ""; return; } const k = keyName(e); if (k) f.value = k; };
      return [c.id, f, el("div", { className: "keyrow" }, el("span", { textContent: c.label }), f)];
    });
    dialog("Preferences", [labelled("Time display", tf), labelled("Rewind when playback resumes (seconds)", rw), fL, mL, zL, labelled("Fade shape for Fade in / Fade out", fadeShape),
      el("h3", { textContent: "Keyboard shortcuts" }), el("p", { className: "hint", textContent: "Click a field and press the keys. Foot pedals that type keys work here too. Backspace clears." }),
      el("div", { className: "keys" }, ...keyRows.map((r) => r[2]))], "Save", () => {
      Object.assign(settings, { timeFormat: tf.value, rewind: +rw.value, followPlay: fC.checked, snapMarkers: mC.checked, snapZero: zC.checked, fadeShape: fadeShape.value });
      const keys = {};
      for (const [id, f] of keyRows) { keys[id] = f.value; }
      const seen = {};
      for (const [id, k] of Object.entries(keys)) { if (!k) continue; if (seen[k]) throw new Error(`${k} is used twice`); seen[k] = id; }
      Object.assign(ed.keys, keys);
      settings.keys = keys;
      ed.saveSettings(); ed.redraw(); ed.refresh();
    }, { wide: true });
  };

  const search = () => {
    const input = el("input", { type: "search", placeholder: "Type a command", ariaLabel: "Search commands" });
    const list = el("div", { className: "results" });
    let shown = [], pickIndex = 0;
    const draw = () => {
      const q = input.value.toLowerCase().trim();
      shown = cmds.filter((c) => c.id !== "search" && (c.label + " " + (c.menu || "")).toLowerCase().includes(q)).slice(0, 40);
      pickIndex = Math.min(pickIndex, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.map((c, i) => { const b = el("button", { type: "button", className: i === pickIndex ? "on" : "", onclick: () => { close(); ed.run(c.id); } }, el("span", { textContent: c.label }), el("small", { textContent: c.menu || "" }), el("kbd", { textContent: ed.keys[c.id] || "" })); return b; }));
    };
    input.oninput = () => { pickIndex = 0; draw(); };
    input.onkeydown = (e) => {
      if (e.key === "ArrowDown") { pickIndex = Math.min(shown.length - 1, pickIndex + 1); draw(); e.preventDefault(); }
      if (e.key === "ArrowUp") { pickIndex = Math.max(0, pickIndex - 1); draw(); e.preventDefault(); }
      if (e.key === "Enter" && shown[pickIndex]) { e.preventDefault(); close(); ed.run(shown[pickIndex].id); }
    };
    const close = dialog("Commands", [input, list], null, () => {}, { search: true });
    draw();
    input.focus();
  };

  // ---------------------------------------------------------------- The list
  const fx = (id) => ({ id: "fx." + id, label: byId[id].name + "…", menu: menuOf(byId[id]), run: () => openEffect(ed, byId[id]), ...(byId[id].stereo ? stereo : hasAudio) });
  const cmds = [
    // File
    { id: "export", label: "Export…", menu: "File", run: () => exportDialog(), ...hasAudio },
    { id: "exportSel", label: "Export selection…", menu: "File", run: () => exportDialog("sel"), ...hasSel },
    { id: "exportRanges", label: "Export each range marker…", menu: "File", run: () => exportDialog("ranges"), enabled: () => doc.markers.some((m) => m.end > m.start), why: "Add range markers first" },
    { id: "newFromSel", label: "New file from selection", menu: "File", run: newFromSel, ...hasSel },
    { id: "append", label: "Append a file…", menu: "File", run: appendFile },
    { id: "saveVersion", label: "Save a version…", menu: "File", run: saveVersion },
    { id: "versions", label: "Versions…", menu: "File", run: versions },
    { id: "convert", label: "Convert sample type…", menu: "File", run: convert, ...hasAudio },
    { id: "markersCsv", label: "Export markers as CSV", menu: "File", run: markersCsv, enabled: () => doc.markers.length > 0, why: "There are no markers" },
    { id: "report", label: "Export edit report", menu: "File", run: report },
    { id: "preferences", label: "Preferences and shortcuts…", menu: "File", run: preferences },
    { id: "close", label: "Close", menu: "File", run: () => (location.hash = "") },
    // Edit
    { id: "undo", label: "Undo", menu: "Edit", run: ed.undo, enabled: () => ed.at > 0, why: "Nothing to undo" },
    { id: "redo", label: "Redo", menu: "Edit", run: ed.redo, enabled: () => ed.at < ed.history.length - 1, why: "Nothing to redo" },
    { id: "repeat", label: "Repeat last effect", menu: "Edit", run: () => applyEffect(ed, ed.lastEffect.effect, ed.lastEffect.params), enabled: () => !!ed.lastEffect, why: "No effect applied yet" },
    { id: "cut", label: "Cut", menu: "Edit", run: () => { copy(); del(); }, ...hasSel },
    { id: "copy", label: "Copy", menu: "Edit", run: copy, ...hasAudio },
    { id: "paste", label: "Paste", menu: "Edit", run: paste, enabled: () => !!ed.clipboards.slots[ed.clipboards.current], why: "The clipboard is empty" },
    { id: "mixpaste", label: "Mix paste…", menu: "Edit", run: mixPaste, enabled: () => !!ed.clipboards.slots[ed.clipboards.current], why: "The clipboard is empty" },
    ...[0, 1, 2, 3, 4].map((i) => ({ id: "clip" + (i + 1), label: `Use clipboard ${i + 1}`, menu: "Edit", run: () => { ed.clipboards.current = i; toast(`Clipboard ${i + 1}${ed.clipboards.slots[i] ? "" : " (empty)"}`); ed.refresh(); } })),
    { id: "delete", label: "Delete", menu: "Edit", run: del, ...hasSel },
    { id: "crop", label: "Crop (keep the selection)", menu: "Edit", run: crop, ...hasSel },
    { id: "silence", label: "Silence", menu: "Edit", run: silenceSel, ...hasSel },
    { id: "insertSilence", label: "Insert silence…", menu: "Edit", run: insertSilence },
    { id: "selectAll", label: "Select all", menu: "Edit", run: () => { ed.sel = [0, audio.length]; ed.redraw(); ed.refresh(); } },
    { id: "deselect", label: "Select nothing", menu: "Edit", run: () => { ed.sel = null; ed.spectralSel = null; ed.redraw(); ed.refresh(); } },
    { id: "toStartSel", label: "Extend selection to the start", menu: "Edit", run: () => { const b = ed.hasSel() ? ed.sel[1] : ed.cursor; ed.sel = [0, b]; ed.redraw(); ed.refresh(); } },
    { id: "toEndSel", label: "Extend selection to the end", menu: "Edit", run: () => { const a = ed.hasSel() ? ed.sel[0] : ed.cursor; ed.sel = [a, audio.length]; ed.redraw(); ed.refresh(); } },
    { id: "zeroSel", label: "Move selection edges to zero crossings", menu: "Edit", run: zeroSel, ...hasSel },
    { id: "snapZero", label: "Snap to zero crossings (on/off)", menu: "Edit", run: () => { settings.snapZero = !settings.snapZero; ed.saveSettings(); ed.refresh(); toast(settings.snapZero ? "Snapping to zero crossings" : "Not snapping to zero crossings"); } },
    { id: "fadeIn", label: "Fade in", menu: "Edit", run: () => fade("in"), ...hasSel },
    { id: "fadeOut", label: "Fade out", menu: "Edit", run: () => fade("out"), ...hasSel },
    { id: "reverse", label: "Reverse", menu: "Edit", run: () => applyEffect(ed, byId.reverse, {}), ...hasAudio },
    { id: "invert", label: "Invert", menu: "Edit", run: () => applyEffect(ed, byId.invert, {}), ...hasAudio },
    { id: "bleep", label: "Bleep (replace with a 1 kHz tone)", menu: "Edit", run: bleep, ...hasSel },
    { id: "mute", label: "Mute (same as Silence)", menu: "Edit", run: silenceSel, ...hasSel },
    { id: "deleteSilence", label: "Delete silence…", menu: "Edit", run: deleteSilence, ...hasAudio },
    // Effects and restoration
    { id: "normalize", label: "Normalise to −0.1 dB", menu: "Effects", run: () => applyEffect(ed, byId.normalize, { target: -0.1 }), ...hasAudio },
    ...EFFECTS.filter((e) => !["reverse", "invert"].includes(e.id)).map((e) => fx(e.id)),
    { id: "capturePrint", label: "Capture noise print", menu: "Restore", run: capturePrint, ...need(() => ed.hasSel() && ed.sel[1] - ed.sel[0] > audio.rate * 0.05, "Select at least 50 ms of noise on its own") },
    { id: "boxAttenuate", label: "Attenuate the frequency box by 18 dB", menu: "Restore", run: spectralBox(-18), ...need(() => !!ed.spectralSel && ed.spectralSel[1] > ed.spectralSel[0], "Draw a frequency box in the spectral view first") },
    { id: "boxDelete", label: "Delete the frequency box", menu: "Restore", run: spectralBox(-90), ...need(() => !!ed.spectralSel && ed.spectralSel[1] > ed.spectralSel[0], "Draw a frequency box in the spectral view first") },
    // Generate
    { id: "genNoise", label: "Noise…", menu: "Generate", run: () => generate("noise") },
    { id: "genTone", label: "Tone or sweep…", menu: "Generate", run: () => generate("tone") },
    { id: "genDtmf", label: "DTMF tones…", menu: "Generate", run: () => generate("dtmf") },
    { id: "genSilence", label: "Silence…", menu: "Generate", run: insertSilence },
    // Analyse
    { id: "loudness", label: "Loudness…", menu: "Analyse", run: () => ed.showPanel("analysis", "loudness") },
    { id: "statistics", label: "Amplitude statistics", menu: "Analyse", run: statistics, ...hasAudio },
    { id: "frequency", label: "Frequency analysis", menu: "Analyse", run: () => ed.showPanel("analysis", "frequency") },
    { id: "diagnostics", label: "Find clicks, clipping and silence", menu: "Analyse", run: () => ed.showPanel("analysis", "diagnostics") },
    // Markers
    { id: "marker", label: "Add a marker at the cursor", menu: "Markers", run: () => addMarker("cue") },
    { id: "rangeMarker", label: "Add a range marker from the selection", menu: "Markers", run: () => addMarker("range"), ...hasSel },
    { id: "chapter", label: "Add a chapter marker", menu: "Markers", run: () => addMarker("chapter") },
    { id: "nextMarker", label: "Next marker", menu: "Markers", run: () => jumpMarker(1) },
    { id: "prevMarker", label: "Previous marker", menu: "Markers", run: () => jumpMarker(-1) },
    { id: "markersPanel", label: "Show markers", menu: "Markers", run: () => ed.showPanel("markers") },
    // View
    { id: "spectral", label: "Spectral view (on/off)", menu: "View", run: () => { ed.view.spectral = !ed.view.spectral; ed.redraw(); ed.refresh(); } },
    { id: "logFreq", label: "Logarithmic frequency scale (on/off)", menu: "View", run: () => { ed.view.logFreq = !ed.view.logFreq; ed.redraw(); } },
    { id: "fftSize", label: "Spectral resolution: sharper time / sharper pitch", menu: "View", run: () => { ed.view.fftSize = ed.view.fftSize === 2048 ? 512 : ed.view.fftSize === 512 ? 8192 : 2048; toast(`Spectral window ${ed.view.fftSize} samples`); ed.redraw(); } },
    { id: "zoomIn", label: "Zoom in", menu: "View", run: () => ed.zoom(0.5) },
    { id: "zoomOut", label: "Zoom out", menu: "View", run: () => ed.zoom(2) },
    { id: "zoomFit", label: "Zoom to the whole file", menu: "View", run: ed.zoomFit },
    { id: "zoomSel", label: "Zoom to the selection", menu: "View", run: ed.zoomSel },
    { id: "vzoomIn", label: "Taller waveform", menu: "View", run: () => { ed.view.vzoom = Math.min(32, ed.view.vzoom * 2); ed.redraw(); } },
    { id: "vzoomReset", label: "Waveform height to full scale", menu: "View", run: () => { ed.view.vzoom = 1; ed.redraw(); } },
    { id: "search", label: "Search commands…", menu: "View", run: search },
    // Transport
    { id: "play", label: "Play / stop", menu: "Transport", run: ed.toggle },
    { id: "playPause", label: "Play / pause (pedal)", menu: "Transport", run: ed.toggle },
    { id: "stop", label: "Stop and return", menu: "Transport", run: () => { if (player().playing) ed.stop(true); else { ed.sel = null; ed.spectralSel = null; ed.redraw(); ed.refresh(); } } },
    { id: "start", label: "Go to start", menu: "Transport", run: () => ed.seek(0) },
    { id: "end", label: "Go to end", menu: "Transport", run: () => ed.seek(audio.length) },
    { id: "rewind", label: "Back 5 seconds", menu: "Transport", run: () => ed.nudge(-5) },
    { id: "forward", label: "Forward 5 seconds", menu: "Transport", run: () => ed.nudge(5) },
    { id: "nudgeLeft", label: "Cursor left", menu: "Transport", run: () => ed.seek(ed.cursor - 10 * ed.view.spp) },
    { id: "nudgeRight", label: "Cursor right", menu: "Transport", run: () => ed.seek(ed.cursor + 10 * ed.view.spp) },
    { id: "loop", label: "Loop the selection (on/off)", menu: "Transport", run: () => { ed.setLoop(!ed.loop); toast(ed.loop ? "Looping the selection" : "Not looping"); } },
    { id: "speedUp", label: "Play faster", menu: "Transport", run: () => setSpeed(1) },
    { id: "speedDown", label: "Play slower", menu: "Transport", run: () => setSpeed(-1) },
  ];
  const SPEEDS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const setSpeed = (d) => {
    const sp = ed.root.querySelector(".transport select");
    const i = Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(+sp.value) + d));
    sp.value = SPEEDS[i]; sp.onchange();
    toast(`Speed ${SPEEDS[i]}×`);
  };
  const player = () => ed.player;
  return cmds;
}

function menuOf(e) {
  return e.group === "Restoration" ? "Restore" : "Effects";
}

// The menu bar.
export function menus(ed, bar) {
  const names = ["File", "Edit", "Effects", "Restore", "Generate", "Analyse", "Markers", "View", "Transport"];
  let open = null;
  const close = () => { open?.remove(); open = null; document.removeEventListener("pointerdown", outside, true); };
  const outside = (e) => { if (open && !open.contains(e.target) && !bar.contains(e.target)) close(); };
  for (const name of names) {
    const b = button(name, () => {
      if (open?.dataset.menu === name) return close();
      close();
      const r = b.getBoundingClientRect();
      const items = ed.commands.filter((c) => c.menu === name);
      const list = el("div", { className: "menu", role: "menu" });
      list.dataset.menu = name;
      let group = null;
      for (const c of items) {
        const fxGroup = c.id.startsWith("fx.") ? (EFFECTS.find((e) => "fx." + e.id === c.id)?.group) : null;
        if (fxGroup && fxGroup !== group && name === "Effects") { list.append(el("h4", { textContent: fxGroup })); }
        group = fxGroup;
        const on = !c.enabled || c.enabled();
        list.append(el("button", { type: "button", role: "menuitem", className: on ? "" : "off", title: on ? "" : c.why || "", onclick: () => { close(); ed.run(c.id); } }, el("span", { textContent: c.label }), el("kbd", { textContent: ed.keys[c.id] || "" })));
      }
      list.style.left = r.left + "px";
      list.style.top = r.bottom + 4 + "px";
      document.body.append(list);
      open = list;
      document.addEventListener("pointerdown", outside, true);
    });
    b.onpointerenter = () => { if (open && open.dataset.menu !== name) b.click(); };
    bar.append(b);
  }
  ed.closeMenu = close;
}
