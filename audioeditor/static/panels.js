// The side panels: effects and rack, markers, history, file details and
// analysis (loudness, frequency, diagnostics).
import { el, button, toast, labelled, download, pick } from "./ui.js";
import { EFFECTS, byId, findClicks, findClipping, findSilence, render } from "./effects.js";
import { openEffect, applyRack, progressRun } from "./effectui.js";
import { Loudness, TARGETS } from "./loudness.js";
import { spectrum, hann, dbToGain } from "./dsp.js";
import { drawSpectrum } from "./meters.js";
import { colours } from "./view.js";
import * as io from "./io.js";

const TABS = [["effects", "Effects"], ["markers", "Markers"], ["history", "History"], ["file", "File"], ["analysis", "Analysis"]];

export function panels(ed, side) {
  let tab = "effects";
  const bar = el("div", { className: "sidetabs", role: "tablist" });
  const body = el("div", { className: "sidebody" });
  side.append(bar, body);
  const views = { effects: effectsPanel(ed), markers: markersPanel(ed), history: historyPanel(ed), file: filePanel(ed), analysis: analysisPanel(ed) };
  const draw = () => {
    bar.replaceChildren(...TABS.map(([k, t]) => el("button", { type: "button", role: "tab", ariaSelected: k === tab, className: k === tab ? "on" : "", textContent: t + (k === "markers" && ed.doc.markers.length ? ` ${ed.doc.markers.length}` : ""), onclick: () => { tab = k; draw(); } })));
    const v = views[tab];
    if (body.firstChild !== v.node) body.replaceChildren(v.node);
    v.refresh();
  };
  ed.showPanel = (k, section) => { tab = k; draw(); if (section) views[k].node.querySelector(`[data-section=${section}]`)?.scrollIntoView({ block: "start" }); };
  ed.onFrame = () => views.analysis.frame?.();
  return draw;
}

const section = (title, id, ...kids) => {
  const s = el("section", {}, el("h3", { textContent: title }), ...kids);
  s.dataset.section = id;
  return s;
};

