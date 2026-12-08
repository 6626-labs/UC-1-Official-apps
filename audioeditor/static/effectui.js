// Effect dialogs: controls built from each effect's parameters, presets,
// live preview (rendered offline, looped, re-rendered as you change things),
// bypass, wet/dry, and applying with progress.
import { el, button, toast, labelled } from "./ui.js";
import { dialog } from "./dialog.js";
import { render, defaults, GRAPHIC, curveAt } from "./effects.js";
import { drawResponse } from "./meters.js";
import { colours } from "./view.js";

// Runs fn(progress) with a progress bar and a Cancel button.
export async function progressRun(ed, label, fn) {
  let cancelled = false;
  const bar = el("progress", { max: 1, value: 0 });
  const box = el("div", { className: "busy", role: "alertdialog", ariaLabel: label }, el("div", {}, el("strong", { textContent: label }), bar, button("Cancel", () => { cancelled = true; })));
  document.body.append(box);
  let last = 0;
  const progress = async (f) => {
    bar.value = f;
    if (cancelled) throw new Error("Cancelled");
    if (performance.now() - last > 60) { last = performance.now(); await new Promise((r) => setTimeout(r, 0)); }
    if (cancelled) throw new Error("Cancelled");
  };
  await new Promise((r) => setTimeout(r, 20)); // let the overlay paint
  try { return await fn(progress); }
  catch (e) { if (e.message !== "Cancelled") throw e; toast("Cancelled"); }
  finally { box.remove(); }
}

const summary = (effect, p) => effect.params.filter((x) => ["number", "select", "check", "text"].includes(x.type)).map((x) => `${x.label} ${typeof p[x.key] === "boolean" ? (p[x.key] ? "on" : "off") : p[x.key]}${x.unit && x.type === "number" ? " " + x.unit : ""}`).join(", ") + (p.mix != null && p.mix < 100 ? `, mix ${p.mix} %` : "");

export async function applyEffect(ed, effect, params) {
  const { audio } = ed;
  if (!audio.length) throw new Error("The file is empty");
  const had = ed.hasSel();
  const [a, b] = ed.range();
  const p = { ...defaults(effect), ...params };
  await progressRun(ed, effect.name + "…", async (progress) => {
    const out = await render(effect, p, ed.reader(a, b), { rate: audio.rate, channels: audio.channels, print: ed.print }, progress);
    ed.replace(a, b, out, effect.name, `${ed.fmt(a)}–${ed.fmt(b)}${effect.params.length ? "; " + summary(effect, p) : ""}`);
    if (!had && !effect.lengthChanging) ed.sel = null;
    ed.lastEffect = { effect, params: p };
    ed.redraw(); ed.refresh();
  });
}

// ---------------------------------------------------------------- Controls
function numberControl(def, value, onchange) {
  const range = el("input", { type: "range", min: def.min, max: def.max, step: def.step, value, ariaLabel: def.label });
  const num = el("input", { type: "number", min: def.min, max: def.max, step: def.step, value, ariaLabel: def.label + " value" });
  range.oninput = () => { num.value = range.value; onchange(+range.value); };
  num.onchange = () => { const v = Math.min(def.max, Math.max(def.min, +num.value || 0)); num.value = range.value = v; onchange(v); };
  const wrap = el("div", { className: "param" }, el("label", { textContent: def.label }), el("div", { className: "slider" }, range, num, el("span", { className: "unit", textContent: def.unit || "" })));
  wrap.set = (v) => { range.value = num.value = v; };
  return wrap;
}

