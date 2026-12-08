// Projects on the device: importing files, loading and saving the edit list
// and its sources, and exporting audio.
import * as api from "./api.js";
import * as codecs from "./codecs.js";
import { Audio, Source, length as listLength } from "./model.js";
import { Loudness } from "./loudness.js";
import { dbToGain } from "./dsp.js";
import { byId, render } from "./effects.js";

export const MAX_FRAMES_HINT = 48000 * 60 * 90; // a soft limit we warn at
export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const now = () => new Date().toISOString();

// ---------------------------------------------------------------- Decoding
export async function resampleTo(chs, from, to) {
  if (from === to) return chs;
  const frames = Math.max(1, Math.round((chs[0].length * to) / from));
  const ctx = new OfflineAudioContext(chs.length, frames, to);
  const buf = ctx.createBuffer(chs.length, chs[0].length, from);
  chs.forEach((x, c) => buf.copyToChannel(x, c));
  const node = ctx.createBufferSource();
  node.buffer = buf;
  node.connect(ctx.destination);
  node.start();
  const out = await ctx.startRendering();
  return Array.from({ length: chs.length }, (_, c) => out.getChannelData(c));
}

export function remix(chs, channels) {
  if (chs.length === channels) return chs;
  const n = chs[0].length;
  if (channels === 1) {
    const m = new Float32Array(n);
    for (const x of chs) for (let i = 0; i < n; i++) m[i] += x[i] / chs.length;
    return [m];
  }
  if (chs.length === 1) return [chs[0], chs[0].slice()];
  // More than two: ITU-style downmix (L R C LFE Ls Rs …).
  const [l, r] = [chs[0].slice(), chs[1].slice()], k = Math.SQRT1_2;
  for (let c = 2; c < chs.length; c++) {
    if (c === 3) continue; // LFE dropped
    const x = chs[c], toL = c === 2 || c % 2 === 0, toR = c === 2 || c % 2 === 1;
    for (let i = 0; i < n; i++) { if (toL) l[i] += x[i] * k; if (toR) r[i] += x[i] * k; }
  }
  return [l, r];
}

// Decodes a file's bytes. Returns { rate, data, meta, format }.
export async function decode(bytes, name = "") {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("RIFF") && head.slice(8) === "WAVE") return codecs.readWav(bytes);
  if (head.startsWith("FORM") && (head.slice(8) === "AIFF" || head.slice(8) === "AIFC")) return codecs.readAiff(bytes);
  const info = codecs.probe(bytes);
  const ctx = new OfflineAudioContext(1, 1, info.rate || 48000);
  let buf;
  try { buf = await ctx.decodeAudioData(bytes.slice().buffer); }
  catch { throw new Error(`${name || "This file"}: this browser cannot decode it (${info.kind})`); }
  return { rate: buf.sampleRate, data: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)), meta: info.meta, format: info.kind + (info.bits ? ` ${info.bits}-bit` : ""), bits: info.bits };
}

export function rawPcm(bytes, { rate, channels, enc, little, offset }) {
  return { rate, data: codecs.pcmToFloat(bytes.subarray(offset), enc, channels, little), meta: {}, format: `Raw ${enc}` };
}

// ---------------------------------------------------------------- Sources on the device
async function uploadFloat(projectId, data) {
  return api.putBlob(projectId, new Blob(data.map((x) => new Uint8Array(x.buffer, x.byteOffset, x.byteLength))));
}

async function loadFloat(projectId, info) {
  const blob = await api.getBlob(projectId, info.parts);
  const all = new Float32Array(await blob.arrayBuffer());
  return Array.from({ length: info.channels }, (_, c) => all.subarray(c * info.frames, (c + 1) * info.frames));
}

// ---------------------------------------------------------------- Projects
export function emptyDoc(rate, channels) {
  return { v: 1, rate, channels, sources: {}, list: [], markers: [], meta: {}, log: [], target: null };
}