// ---------------------------------------------------------------- Effects
function effectsPanel(ed) {
  const search = el("input", { type: "search", placeholder: "Find an effect", ariaLabel: "Find an effect" });
  const list = el("div", { className: "fxlist" });
  const rack = el("div", { className: "rack" });
  const node = el("div", { className: "panel" }, section("Effects", "list", search, list), section("Effects rack", "rack", rack));
  const fav = () => (ed.settings.favourites ||= []);
  search.oninput = () => drawList();
  const drawList = () => {
    const q = search.value.toLowerCase();
    const groups = {};
    for (const e of EFFECTS) if (!q || (e.name + e.group).toLowerCase().includes(q)) (groups[e.group] ||= []).push(e);
    const favs = EFFECTS.filter((e) => fav().includes(e.id) && (!q || e.name.toLowerCase().includes(q)));
    const item = (e) => {
      const star = el("button", { type: "button", className: "star" + (fav().includes(e.id) ? " on" : ""), textContent: fav().includes(e.id) ? "★" : "☆", title: "Favourite", ariaLabel: "Favourite " + e.name, onclick: (ev) => { ev.stopPropagation(); const f = fav(); const i = f.indexOf(e.id); if (i >= 0) f.splice(i, 1); else f.push(e.id); ed.saveSettings(); drawList(); } });
      return el("div", { className: "fxitem" }, el("button", { type: "button", className: "name", textContent: e.name, onclick: () => openEffect(ed, e) }), star);
    };
    list.replaceChildren(
      ...(favs.length ? [el("h4", { textContent: "Favourites" }), ...favs.map(item)] : []),
      ...Object.entries(groups).flatMap(([g, es]) => [el("h4", { textContent: g }), ...es.map(item)]));
  };
  const drawRack = () => {
    const r = (ed.doc.rack ||= []);
    rack.replaceChildren(
      r.length ? el("ol", {}, ...r.map((x, i) => {
        const on = el("input", { type: "checkbox", checked: x.on, ariaLabel: "On" });
        on.onchange = () => { x.on = on.checked; ed.log("Rack", `${byId[x.id].name} ${x.on ? "on" : "off"}`); };
        return el("li", {}, on, el("button", { type: "button", className: "name", textContent: byId[x.id].name, title: "Edit settings", onclick: () => editRack(i) }),
          button("↑", () => { if (i) { [r[i - 1], r[i]] = [r[i], r[i - 1]]; drawRack(); } }, "small"),
          button("×", () => { r.splice(i, 1); drawRack(); }, "small"));
      })) : el("p", { className: "hint", textContent: "Open an effect and choose Add to rack to build a chain of up to 16." }),
      el("div", { className: "row" },
        button("Apply rack", () => applyRack(ed).catch((e) => toast(e.message, true)), "primary small"),
        button("Save", () => saveRack(), "small"), button("Load", () => loadRack(), "small"),
        button("Export file", () => download("effects-rack.json", JSON.stringify({ kind: "uc1-audio-rack", rack: r }, null, 2), "application/json"), "small"),
        button("Import file", async () => {
          const f = await pick(".json,application/json");
          if (!f) return;
          try {
            const j = JSON.parse(await f.text());
            if (j.kind !== "uc1-audio-rack" || !Array.isArray(j.rack)) throw new Error("Not an effects rack file");
            ed.doc.rack = j.rack.filter((x) => byId[x.id]).slice(0, 16).map((x) => ({ id: x.id, params: x.params || {}, on: x.on !== false }));
            drawRack();
          } catch (e) { toast(e.message, true); }
        }, "small")));
    if (r.length > 16) { r.length = 16; toast("A rack holds up to 16 effects", true); }
  };
  const editRack = (i) => {
    const x = ed.doc.rack[i];
    const close = openEffect(ed, byId[x.id], x.params);
    const d = document.querySelector("dialog.fx");
    const save = button("Update rack", () => {
      const p = ed.settings.lastParams?.[x.id];
      close();
      x.params = structuredClone(ed.settings.lastParams?.[x.id] || p);
      toast("Rack updated");
    }, "small");
    d?.querySelector(".row.end")?.prepend(save);
  };
  const saveRack = () => {
    const name = el("input", { maxLength: 60, placeholder: "Rack name" });
    import("./dialog.js").then(({ dialog }) => dialog("Save rack", [labelled("Name", name)], "Save", () => {
      if (!name.value.trim()) throw new Error("Give the rack a name");
      ed.settings.racks[name.value.trim()] = structuredClone(ed.doc.rack);
      ed.saveSettings(); toast("Rack saved");
    }));
  };
  const loadRack = () => {
    const names = Object.keys(ed.settings.racks || {});
    if (!names.length) return toast("No saved racks yet");
    const s = el("select", {}, ...names.map((n) => el("option", { value: n, textContent: n })));
    import("./dialog.js").then(({ dialog }) => dialog("Load rack", [labelled("Rack", s)], "Load", () => { ed.doc.rack = structuredClone(ed.settings.racks[s.value]); drawRack(); }));
  };
  drawList();
  return { node, refresh: () => drawRack() };
}