// A breakpoint editor for gain envelopes and FFT filter curves.
function curveControl(def, value, onchange) {
  const canvas = el("canvas", { className: "curve", tabIndex: 0, ariaLabel: def.label + ". Click to add a point, drag to move, double-click to remove." });
  let pts = value.map((p) => [...p]);
  const [x0, x1] = def.x, [y0, y1] = def.y;
  const toPx = ([x, y], W, H) => [((x - x0) / (x1 - x0)) * W, H - ((y - y0) / (y1 - y0)) * H];
  const fromPx = (px, py, W, H) => [x0 + (px / W) * (x1 - x0), Math.max(y0, Math.min(y1, y0 + ((H - py) / H) * (y1 - y0)))];
  const draw = () => {
    const col = colours(), r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1, W = r.width, H = r.height;
    if (!W) return;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = col.bg; g.fillRect(0, 0, W, H);
    g.strokeStyle = col.border; g.fillStyle = col.muted; g.font = `9px ${col.mono}`;
    const zero = toPx([x0, 0], W, H)[1];
    g.beginPath(); g.moveTo(0, zero); g.lineTo(W, zero); g.stroke();
    g.fillText("0 dB", 3, zero - 3);
    if (def.log) for (const f of [100, 1000, 10000]) { const x = toPx([Math.log10(f), 0], W, H)[0]; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + "k" : String(f), x + 2, H - 3); }
    else { g.fillText("start", 3, H - 3); g.fillText("end", W - 22, H - 3); }
    const sorted = [...pts].sort((a, b) => a[0] - b[0]);
    g.strokeStyle = col.accent; g.lineWidth = 2; g.beginPath();
    for (let px = 0; px <= W; px += 2) { const x = x0 + (px / W) * (x1 - x0), y = curveAt(sorted, x); const [, py] = toPx([x, y], W, H); if (px) g.lineTo(px, py); else g.moveTo(px, py); }
    g.stroke();
    g.fillStyle = col.accent;
    for (const p of pts) { const [px, py] = toPx(p, W, H); g.beginPath(); g.arc(px, py, 4.5, 0, 7); g.fill(); }
  };
  let dragging = -1;
  const near = (e) => {
    const r = canvas.getBoundingClientRect();
    return pts.findIndex((p) => { const [px, py] = toPx(p, r.width, r.height); return Math.hypot(px - (e.clientX - r.left), py - (e.clientY - r.top)) < 8; });
  };
  canvas.onpointerdown = (e) => {
    const r = canvas.getBoundingClientRect();
    dragging = near(e);
    if (dragging < 0) { pts.push(fromPx(e.clientX - r.left, e.clientY - r.top, r.width, r.height)); dragging = pts.length - 1; }
    canvas.setPointerCapture(e.pointerId);
    commit();
  };
  canvas.onpointermove = (e) => {
    if (dragging < 0) return;
    const r = canvas.getBoundingClientRect();
    const [x, y] = fromPx(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
    const sorted = [...pts].sort((a, b) => a[0] - b[0]);
    const isEnd = pts[dragging] === sorted[0] || pts[dragging] === sorted[sorted.length - 1];
    pts[dragging] = [isEnd ? pts[dragging][0] : Math.max(x0, Math.min(x1, x)), y];
    commit();
  };
  canvas.onpointerup = () => (dragging = -1);
  canvas.ondblclick = (e) => { const i = near(e); if (i >= 0 && pts.length > 2) { const s = [...pts].sort((a, b) => a[0] - b[0]); if (pts[i] !== s[0] && pts[i] !== s[s.length - 1]) { pts.splice(i, 1); commit(); } } };
  const commit = () => { draw(); onchange(pts.map((p) => [...p])); };
  requestAnimationFrame(draw);
  canvas.set = (v) => { pts = v.map((p) => [...p]); draw(); };
  return el("div", { className: "param" }, el("label", { textContent: def.label + (def.log ? " (frequency → gain)" : " (time → gain)") }), canvas, el("p", { className: "hint", textContent: "Click to add a point, drag to move it, double-click to remove it." }));
}

function bandsControl(def, value, onchange) {
  const types = [["lowcut", "Low cut"], ["lowshelf", "Low shelf"], ["peak", "Bell"], ["notch", "Notch"], ["highshelf", "High shelf"], ["highcut", "High cut"]];
  let bands = value.map((b) => ({ ...b }));
  const body = el("div", { className: "bands" });
  const draw = () => {
    body.replaceChildren(el("div", { className: "bandhead" }, ...["On", "Type", "Hz", "dB", "Q", ""].map((t) => el("span", { textContent: t }))),
      ...bands.map((b, i) => {
        const on = el("input", { type: "checkbox", checked: b.on !== false, ariaLabel: `Band ${i + 1} on` });
        const type = el("select", { ariaLabel: `Band ${i + 1} type` }, ...types.map(([v, t]) => el("option", { value: v, textContent: t })));
        type.value = b.type;
        const f = el("input", { type: "number", min: 10, max: 22000, step: 1, value: b.freq, ariaLabel: `Band ${i + 1} frequency` });
        const g = el("input", { type: "number", min: -30, max: 30, step: 0.5, value: b.gain, ariaLabel: `Band ${i + 1} gain`, disabled: ["lowcut", "highcut", "notch"].includes(b.type) });
        const q = el("input", { type: "number", min: 0.1, max: 40, step: 0.1, value: b.q, ariaLabel: `Band ${i + 1} Q` });
        const upd = () => { bands[i] = { on: on.checked, type: type.value, freq: +f.value, gain: +g.value, q: +q.value || 0.7 }; g.disabled = ["lowcut", "highcut", "notch"].includes(type.value); onchange(bands.map((x) => ({ ...x }))); };
        for (const x of [on, type, f, g, q]) x.onchange = upd;
        g.oninput = f.oninput = q.oninput = upd;
        return el("div", { className: "band" }, on, type, f, g, q, button("×", () => { bands.splice(i, 1); draw(); onchange(bands.map((x) => ({ ...x }))); }, "small"));
      }),
      bands.length < 10 ? button("Add band", () => { bands.push({ type: "peak", freq: 1000, gain: 0, q: 1, on: true }); draw(); onchange(bands.map((x) => ({ ...x }))); }, "small") : null);
  };
  draw();
  const wrap = el("div", { className: "param" }, body);
  wrap.set = (v) => { bands = v.map((b) => ({ ...b })); draw(); };
  return wrap;
}

