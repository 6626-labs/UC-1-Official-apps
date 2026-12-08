// Playback: pulls blocks from a source (the edit list, or a rendered effect
// preview), optionally time-stretches them, and schedules them back to back
// on an AudioContext. Works over plain HTTP (no AudioWorklet needed).
import { Stretch } from "./dsp.js";
import { Loudness } from "./loudness.js";

const BLOCK = 4096;

export class Player {
  constructor() {
    this.ctx = null;
    this.playing = false;
    this.speed = 1;
    this.queue = []; // { when, end, frame, frames, levels }
    this.listeners = new Set();
    this.volume = 1;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(this); }
  context(rate) {
    if (!this.ctx || this.ctx.sampleRate !== rate) {
      this.ctx?.close();
      try { this.ctx = new AudioContext({ sampleRate: rate, latencyHint: "playback" }); }
      catch { throw new Error(`This browser cannot play audio at ${rate} Hz`); }
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.gain.gain.value = this.volume;
    }
    return this.ctx;
  }
  setVolume(v) { this.volume = v; if (this.gain) this.gain.gain.value = v; }
  // src: { read(at, n), length, rate, channels }. from: first frame. loop: [a, b] or null.
  async play(src, from, { loop = null, to = null, process = null } = {}) {
    this.stop(false);
    const ctx = this.context(src.rate);
    if (ctx.state !== "running") await ctx.resume();
    this.src = src;
    this.loop = loop && loop[1] - loop[0] > 256 ? loop : null;
    this.to = to ?? src.length;
    this.process = process;
    this.next = from;
    this.when = ctx.currentTime + 0.06;
    this.stretch = this.speed !== 1 ? new Stretch(src.channels, src.rate, this.speed) : null;
    this.meter = new Loudness(src.rate, src.channels, false);
    this.playing = true;
    this.nodes = [];
    this.queue = [];
    this.startFrame = from;
    this.pump();
    this.timer = setInterval(() => this.pump(), 40);
    this.emit();
  }
  pump() {
    if (!this.playing) return;
    const ctx = this.ctx, ahead = document.hidden ? 1.5 : 0.35;
    while (this.when < ctx.currentTime + ahead) {
      if (!this.loop && this.next >= this.to) {
        if (!this.queue.length || ctx.currentTime > this.queue[this.queue.length - 1].end) { this.stop(); return; }
        break;
      }
      let n = BLOCK;
      if (this.loop) n = Math.min(n, this.loop[1] - this.next);
      else n = Math.min(n, this.to - this.next);
      const frame = this.next;
      let chs = this.src.read(frame, n);
      this.next += n;
      if (this.loop && this.next >= this.loop[1]) this.next = this.loop[0];
      if (this.process) chs = this.process(chs, frame) || chs;
      let out = chs;
      if (this.stretch) { this.stretch.push(chs); out = this.stretch.pull(); if (!out[0].length) continue; }
      this.meter.push(out);
      const buf = ctx.createBuffer(out.length, out[0].length, this.src.rate);
      out.forEach((x, c) => buf.copyToChannel(x, c));
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(this.gain);
      if (this.when < ctx.currentTime) this.when = ctx.currentTime + 0.02; // underrun: skip ahead
      node.start(this.when);
      const dur = buf.duration;
      const levels = out.map((x) => {
        let peak = 0, sum = 0;
        for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; sum += x[i] * x[i]; }
        return { peak, rms: Math.sqrt(sum / x.length) };
      });
      this.queue.push({ when: this.when, end: this.when + dur, frame, frames: n, levels, momentary: this.meter.momentary(), shortTerm: this.meter.shortTerm(), out });
      this.nodes.push(node);
      node.onended = () => { this.nodes = this.nodes.filter((x) => x !== node); };
      this.when += dur;
    }
    const now = ctx.currentTime;
    while (this.queue.length > 1 && this.queue[1].when <= now - 0.5) this.queue.shift();
  }
  // The block being heard now.
  current() {
    if (!this.playing || !this.queue.length) return null;
    const now = this.ctx.currentTime - (this.ctx.outputLatency || 0);
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i].when <= now) return { block: this.queue[i], now };
    return { block: this.queue[0], now };
  }
  // Frame being heard now, in source frames.
  position() {
    const c = this.current();
    if (!c) return null;
    const { block, now } = c;
    const t = Math.max(0, Math.min(1, (now - block.when) / (block.end - block.when)));
    return block.frame + Math.round(t * block.frames);
  }
  stop(notify = true) {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.timer);
    for (const n of this.nodes || []) { try { n.stop(); } catch { /* already ended */ } }
    this.nodes = [];
    this.queue = [];
    if (notify) this.emit();
  }
}
