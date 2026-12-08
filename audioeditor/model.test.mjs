// node --test model.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { Audio, Source, splice, slice, silence, length, zeroCrossing } from "./static/model.js";
import { EFFECTS, render, byId, noisePrint, findClicks, findClipping, findSilence } from "./static/effects.js";
import { Loudness } from "./static/loudness.js";
import * as dsp from "./static/dsp.js";
import * as codecs from "./static/codecs.js";

const rate = 48000;
const sig = (n = rate * 2) => [dsp.tone({ freq: 440, amp: 0.5 }, n, rate), dsp.noise("pink", n, 0.3, 7)];
const audioOf = (chs) => {
  const a = new Audio(rate, chs.length);
  a.add(new Source("a", chs));
  a.set([{ s: "a", o: 0, n: chs[0].length }]);
  return a;
};
const srcOf = (a) => ({ length: a.length, read: (at, k) => a.read(at, k) });

test("edit list", () => {
  const [l, r] = sig(1000);
  const a = audioOf([l, r]);
  let list = splice(a.list, 100, 200);
  assert.equal(length(list), 900);
  list = splice(list, 50, 50, [silence(10)]);
  assert.equal(length(list), 910);
  a.set(list);
  const out = a.read(40, 30);
  assert.equal(out[0][9], l[49]);
  assert.equal(out[0][10], 0);
  assert.equal(out[0][20], l[50]);
  assert.deepEqual(slice(a.list, 0, 60).map((g) => g.n), [50, 10]);
  // merging back
  a.set(splice(splice(a.list, 50, 60), 100, 100, slice([{ s: "a", o: 0, n: 1000 }], 150, 200)));
  assert.equal(a.read(100, 1)[0][0], l[150]);
  assert.equal(a.read(150, 1)[0][0], l[200]);
  const cols = a.columns(0, 0, 10, 20);
  assert.ok(cols.max[0] >= cols.min[0]);
  assert.ok(zeroCrossing(a, 500) >= 0);
});

test("peaks match samples", () => {
  const x = dsp.noise("white", 300000, 1, 3);
  const s = new Source("n", [x]);
  const into = [Infinity, -Infinity];
  s.range(0, 1234, 250000, into);
  let lo = Infinity, hi = -Infinity;
  for (let i = 1234; i < 250000; i++) { lo = Math.min(lo, x[i]); hi = Math.max(hi, x[i]); }
  assert.equal(into[0], lo); assert.equal(into[1], hi);
});

test("every effect runs and stays finite", async () => {
  const a = audioOf(sig());
  const info = { rate, channels: 2, print: noisePrint(a.read(0, 9600)) };
  for (const e of EFFECTS) {
    const out = await render(e, {}, srcOf(a), info);
    assert.equal(out.length, 2, e.id);
    if (!e.lengthChanging) assert.equal(out[0].length, a.length, e.id);
    for (const x of out) for (let i = 0; i < x.length; i += 97) assert.ok(Number.isFinite(x[i]), e.id + " gives " + x[i]);
  }
});

test("normalise and limiter", async () => {
  const a = audioOf(sig());
  const n = await render(byId.normalize, { target: -1 }, srcOf(a), { rate, channels: 2 });
  const peak = Math.max(...n.map((x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
  assert.ok(Math.abs(dsp.gainToDb(peak) + 1) < 0.01, "peak " + dsp.gainToDb(peak));
  const lim = await render(byId.limiter, { boost: 12, ceiling: -3 }, srcOf(a), { rate, channels: 2 });
  const lp = Math.max(...lim.map((x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
  assert.ok(lp <= dsp.dbToGain(-3) + 1e-6);
  const latency = await render(byId.amplify, { left: 0, right: 0 }, srcOf(a), { rate, channels: 2 });
  assert.equal(latency[0][1000], a.read(1000, 1)[0][0]);
});

test("stretch keeps length", () => {
  const [l] = sig();
  const out = dsp.stretch([l], rate, 1.5);
  assert.equal(out[0].length, Math.round(l.length / 1.5));
});

test("loudness of a 1 kHz sine at -20 dBFS in both channels is -20 LUFS", () => {
  const x = dsp.tone({ freq: 1000, amp: dsp.dbToGain(-20) }, rate * 5, rate);
  const m = new Loudness(rate, 2);
  m.push([x, x]);
  const r = m.result();
  assert.ok(Math.abs(r.integrated + 20) < 0.1, String(r.integrated));
  assert.ok(Math.abs(r.truePeak + 20) < 0.2, String(r.truePeak));
});

test("finders", () => {
  const x = dsp.tone({ freq: 200, amp: 0.3 }, rate, rate);
  x[10000] = 0.9;
  assert.ok(findClicks(x, rate).some(([a, b]) => a <= 10000 && b > 10000));
  const y = dsp.tone({ freq: 100, amp: 2 }, rate, rate).map((v) => dsp.clamp(v, -1, 1));
  assert.ok(findClipping(y).length > 10);
  const z = new Float32Array(rate); z.fill(0.5, 0, 1000);
  assert.equal(findSilence([z], rate).length, 1);
});

test("wav round trip", async () => {
  const chs = sig(5000);
  const blob = codecs.writeWav(chs, rate, { bits: 32, float: true, meta: { title: "x" } });
  const back = codecs.readWav(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(back.meta.title, "x");
  assert.deepEqual(back.data[1], chs[1]);
});