function slidersControl(def, value, getBands, onchange) {
  const wrap = el("div", { className: "param graphic" });
  let gains = [...value];
  const draw = () => {
    const freqs = GRAPHIC[getBands()];
    gains = freqs.map((_, i) => gains[i] || 0);
    wrap.replaceChildren(...freqs.map((f, i) => {
      const s = el("input", { type: "range", min: -def.range, max: def.range, step: 0.5, value: gains[i], ariaLabel: `${f} Hz`, title: `${f} Hz: ${gains[i]} dB` });
      s.oninput = () => { gains[i] = +s.value; s.title = `${f} Hz: ${s.value} dB`; onchange([...gains]); };
      s.ondblclick = () => { s.value = 0; s.oninput(); };
      return el("div", {}, s, el("small", { textContent: f >= 1000 ? (f / 1000).toFixed(f % 1000 ? 1 : 0) + "k" : String(f) }));
    }));
  };
  draw();
  wrap.redraw = draw;
  wrap.set = (v) => { gains = [...v]; draw(); };
  return wrap;
}

// ---------------------------------------------------------------- The dialog
export function openEffect(ed, effect, start = null) {
  document.querySelector("dialog.fx")?.dispatchEvent(new Event("cancel"));
  const { audio, settings } = ed;
  let p = { ...defaults(effect), mix: 100, ...(start || settings.lastParams?.[effect.id] || {}) };
  const controls = {};
  let graph = null, previewing = false, bypass = false, timer = 0, wet = null, dry = null, region = null;
  const changed = () => {
    graph?.update();
    clearTimeout(timer);
    if (previewing) timer = setTimeout(rerender, 220);
  };
  const set = (k, v) => { p[k] = v; changed(); };
  const body = [];
  for (const def of effect.params) {
    let c;
    if (def.type === "number") c = numberControl(def, p[def.key], (v) => set(def.key, v));
    else if (def.type === "select") {
      const s = el("select", {}, ...def.options.map(([v, t]) => el("option", { value: v, textContent: t })));
      s.value = p[def.key];
      s.onchange = () => { const raw = s.value; set(def.key, typeof def.value === "number" ? +raw : raw); if (controls.gains) controls.gains.redraw(); };
      c = labelled(def.label, s);
      c.set = (v) => (s.value = v);
    } else if (def.type === "check") {
      const box = el("input", { type: "checkbox", checked: !!p[def.key] });
      box.onchange = () => set(def.key, box.checked);
      c = el("label", { className: "check" }, box, " " + def.label);
      c.set = (v) => (box.checked = !!v);
    } else if (def.type === "text") {
      const t = el("input", { value: p[def.key] });
      t.oninput = () => set(def.key, t.value);
      c = labelled(def.label, t);
      c.set = (v) => (t.value = v);
    } else if (def.type === "curve") c = curveControl(def, p[def.key], (v) => set(def.key, v));
    else if (def.type === "bands") c = bandsControl(def, p[def.key], (v) => set(def.key, v));
    else if (def.type === "sliders") c = slidersControl(def, p[def.key], () => p.bands, (v) => set(def.key, v));
    controls[def.key] = c;
    body.push(c);
  }
  if (effect.response || effect.curve) {
    const canvas = el("canvas", { className: "response", ariaLabel: "Response of these settings" });
    graph = { update: () => requestAnimationFrame(() => {
      const col = colours();
      if (effect.response) drawResponse(canvas, effect.response(p, audio.rate), audio.rate, col, effect.id === "fftfilter" ? [-60, 20] : effect.id === "notch" || effect.id === "dehum" ? [-60, 12] : effect.id === "filter" ? [-60, 12] : [-24, 24]);
      else drawTransfer(canvas, effect.curve(p), col);
    }) };
    body.unshift(canvas);
    graph.update();
  }
  if (effect.needsPrint) body.unshift(el("p", { className: ed.print ? "hint" : "warn", textContent: ed.print ? `Using the noise print from ${ed.printInfo}.` : "No noise print yet: select noise on its own and use Restore › Capture noise print." }));
  if (effect.stereo && audio.channels !== 2) body.unshift(el("p", { className: "warn", textContent: "This effect needs a stereo file." }));
  if (!effect.lengthChanging && effect.params.length) body.push(numberControl({ label: "Wet (effect) level", min: 0, max: 100, step: 1, unit: "%" }, p.mix, (v) => set("mix", v)));

  // Presets
  const presetSel = el("select", { ariaLabel: "Presets" });
  const user = () => (settings.presets[effect.id] ||= {});
  const fillPresets = () => presetSel.replaceChildren(el("option", { value: "", textContent: "Presets…" }), el("option", { value: "default", textContent: "Default" }),
    ...Object.keys(effect.presets || {}).map((k) => el("option", { value: "b:" + k, textContent: k })),
    ...Object.keys(user()).map((k) => el("option", { value: "u:" + k, textContent: "★ " + k })));
  fillPresets();
  presetSel.onchange = () => {
    const v = presetSel.value;
    if (!v) return;
    const values = v === "default" ? defaults(effect) : v.startsWith("b:") ? { ...defaults(effect), ...effect.presets[v.slice(2)] } : user()[v.slice(2)];
    p = { ...p, ...structuredClone(values) };
    for (const [k, c] of Object.entries(controls)) c.set?.(p[k]);
    controls.gains?.redraw?.();
    changed();
  };
  const savePreset = button("Save", () => {
    const name = el("input", { maxLength: 60, placeholder: "Preset name" });
    dialog("Save preset", [labelled("Name", name)], "Save", () => {
      if (!name.value.trim()) throw new Error("Give the preset a name");
      user()[name.value.trim()] = structuredClone(p);
      ed.saveSettings(); fillPresets(); toast("Preset saved");
    });
  }, "small");
  const delPreset = button("Delete", () => {
    const v = presetSel.value;
    if (!v.startsWith("u:")) return toast("Choose one of your own presets (★) to delete");
    delete user()[v.slice(2)]; ed.saveSettings(); fillPresets();
  }, "small");

  // Preview
  const previewBtn = button("▶ Preview", () => (previewing ? stopPreview() : startPreview()), "preview");
  const bypassBox = el("input", { type: "checkbox" });
  bypassBox.onchange = () => { bypass = bypassBox.checked; };
  const info = el("small", { className: "hint" });
  const previewSrc = {
    get length() { return (bypass ? dry : wet)?.[0].length || 0; },
    get rate() { return audio.rate; }, get channels() { return audio.channels; },
    read(at, n) {
      const src = bypass ? dry : wet;
      return src.map((x) => { const y = new Float32Array(n); if (at < x.length) y.set(x.subarray(at, Math.min(x.length, at + n))); return y; });
    },
  };
  const rerender = async () => {
    try {
      const fromArrays = { length: dry[0].length, read: (at, n) => dry.map((x) => { const y = new Float32Array(n); if (at < x.length) y.set(x.subarray(at, Math.min(x.length, at + n))); return y; }) };
      wet = await render(effect, p, fromArrays, { rate: audio.rate, channels: audio.channels, print: ed.print });
      if (effect.lengthChanging && previewing) ed.player.play(previewSrc, 0, { loop: [0, wet[0].length] });
      info.textContent = `Previewing ${ed.fmt(region[1] - region[0])} ${ed.hasSel() ? "of the selection" : "from the cursor"}`;
    } catch (e) { toast(e.message, true); stopPreview(); }
  };
  const startPreview = async () => {
    if (!audio.length) return;
    ed.stop();
    const [a0, b0] = ed.hasSel() ? ed.sel : [ed.cursor >= audio.length ? 0 : ed.cursor, audio.length];
    region = [a0, Math.min(b0, a0 + audio.rate * 20)];
    dry = audio.read(region[0], region[1] - region[0]);
    previewing = true;
    previewBtn.textContent = "■ Stop preview";
    previewBtn.classList.add("on");
    info.textContent = "Rendering the preview…";
    await rerender();
    if (previewing) ed.player.play(previewSrc, 0, { loop: [0, previewSrc.length] }).catch((e) => toast(e.message, true));
  };
  const stopPreview = () => {
    previewing = false;
    clearTimeout(timer);
    if (ed.player.src === previewSrc) ed.player.stop();
    previewBtn.textContent = "▶ Preview";
    previewBtn.classList.remove("on");
    info.textContent = "";
  };
  const remember = () => { (settings.lastParams ||= {})[effect.id] = structuredClone(p); ed.saveSettings(); };
  const addToRack = button("Add to rack", () => { (ed.doc.rack ||= []).push({ id: effect.id, params: structuredClone(p), on: true }); ed.log("Add to rack", effect.name); ed.refresh(); ed.showPanel("effects"); toast("Added to the effects rack"); }, "small");

  const d = el("dialog", { className: "is fx", ariaLabel: effect.name });
  const form = el("form", {},
    el("div", { className: "fxhead" }, el("h2", { textContent: effect.name }), el("small", { textContent: effect.group })),
    effect.params.length ? el("div", { className: "row presets" }, presetSel, savePreset, delPreset) : null,
    el("div", { className: "fxbody" }, ...body, effect.params.length ? null : el("p", { className: "hint", textContent: "This effect has no settings." })),
    el("div", { className: "row previewrow" }, previewBtn, el("label", { className: "check" }, bypassBox, " Bypass"), info),
    el("div", { className: "row end" }, addToRack, el("span", { className: "spacer" }), button("Close", () => close()), el("button", { type: "submit", className: "primary", textContent: ed.hasSel() ? "Apply to selection" : "Apply to whole file" })));
  form.onsubmit = async (e) => {
    e.preventDefault();
    stopPreview();
    remember();
    try { await applyEffect(ed, effect, p); close(); } catch (err) { toast(err.message, true); }
  };
  const close = () => { stopPreview(); remember(); d.close(); d.remove(); };
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  d.append(form);
  document.body.append(d);
  d.show();
  return close;
}