// Creates a project from a file. Returns its id.
export async function importFile(file, { raw = null, folder = "" } = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const decoded = raw ? rawPcm(bytes, raw) : await decode(bytes, file.name);
  let data = decoded.data, note = "";
  if (data.length > 2) { data = remix(data, 2); note = ` (${decoded.data.length} channels mixed down to stereo)`; }
  if (!data[0].length) throw new Error("This file has no audio in it");
  const name = file.name.replace(/\.[^.]+$/, "") || "Untitled";
  const p = await api.create(name);
  if (folder) await api.update(p.id, { folder });
  const sha = codecs.sha256(bytes);
  const parts = await api.putBlob(p.id, file);
  const sid = newId();
  const doc = emptyDoc(decoded.rate, data.length);
  doc.sources[sid] = { kind: "original", name: file.name, type: file.type, size: file.size, sha256: sha, parts, frames: data[0].length, channels: data.length, rate: decoded.rate, format: decoded.format, raw, downmix: data.length !== decoded.data.length };
  doc.original = sid;
  doc.list = [{ s: sid, o: 0, n: data[0].length }];
  doc.meta = { ...decoded.meta };
  doc.bits = decoded.bits || 24;
  doc.log.push({ t: now(), op: "Import", detail: `${file.name}, ${decoded.format}, ${decoded.rate} Hz, SHA-256 ${sha}${note}` });
  await api.update(p.id, { content: JSON.stringify(doc), blobs: parts, revision: p.revision, thumb: thumbnail(data) });
  return p.id;
}

export async function blankProject(name, rate, channels, seconds, folder, template) {
  const p = await api.create(name || "Untitled");
  if (folder) await api.update(p.id, { folder });
  const doc = emptyDoc(rate, channels);
  const frames = Math.round(seconds * rate);
  if (frames > 0) doc.list = [{ s: "0", o: 0, n: frames }];
  if (template) { doc.target = template.target; doc.template = template.name; doc.markers = (template.markers || []).map((m) => ({ id: newId(), type: "cue", name: m, start: 0, end: 0 })); }
  doc.log.push({ t: now(), op: "New file", detail: `${rate} Hz, ${channels === 1 ? "mono" : "stereo"}${template ? ", template " + template.name : ""}` });
  await api.update(p.id, { content: JSON.stringify(doc), blobs: [], revision: p.revision });
  return p.id;
}

// A new project holding the given audio (new file from selection).
export async function projectFromAudio(name, chs, rate, meta, folder = "") {
  const p = await api.create(name);
  if (folder) await api.update(p.id, { folder });
  const doc = emptyDoc(rate, chs.length);
  const sid = newId(), parts = await uploadFloat(p.id, chs);
  doc.sources[sid] = { kind: "render", parts, frames: chs[0].length, channels: chs.length, rate };
  doc.list = [{ s: sid, o: 0, n: chs[0].length }];
  doc.meta = { ...meta };
  doc.log.push({ t: now(), op: "New file from selection", detail: `${chs[0].length} frames` });
  await api.update(p.id, { content: JSON.stringify(doc), blobs: parts, revision: p.revision, thumb: thumbnail(chs) });
  return p.id;
}

export async function open(id, progress = () => {}) {
  const project = await api.get(id);
  const doc = project.content ? JSON.parse(project.content) : emptyDoc(48000, 2);
  const audio = new Audio(doc.rate, doc.channels);
  const need = new Set(doc.list.filter((g) => g.s !== "0").map((g) => g.s));
  let done = 0;
  for (const sid of need) {
    const info = doc.sources[sid];
    if (!info) throw new Error("This project refers to audio that is missing");
    progress(`Loading audio ${++done} of ${need.size}…`);
    audio.add(await loadSource(id, sid, info, doc));
  }
  audio.set(doc.list);
  return { project, doc, audio };
}

export async function loadSource(projectId, sid, info, doc) {
  let data;
  if (info.kind === "original") {
    const blob = await api.getBlob(projectId, info.parts, info.type);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const d = info.raw ? rawPcm(bytes, info.raw) : await decode(bytes, info.name);
    data = d.data.length > 2 ? remix(d.data, 2) : d.data;
    if (d.rate !== info.rate) data = await resampleTo(data, d.rate, info.rate);
    if (data[0].length !== info.frames) {
      // The browser decoded a different length than at import (codec padding).
      data = data.map((x) => { const y = new Float32Array(info.frames); y.set(x.subarray(0, info.frames)); return y; });
    }
  } else data = await loadFloat(projectId, info);
  const src = new Source(sid, data, info);
  if (info.channels !== doc.channels && info.kind === "original") src.data = remix(src.data, doc.channels);
  return src;
}