// ---------------------------------------------------------------- Markers
function markersPanel(ed) {
  const list = el("div", { className: "markers" });
  const node = el("div", { className: "panel" }, section("Markers", "markers",
    el("div", { className: "row" }, button("Marker", () => ed.run("marker"), "small"), button("Range", () => ed.run("rangeMarker"), "small"), button("Chapter", () => ed.run("chapter"), "small"), button("CSV", () => ed.run("markersCsv"), "small"), button("Export ranges", () => ed.run("exportRanges"), "small")),
    list));
  const refresh = () => {
    const ms = [...ed.doc.markers].sort((a, b) => a.start - b.start);
    const change = (label, fn, detail) => { const markers = ed.doc.markers.map((m) => ({ ...m })); fn(markers); ed.commit(label, { markers }, detail); };
    list.replaceChildren(...(ms.length ? ms.map((m) => {
      const name = el("input", { value: m.name, maxLength: 120, ariaLabel: "Marker name" });
      name.onchange = () => change("Rename marker", (all) => { all.find((x) => x.id === m.id).name = name.value || "Marker"; }, name.value);
      const type = el("select", { ariaLabel: "Marker type" }, ...[["cue", "Cue"], ["range", "Range"], ["chapter", "Chapter"], ["subclip", "Subclip"]].map(([v, t]) => el("option", { value: v, textContent: t })));
      type.value = m.type;
      type.onchange = () => change("Marker type", (all) => { const x = all.find((y) => y.id === m.id); x.type = type.value; if (type.value === "range" || type.value === "subclip") { if (x.end <= x.start) x.end = Math.min(ed.audio.length, x.start + ed.audio.rate); } }, type.value);
      const note = el("input", { value: m.note || "", maxLength: 500, placeholder: "Description", ariaLabel: "Description" });
      note.onchange = () => change("Describe marker", (all) => { all.find((x) => x.id === m.id).note = note.value; }, m.name);
      return el("div", { className: "marker" + (m.id === ed.activeMarker ? " on" : "") },
        el("i", { className: "dot " + m.type }), name, type,
        el("button", { type: "button", className: "time", textContent: ed.fmt(m.start) + (m.end > m.start ? " +" + ed.fmt(m.end - m.start) : ""), title: "Go there (and select a range)", onclick: () => { ed.activeMarker = m.id; if (m.end > m.start) ed.sel = [m.start, m.end]; ed.seek(m.start); ed.refresh(); } }),
        button("×", () => change("Delete marker", (all) => all.splice(all.findIndex((x) => x.id === m.id), 1), m.name), "small"),
        note);
    }) : [el("p", { className: "hint", textContent: "Press M to add a marker at the cursor, Shift+M for a range from the selection." })]));
  };
  return { node, refresh };
}

// ---------------------------------------------------------------- History
function historyPanel(ed) {
  const list = el("div", { className: "historylist" });
  const clips = el("div", { className: "clips" });
  const node = el("div", { className: "panel" }, section("History", "history", list), section("Clipboards", "clipboards", clips));
  const refresh = () => {
    list.replaceChildren(...ed.history.map((h, i) => el("button", { type: "button", className: i === ed.at ? "on" : i > ed.at ? "undone" : "", textContent: h.label, onclick: () => ed.restore(i) })).reverse());
    clips.replaceChildren(...ed.clipboards.slots.map((c, i) => el("button", { type: "button", className: i === ed.clipboards.current ? "on" : "", onclick: () => { ed.clipboards.current = i; refresh(); } },
      el("strong", { textContent: String(i + 1) }), el("span", { textContent: c ? `${ed.fmt(Math.round((c.frames * ed.audio.rate) / c.rate))} from ${c.from}` : "empty" }))));
  };
  return { node, refresh };
}

// ---------------------------------------------------------------- File
const META = [["title", "Title"], ["artist", "Artist"], ["album", "Album"], ["date", "Date"], ["genre", "Genre"], ["track", "Track"], ["comment", "Comment"], ["copyright", "Copyright"], ["description", "Description (BWF)"], ["originator", "Originator (BWF)"]];
function filePanel(ed) {
  const info = el("dl", { className: "info" });
  const meta = el("div", { className: "meta" });
  const log = el("ol", { className: "log" });
  const node = el("div", { className: "panel" },
    section("This file", "info", info),
    section("Details written on export", "meta", meta, el("div", { className: "row" }, button("Clear all", () => { ed.commit("Clear details", { meta: {} }); }, "small"))),
    section("Edit log", "log", el("p", { className: "hint", textContent: "Every change, with this computer's time. The UC-1 has no trusted clock." }), log, el("div", { className: "row" }, button("Export edit report", () => ed.run("report"), "small"))));
  let drawn = -1;
  const refresh = () => {
    const { doc, audio } = ed;
    const o = doc.sources[doc.original];
    const dd = (k, v) => [el("dt", { textContent: k }), el("dd", { textContent: v })];
    info.replaceChildren(...dd("Sample rate", audio.rate + " Hz"), ...dd("Channels", audio.channels === 1 ? "Mono" : "Stereo"), ...dd("Length", ed.fmt(audio.length) + ` (${audio.length} samples)`),
      ...(o ? [...dd("Original", `${o.name}, ${o.format}, ${(o.size / 1048576).toFixed(1)} MB`), ...dd("Original SHA-256", o.sha256)] : dd("Original", "None: started blank")),
      ...(ed.lastExport ? dd("Last export SHA-256", ed.lastExport.sha256) : []),
      ...(doc.meta.ixml ? dd("iXML", "present in the original (not written on export)") : []), ...(doc.meta.cart ? dd("Cart chunk", doc.meta.cart) : []));
    if (drawn !== ed.version) {
      drawn = ed.version;
      meta.replaceChildren(...META.map(([k, label]) => {
        const f = el("input", { value: doc.meta[k] || "", maxLength: 250 });
        f.onchange = () => ed.commit("Edit details", { meta: { ...doc.meta, [k]: f.value } }, `${label}: ${f.value}`);
        return labelled(label, f);
      }));
      log.replaceChildren(...doc.log.slice(-60).map((e) => el("li", {}, el("time", { textContent: new Date(e.t).toLocaleTimeString() }), " ", el("strong", { textContent: e.op }), e.detail ? " " + e.detail : "")));
      log.scrollTop = log.scrollHeight;
    }
  };
  return { node, refresh };
}