function drawTransfer(canvas, curve, col) {
  const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1, W = r.width, H = r.height;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = col.bg; g.fillRect(0, 0, W, H);
  const X = (db) => ((db + 80) / 80) * W, Y = (db) => H - ((db + 80) / 80) * H;
  g.strokeStyle = col.border; g.beginPath(); g.moveTo(X(-80), Y(-80)); g.lineTo(X(0), Y(0)); g.stroke();
  g.fillStyle = col.muted; g.font = `9px ${col.mono}`; g.fillText("input dB →", W - 60, H - 4); g.fillText("output", 3, 10);
  g.strokeStyle = col.accent; g.lineWidth = 2; g.beginPath();
  for (let x = 0; x <= W; x++) { const i = -80 + (x / W) * 80, o = Math.max(-80, Math.min(0, curve(i))); if (x) g.lineTo(x, Y(o)); else g.moveTo(x, Y(o)); }
  g.stroke();
}

// Applies the rack (enabled effects in order) as one step.
export async function applyRack(ed) {
  const rack = (ed.doc.rack || []).filter((r) => r.on);
  if (!rack.length) throw new Error("The rack is empty or everything in it is off");
  const { byId } = await import("./effects.js");
  const { audio } = ed;
  const had = ed.hasSel();
  const [a, b] = ed.range();
  await progressRun(ed, "Effects rack…", async (progress) => {
    let chs = audio.read(a, b - a);
    for (const [i, r] of rack.entries()) {
      const e = byId[r.id], cur = chs;
      const src = { length: cur[0].length, read: (at, n) => cur.map((x) => { const y = new Float32Array(n); if (at < x.length) y.set(x.subarray(at, Math.min(x.length, at + n))); return y; }) };
      chs = await render(e, r.params, src, { rate: audio.rate, channels: audio.channels, print: ed.print }, (f) => progress((i + f) / rack.length));
    }
    ed.replace(a, b, chs, "Effects rack", rack.map((r) => byId[r.id].name).join(" → "));
    if (!had) ed.sel = null;
    ed.redraw(); ed.refresh();
  });
}