// Uploads sources that are not on the device yet; returns every part used.
export async function save(projectId, doc, audio, revision, extra = {}) {
  const used = audio.used(doc.list);
  if (doc.original) used.add(doc.original);
  for (const sid of used) {
    let info = doc.sources[sid];
    const src = audio.sources.get(sid);
    if (!info?.parts) {
      const parts = await uploadFloat(projectId, src.data);
      info = doc.sources[sid] = { ...(src.info || {}), kind: "render", parts, frames: src.frames, channels: src.data.length, rate: audio.rate };
      src.info = info;
    }
  }
  // Keep only what this state uses.
  const sources = {};
  for (const sid of used) sources[sid] = doc.sources[sid];
  doc.sources = sources;
  const blobs = [...new Set(Object.values(sources).flatMap((s) => s.parts))];
  return api.update(projectId, { content: JSON.stringify(doc), blobs, revision, ...extra });
}

export function thumbnail(chs) {
  const c = document.createElement("canvas");
  c.width = 300; c.height = 120;
  const g = c.getContext("2d"), n = chs[0].length, step = n / 300;
  const accent = getComputedStyle(document.body).getPropertyValue("--accent").trim() || "#0071e3";
  g.fillStyle = accent;
  for (let x = 0; x < 300; x++) {
    let lo = 0, hi = 0;
    const a = Math.floor(x * step), b = Math.min(n, Math.floor((x + 1) * step));
    const skip = Math.max(1, Math.floor((b - a) / 400));
    for (const ch of chs) for (let i = a; i < b; i += skip) { const v = ch[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    g.fillRect(x, 60 - hi * 56, 1, Math.max(1, (hi - lo) * 56));
  }
  return c.toDataURL("image/png");
}

// ---------------------------------------------------------------- Export
export const FORMATS = {
  wav: { label: "WAV", ext: "wav", depths: [[16, "16-bit"], [24, "24-bit"], [32, "32-bit integer"], ["f32", "32-bit float"], [8, "8-bit"]] },
  aiff: { label: "AIFF", ext: "aiff", depths: [[16, "16-bit"], [24, "24-bit"], [8, "8-bit"]] },
  flac: { label: "FLAC (lossless)", ext: "flac", depths: [[16, "16-bit"], [24, "24-bit"]] },
};

// Prepares audio for export: channels, rate, loudness. Returns float arrays.
export async function prepare(chs, rate, { channels, toRate, target, progress }) {
  let out = channels && channels !== chs.length ? remix(chs, channels) : chs;
  if (toRate && toRate !== rate) out = await resampleTo(out, rate, toRate);
  const r = toRate || rate;
  let report = null;
  if (target) {
    const m = new Loudness(r, out.length);
    for (let at = 0; at < out[0].length; at += 1 << 16) m.push(out.map((x) => x.subarray(at, at + (1 << 16))));
    const before = m.result();
    if (!Number.isFinite(before.integrated)) throw new Error("This audio is too quiet to measure its loudness");
    const g = dbToGain(target.lufs - before.integrated);
    out = out.map((x) => x.map((v) => v * g));
    if (before.truePeak + (target.lufs - before.integrated) > target.peak) {
      const src = { length: out[0].length, read: (a, n) => out.map((x) => { const y = new Float32Array(n); y.set(x.subarray(a, a + n)); return y; }) };
      out = await render(byId.limiter, { ceiling: target.peak - 0.3, look: 5, release: 60 }, src, { rate: r, channels: out.length }, progress);
    }
    report = { before: before.integrated, gain: target.lufs - before.integrated };
  }
  return { chs: out, rate: r, report };
}

export function encode(format, chs, rate, { depth, dither, meta }) {
  if (format === "flac") return codecs.writeFlac(chs, rate, { bits: +depth, dither, meta });
  if (format === "aiff") return codecs.writeAiff(chs, rate, { bits: +depth, dither, meta });
  return codecs.writeWav(chs, rate, { bits: depth === "f32" ? 32 : +depth, float: depth === "f32", dither, meta });
}

export const totalFrames = listLength;