// ---------------------------------------------------------------- Analysis
function analysisPanel(ed) {
  const out = el("div", { className: "loud" });
  const target = el("select", { ariaLabel: "Loudness target" }, ...TARGETS.map((t, i) => el("option", { value: i, textContent: `${t.name} (${t.lufs} LUFS, ${t.peak} dBTP)` })));
  target.value = ed.doc.target ?? ed.settings.target ?? 2;
  target.onchange = () => { ed.settings.target = +target.value; ed.saveSettings(); };
  const hist = el("canvas", { className: "loudhist", ariaLabel: "Short-term loudness over time" });
  const measure = async () => {
    const [a, b] = ed.range(), n = b - a;
    return progressRun(ed, "Measuring loudness…", async (progress) => {
      const m = new Loudness(ed.audio.rate, ed.audio.channels);
      for (let at = 0; at < n; at += 1 << 16) { m.push(ed.audio.read(a + at, Math.min(1 << 16, n - at))); await progress(at / n); }
      return m;
    });
  };
  const show = (m) => {
    const r = m.result(), f = (v, u) => (Number.isFinite(v) ? v.toFixed(1) + " " + u : "–");
    const t = TARGETS[+target.value];
    const ok = (v, want, tol) => (Number.isFinite(v) && Math.abs(v - want) <= tol ? "good" : "bad");
    out.replaceChildren(el("table", { className: "stats" },
      el("tr", {}, el("th", { textContent: "Integrated" }), el("td", { className: ok(r.integrated, t.lufs, 1), textContent: f(r.integrated, "LUFS") })),
      el("tr", {}, el("th", { textContent: "True peak" }), el("td", { className: r.truePeak <= t.peak ? "good" : "bad", textContent: f(r.truePeak, "dBTP") })),
      el("tr", {}, el("th", { textContent: "Loudness range" }), el("td", { textContent: f(r.range, "LU") })),
      el("tr", {}, el("th", { textContent: "Max short-term" }), el("td", { textContent: f(r.shortTerm, "LUFS") })),
      el("tr", {}, el("th", { textContent: "Max momentary" }), el("td", { textContent: f(r.momentary, "LUFS") })),
      el("tr", {}, el("th", { textContent: "Sample peak" }), el("td", { textContent: f(r.samplePeak, "dBFS") }))));
    const h = m.history(), col = colours();
    requestAnimationFrame(() => {
      const rr = hist.getBoundingClientRect(), dpr = devicePixelRatio || 1;
      hist.width = rr.width * dpr; hist.height = rr.height * dpr;
      const g = hist.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = col.bg; g.fillRect(0, 0, rr.width, rr.height);
      const Y = (l) => rr.height - ((Math.max(-50, l) + 50) / 50) * rr.height;
      g.strokeStyle = col.warn; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, Y(t.lufs)); g.lineTo(rr.width, Y(t.lufs)); g.stroke(); g.setLineDash([]);
      g.strokeStyle = col.accent; g.lineWidth = 1.3; g.beginPath();
      h.forEach((l, i) => { const x = (i / Math.max(1, h.length - 1)) * rr.width; if (i) g.lineTo(x, Y(l)); else g.moveTo(x, Y(l)); });
      g.stroke();
      g.fillStyle = col.muted; g.font = `9px ${col.mono}`; g.fillText(`${t.lufs} LUFS target`, 4, Y(t.lufs) - 3);
    });
  };
  const match = async () => {
    const m = await measure();
    if (!m) return;
    const r = m.result(), t = TARGETS[+target.value];
    if (!Number.isFinite(r.integrated)) throw new Error("Too quiet to measure");
    const gain = t.lufs - r.integrated;
    const [a, b] = ed.range();
    const had = ed.hasSel();
    await progressRun(ed, "Matching loudness…", async (progress) => {
      let chs = await render(byId.amplify, { left: gain, right: gain, link: true }, ed.reader(a, b), { rate: ed.audio.rate, channels: ed.audio.channels }, progress);
      if (r.truePeak + gain > t.peak) {
        const src = { length: chs[0].length, read: (at, n) => chs.map((x) => { const y = new Float32Array(n); y.set(x.subarray(at, at + n)); return y; }) };
        chs = await render(byId.limiter, { ceiling: t.peak - 0.3, look: 5, release: 60 }, src, { rate: ed.audio.rate, channels: ed.audio.channels }, progress);
      }
      ed.replace(a, b, chs, "Match loudness", `${t.name}: ${gain >= 0 ? "+" : ""}${gain.toFixed(2)} dB${r.truePeak + gain > t.peak ? ", limited to " + (t.peak - 0.3) + " dBTP" : ""}`);
      if (!had) ed.sel = null;
    });
    const after = await measure();
    if (after) show(after);
  };

  // Frequency analysis
  const fcanvas = el("canvas", { className: "freq", ariaLabel: "Frequency analysis" });
  const [liveC] = [el("input", { type: "checkbox", checked: true })];
  let held = null, frozen = null;
  const fsize = el("select", { ariaLabel: "FFT size" }, ...[1024, 2048, 4096, 8192, 16384].map((n) => el("option", { value: n, textContent: n + " points" })));
  fsize.value = 4096;
  const analyseSel = () => {
    const [a, b] = ed.range(), size = +fsize.value, win = hann(size), avg = new Float64Array(size / 2), spec = new Float32Array(size / 2);
    let frames = 0;
    const step = Math.max(size / 2, Math.floor((b - a) / 400));
    for (let at = a; at + size <= b && frames < 400; at += step) {
      const chs = ed.audio.read(at, size), mono = new Float32Array(size);
      for (const x of chs) for (let i = 0; i < size; i++) mono[i] += x[i] / chs.length;
      spectrum(mono, 0, size, win, spec);
      for (let k = 0; k < size / 2; k++) avg[k] += 10 ** (spec[k] / 10);
      frames++;
    }
    if (!frames) return toast("Select at least " + size + " samples");
    frozen = Float32Array.from(avg, (v) => 10 * Math.log10(v / frames + 1e-20));
    drawF();
  };
  const drawF = (live = null) => {
    const col = colours(), list = [];
    if (held) list.push({ db: held, colour: col.muted });
    if (frozen) list.push({ db: frozen, colour: col.warn });
    if (live) list.push({ db: live, colour: col.accent });
    drawSpectrum(fcanvas, list, ed.audio.rate, col);
  };
  let lastLive = 0, liveSpec = null;
  const frame = () => {
    if (!liveC.checked || !node.isConnected || !ed.player.playing) return;
    const now = performance.now();
    if (now - lastLive < 80) return;
    lastLive = now;
    const c = ed.player.current();
    if (!c) return;
    const x = c.block.out, n = 2048, mono = new Float32Array(n);
    for (const ch of x) for (let i = 0; i < Math.min(n, ch.length); i++) mono[i] += ch[i] / x.length;
    const s = spectrum(mono, 0, n, hann(n));
    liveSpec = liveSpec ? liveSpec.map((v, i) => Math.max(s[i], v - 3)) : s;
    drawF(liveSpec);
  };

  // Diagnostics
  const found = el("div", { className: "found" });
  let results = [];
  const diag = async (kind) => {
    const [a, b] = ed.range();
    await progressRun(ed, "Searching…", async (progress) => {
      const chs = ed.audio.read(a, b - a);
      await progress(0.3);
      let spans = [];
      if (kind === "silence") spans = findSilence(chs, ed.audio.rate);
      else for (const x of chs) spans.push(...(kind === "clicks" ? findClicks(x, ed.audio.rate) : findClipping(x)));
      spans.sort((p, q) => p[0] - q[0]);
      const merged = [];
      for (const s of spans) { const l = merged[merged.length - 1]; if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else merged.push([...s]); }
      results = merged.slice(0, 2000).map(([s, e]) => ({ kind, a: a + s, b: a + e }));
    });
    drawFound();
  };
  const repair = async (r) => {
    const pad = Math.round(ed.audio.rate * 0.005);
    const s = Math.max(0, r.a - pad), e = Math.min(ed.audio.length, r.b + pad);
    if (r.kind === "silence") { const { splice } = await import("./model.js"); ed.commit("Delete silence", { list: splice(ed.audio.list, r.a, r.b), sel: null }, ed.fmt(r.a)); return; }
    const fx = r.kind === "clicks" ? byId.declick : byId.declip;
    const outp = await render(fx, r.kind === "clicks" ? { sensitivity: 70 } : { headroom: 0 }, ed.reader(s, e), { rate: ed.audio.rate, channels: ed.audio.channels });
    ed.replace(s, e, outp, r.kind === "clicks" ? "Repair click" : "Repair clipping", ed.fmt(r.a));
  };
  const drawFound = () => {
    const kind = results[0]?.kind;
    found.replaceChildren(
      el("p", { className: "hint", textContent: results.length ? `${results.length} found${results.length === 2000 ? " (first 2000)" : ""}` : "Nothing found yet." }),
      ...results.slice(0, 300).map((r, i) => el("div", { className: "hit" },
        el("button", { type: "button", className: "time", textContent: ed.fmt(r.a) + (r.b - r.a > ed.audio.rate * 0.05 ? " – " + ed.fmt(r.b) : ""), onclick: () => { ed.sel = [r.a, Math.max(r.b, r.a + 1)]; ed.view.spp = Math.min(ed.view.spp, Math.max(1, (r.b - r.a) / 40)); ed.seek(r.a); ed.zoomSel(); ed.refresh(); } }),
        button(r.kind === "silence" ? "Delete" : "Repair", async () => { try { await repair(r); results.splice(i, 1); drawFound(); } catch (e) { toast(e.message, true); } }, "small"))),
      results.length && kind !== "silence" ? button("Repair all", async () => {
        try {
          const fx = kind === "clicks" ? byId.declick : byId.declip;
          const [a, b] = ed.range();
          const { applyEffect } = await import("./effectui.js");
          ed.sel = [a, b];
          await applyEffect(ed, fx, kind === "clicks" ? { sensitivity: 70 } : { headroom: 0 });
          results = []; drawFound();
        } catch (e) { toast(e.message, true); }
      }, "primary small") : null);
  };

  const node = el("div", { className: "panel" },
    section("Loudness", "loudness", labelled("Target", target), el("div", { className: "row" }, button("Measure", async () => { try { const m = await measure(); if (m) show(m); } catch (e) { toast(e.message, true); } }, "small"), button("Match to target", () => match().catch((e) => toast(e.message, true)), "primary small")), out, hist,
      el("p", { className: "hint", textContent: "ITU-R BS.1770-4 / EBU R128 gating. True peak is 4× oversampled. Applies to the selection, or the whole file." })),
    section("Frequency analysis", "frequency", fcanvas, el("div", { className: "row" }, el("label", { className: "check" }, liveC, " Live while playing"), fsize),
      el("div", { className: "row" }, button("Analyse selection", analyseSel, "small"), button("Hold", () => { held = liveSpec || frozen; drawF(liveSpec); }, "small"), button("Clear", () => { held = frozen = liveSpec = null; drawF(); }, "small"))),
    section("Diagnostics", "diagnostics", el("div", { className: "row" }, button("Find clicks", () => diag("clicks").catch((e) => toast(e.message, true)), "small"), button("Find clipping", () => diag("clipping").catch((e) => toast(e.message, true)), "small"), button("Find silence", () => diag("silence").catch((e) => toast(e.message, true)), "small")), found));
  return { node, refresh: () => { if (!fcanvas.width) requestAnimationFrame(() => drawF()); }, frame };
}
