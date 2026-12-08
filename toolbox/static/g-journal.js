import { tool, text, choice, lines } from "./util.js";
import { el, area, button, labelled, readFile, download } from "./ui.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;

export function parseCoords(s) {
  const t = s.trim().toUpperCase();
  const plain = /^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  let lat, lon;
  if (plain) [lat, lon] = [+plain[1], +plain[2]];
  else {
    const parts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*[°D ]\s*(?:(\d+(?:\.\d+)?)\s*['′M ]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″]|'')?\s*)?([NSEW])/g)];
    if (parts.length !== 2) throw new Error("Use 45.5017, -73.5673 or 45°30'6\"N 73°34'2\"W");
    for (const [, d, m = 0, sec = 0, hemi] of parts) {
      const value = (+d + m / 60 + sec / 3600) * (hemi === "S" || hemi === "W" ? -1 : 1);
      if (hemi === "N" || hemi === "S") lat = value; else lon = value;
    }
  }
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error("Latitude is up to 90, longitude up to 180");
  return [lat, lon];
}

export function utm(lat, lon) {
  if (lat < -80 || lat > 84) return null;
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  let zone = Math.min(60, Math.floor((lon + 180) / 6) + 1);
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
  const phi = rad(lat), dl = rad(lon - (zone * 6 - 183));
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2), T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, A = dl * Math.cos(phi);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi) - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi));
  const easting = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
  let northing = k0 * (M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  if (lat < 0) northing += 10000000;
  const band = "CDEFGHJKLMNPQRSTUVWXX"[Math.floor((lat + 80) / 8)];
  return { zone, band, easting, northing };
}

export function mgrs(u) {
  const column = ["ABCDEFGH", "JKLMNPQR", "STUVWXYZ"][(u.zone - 1) % 3][Math.floor(u.easting / 100000) - 1];
  const rows = "ABCDEFGHJKLMNPQRSTUV";
  const row = rows[(Math.floor(u.northing / 100000) + (u.zone % 2 ? 0 : 5)) % 20];
  const five = (v) => String(Math.floor(v % 100000)).padStart(5, "0");
  return `${u.zone}${u.band} ${column}${row} ${five(u.easting)} ${five(u.northing)}`;
}

export function plusCode(lat, lon) {
  const alphabet = "23456789CFGHJMPQRVWX";
  let y = Math.floor((Math.min(lat, 89.99999999) + 90) * 8000 + 1e-6), x = Math.floor((((lon + 180) % 360 + 360) % 360) * 8000 + 1e-6), out = "";
  for (let i = 0; i < 5; i++) {
    out = alphabet[y % 20] + alphabet[x % 20] + out;
    y = Math.floor(y / 20);
    x = Math.floor(x / 20);
  }
  return out.slice(0, 8) + "+" + out.slice(8);
}

export function distance([lat1, lon1], [lat2, lon2]) {
  const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const km = 2 * 6371.0088 * Math.asin(Math.sqrt(h));
  const bearing = (deg(Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl))) + 360) % 360;
  return { km, bearing };
}

// NOAA solar position equations.
export function sun(date, lat, lon) {
  const jd = date.getTime() / 86400000 + 2440587.5, c = (jd - 2451545) / 36525;
  const L0 = (280.46646 + c * (36000.76983 + 0.0003032 * c)) % 360, M = 357.52911 + c * (35999.05029 - 0.0001537 * c);
  const e = 0.016708634 - c * (0.000042037 + 0.0000001267 * c);
  const eq = Math.sin(rad(M)) * (1.914602 - c * (0.004817 + 0.000014 * c)) + Math.sin(rad(2 * M)) * (0.019993 - 0.000101 * c) + Math.sin(rad(3 * M)) * 0.000289;
  const omega = 125.04 - 1934.136 * c, lambda = L0 + eq - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const obliq = 23 + (26 + (21.448 - c * (46.815 + c * (0.00059 - c * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(rad(omega));
  const decl = deg(Math.asin(Math.sin(rad(obliq)) * Math.sin(rad(lambda))));
  const y = Math.tan(rad(obliq / 2)) ** 2;
  const eot = 4 * deg(y * Math.sin(2 * rad(L0)) - 2 * e * Math.sin(rad(M)) + 4 * e * y * Math.sin(rad(M)) * Math.cos(2 * rad(L0)) - 0.5 * y * y * Math.sin(4 * rad(L0)) - 1.25 * e * e * Math.sin(2 * rad(M)));
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const hour = ((((minutes + eot + 4 * lon) % 1440) + 1440) % 1440) / 4 - 180;
  const zenith = deg(Math.acos(Math.min(1, Math.max(-1, Math.sin(rad(lat)) * Math.sin(rad(decl)) + Math.cos(rad(lat)) * Math.cos(rad(decl)) * Math.cos(rad(hour))))));
  const az = deg(Math.acos(Math.min(1, Math.max(-1, (Math.sin(rad(lat)) * Math.cos(rad(zenith)) - Math.sin(rad(decl))) / (Math.cos(rad(lat)) * Math.sin(rad(zenith)))))));
  return { elevation: 90 - zenith, azimuth: hour > 0 ? (az + 180) % 360 : (540 - az) % 360 };
}

export function postTime(raw) {
  const m = /(\d{15,20})/.exec(raw);
  if (/linkedin/i.test(raw) && m) return `LinkedIn: ${new Date(Number(BigInt(m[1]) >> 22n)).toISOString()}`;
  if (!m) throw new Error("Paste a numeric post ID or its link");
  const n = BigInt(m[1]);
  const read = (name, ms) => `${name}: ${new Date(Number(ms)).toISOString()}`;
  const out = [read("X / Twitter snowflake", (n >> 22n) + 1288834974657n), read("Discord snowflake", (n >> 22n) + 1420070400000n), read("TikTok video ID", (n >> 32n) * 1000n), read("Instagram media ID", (n >> 23n) + 1314220021721n), read("Mastodon ID", n >> 16n)];
  return out.join("\n") + "\n\nUse only the line for the service the ID came from.";
}

export function stats(v) {
  const num = (s, what) => { const n = Number(s.replace(/[,\s$%]/g, "")); if (!s.trim() || !Number.isFinite(n)) throw new Error("Enter " + what); return n; };
  if (v.kind === "percent change") { const a = num(v.a, "the old value"), b = num(v.b, "the new value"); if (!a) throw new Error("The old value cannot be zero"); return `${((b - a) / Math.abs(a) * 100).toFixed(2)}%`; }
  if (v.kind === "rate per 100,000") { const a = num(v.a, "the count"), b = num(v.b, "the population"); if (!(b > 0)) throw new Error("Population must be positive"); return `${(a / b * 100000).toFixed(2)} per 100,000`; }
  if (v.kind === "margin of error") {
    const n = num(v.a, "the sample size"), p = v.b.trim() ? num(v.b, "the percentage") / 100 : 0.5;
    if (!(n > 1 && p >= 0 && p <= 1)) throw new Error("Sample above 1; percentage 0 to 100");
    return `±${(1.96 * Math.sqrt(p * (1 - p) / n) * 100).toFixed(2)} points at 95% confidence (simple random sample)`;
  }
  const amount = num(v.a, "the amount"), [from, to] = v.b.split(/[,;/ ]+/).filter(Boolean).map(Number);
  if (!(from > 0 && to > 0)) throw new Error("Second box: the old index and the new index, such as 130.4, 161.8");
  return `${(amount * to / from).toFixed(2)} in the new period's money`;
}

export function shiftCaptions(s, seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n)) throw new Error("Seconds, such as 2.5 or -1");
  return s.replace(/(?:(\d\d):)?(\d\d):(\d\d)([,.])(\d{3})/g, (m, h, mi, se, sep, ms) => {
    const t = Math.max(0, Math.round(((+(h || 0)) * 3600 + +mi * 60 + +se + +ms / 1000 + n) * 1000));
    const p = (x, w = 2) => String(x).padStart(w, "0");
    return `${h !== undefined || t >= 3600000 ? p(Math.floor(t / 3600000)) + ":" : ""}${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)}${sep}${p(t % 1000, 3)}`;
  });
}

export async function mediaFacts(file) {
  const read = async (at, n) => new DataView(await file.slice(at, at + n).arrayBuffer());
  const tag = (v, at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => v.getUint8(at + i)));
  const head = await read(0, 44);
  if (head.byteLength >= 44 && tag(head, 0) === "RIFF" && tag(head, 8) === "WAVE") {
    const rate = head.getUint32(24, true), bytes = head.getUint32(28, true);
    return `WAV audio\nChannels: ${head.getUint16(22, true)}\nSample rate: ${rate} Hz\nDuration: about ${((file.size - 44) / bytes).toFixed(2)} s`;
  }
  if (head.byteLength < 8 || tag(head, 4) !== "ftyp") throw new Error("MP4, MOV, M4A and WAV files are supported");
  const out = [`Container: MP4 family (${tag(head, 8)})`];
  let boxes = 0;
  const walk = async (start, end, depth) => {
    for (let at = start; at + 8 <= end && boxes++ < 2000 && depth < 8; ) {
      const h = await read(at, 16);
      let size = h.getUint32(0), body = 8;
      const type = tag(h, 4);
      if (size === 1) { size = Number(h.getBigUint64(8)); body = 16; }
      if (size === 0) size = end - at;
      if (size < body) break;
      if (["moov", "trak", "mdia", "minf", "stbl"].includes(type)) await walk(at + body, Math.min(end, at + size), depth + 1);
      else if (type === "mvhd") {
        const b = await read(at + body, 32), wide = b.getUint8(0) === 1;
        const created = wide ? Number(b.getBigUint64(4)) : b.getUint32(4);
        const scale = b.getUint32(wide ? 20 : 12), length = wide ? Number(b.getBigUint64(24)) : b.getUint32(16);
        out.push(`Duration: ${(length / scale).toFixed(2)} s`);
        if (created) out.push(`Created (as recorded, easily wrong): ${new Date((created - 2082844800) * 1000).toISOString()}`);
      } else if (type === "stsd") {
        const b = await read(at + body, 48);
        if (b.byteLength >= 16) out.push(`Track codec: ${tag(b, 12)}${b.byteLength >= 44 && /avc|hvc|hev|av01|vp0/.test(tag(b, 12)) ? ` ${b.getUint16(40)}x${b.getUint16(42)}` : ""}`);
      }
      at += size;
    }
  };
  await walk(0, file.size, 0);
  return out.join("\n");
}

const checklist = `Before a source's file leaves your hands:
[ ] Remove metadata (File Tools)
[ ] Redact for real, then try to select and copy the hidden text (File Tools)
[ ] Check the file name for names, initials, dates and device names
[ ] Look for names in comments, tracked changes, speaker notes and hidden sheets
[ ] Look at reflections, screens, badges, house numbers and landmarks in pictures
[ ] Consider printer tracking dots and document watermarks on scans
[ ] Consider unique wording or spacing that marks one person's copy
[ ] Do not forward the original message: rebuild from the content
[ ] Ask whether the source could be identified by who had access`;

function loupe(root, ctx) {
  const file = el("input", { type: "file", accept: "image/*" });
  const canvas = el("canvas");
  const info = el("p", { className: "note" });
  const slider = (label, min, max, value) => {
    const i = el("input", { type: "range", min, max, value, ariaLabel: label });
    i.oninput = draw;
    return [el("span", { textContent: label }), i];
  };
  let img = null, flipped = false, grid = false, points = [];
  const [zl, zoom] = slider("Zoom", 10, 800, 100), [bl, bright] = slider("Brightness", 20, 300, 100), [cl, contrast] = slider("Contrast", 20, 400, 100);
  function draw() {
    if (!img) return;
    const scale = Math.min(zoom.value / 100, 4000 / Math.max(img.width, img.height));
    canvas.width = img.width * scale;
    canvas.height = img.height * scale;
    canvas.style.maxWidth = "none";
    const c = canvas.getContext("2d");
    c.imageSmoothingEnabled = scale < 2;
    c.filter = `brightness(${bright.value}%) contrast(${contrast.value}%)`;
    if (flipped) { c.translate(canvas.width, 0); c.scale(-1, 1); }
    c.drawImage(img, 0, 0, canvas.width, canvas.height);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.filter = "none";
    c.strokeStyle = "#f33";
    if (grid) for (let i = 1; i < 6; i++) {
      c.strokeRect((canvas.width * i) / 6, 0, 0, canvas.height);
      c.strokeRect(0, (canvas.height * i) / 6, canvas.width, 0);
    }
    if (points.length === 2) {
      c.beginPath();
      c.moveTo(points[0][0] * scale, points[0][1] * scale);
      c.lineTo(points[1][0] * scale, points[1][1] * scale);
      c.stroke();
    }
    info.textContent = `${img.width} × ${img.height} pixels${points.length === 2 ? ` · measured ${Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1]).toFixed(1)} px` : " · click two points to measure"}`;
  }
  canvas.onclick = (e) => {
    if (!img) return;
    const scale = canvas.width / img.width;
    if (points.length === 2) points = [];
    points.push([e.offsetX / scale, e.offsetY / scale]);
    draw();
  };
  file.onchange = async () => {
    try {
      const next = new Image();
      next.src = await readFile(file.files[0]);
      await next.decode();
      img = next;
      points = [];
      ctx.fail("");
      draw();
    } catch { ctx.fail("That file is not a picture this browser can show"); }
  };
  root.append(...labelled("Picture (view only; the file is not changed)", file),
    el("div", { className: "row" }, zl, zoom, bl, bright, cl, contrast, button("Flip", () => { flipped = !flipped; draw(); }), button("Grid", () => { grid = !grid; draw(); })),
    info, el("div", { className: "scroll" }, canvas));
}

// A small file as numbered QR codes on paper, and back again.
export async function toSheets(bytes, name, chunk = 600) {
  const { Sha256 } = await import("./sha256.js");
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const data = btoa(bin), total = Math.ceil(data.length / chunk) || 1;
  const sum = new Sha256().update(bytes).hex().slice(0, 16);
  return Array.from({ length: total }, (_, i) => `UC1P|${sum}|${i + 1}|${total}|${encodeURIComponent(name)}|${data.slice(i * chunk, (i + 1) * chunk)}`);
}

export async function fromSheets(texts) {
  const { Sha256 } = await import("./sha256.js");
  const parts = new Map();
  let meta = null;
  for (const t of texts) {
    const m = /^UC1P\|([0-9a-f]{16})\|(\d+)\|(\d+)\|([^|]*)\|([A-Za-z0-9+/=]*)$/.exec(t.trim());
    if (!m) continue;
    meta ||= { sum: m[1], total: +m[3], name: decodeURIComponent(m[4]) };
    if (m[1] !== meta.sum) throw new Error("The codes belong to different files");
    parts.set(+m[2], m[5]);
  }
  if (!meta) throw new Error("No sheet codes found");
  const missing = Array.from({ length: meta.total }, (_, i) => i + 1).filter((i) => !parts.has(i));
  if (missing.length) throw new Error("Still missing code " + missing.join(", "));
  const bytes = Uint8Array.from(atob(Array.from({ length: meta.total }, (_, i) => parts.get(i + 1)).join("")), (c) => c.charCodeAt(0));
  if (!new Sha256().update(bytes).hex().startsWith(meta.sum)) throw new Error("The rebuilt file does not match: a code was misread");
  return { name: meta.name, bytes };
}

function paper(root, ctx) {
  const file = el("input", { type: "file" });
  const sheet = el("div", { className: "sheet" });
  const scanned = area();
  const result = el("div", { className: "row" });
  file.onchange = async () => {
    ctx.fail("");
    sheet.textContent = "";
    const f = file.files[0];
    if (!f) return;
    if (f.size > 20 * 1024) return ctx.fail("Up to 20 KB");
    try {
      const { onDevice } = await import("./util.js");
      const parts = await toSheets(new Uint8Array(await f.arrayBuffer()), f.name);
      sheet.style.gridTemplateColumns = "repeat(2, 1fr)";
      for (const [i, p] of parts.entries()) sheet.append(el("figure", {}, el("img", { src: await onDevice("barcode")({ in: p, format: "QR code", output: "PNG" }), alt: "part " + (i + 1) }), el("figcaption", { textContent: `${f.name} · ${i + 1} of ${parts.length}` })));
    } catch (e) { ctx.fail(e); }
  };
  root.append(...labelled("File to put on paper (up to 20 KB)", file), el("div", { className: "row" }, button("Print", () => window.print())), sheet,
    ...labelled("To rebuild: scan every code here, one per line (a USB scanner works)", scanned), button("Rebuild file", async () => {
      ctx.fail("");
      result.textContent = "";
      try {
        const out = await fromSheets(lines(scanned.value));
        result.append(button(`Download ${out.name} (writes to this computer)`, () => download(out.name, out.bytes, "application/octet-stream")));
      } catch (e) { ctx.fail(e); }
    }, ""), result);
}

const g = "Verification and journalism";
export default [
  tool(g, "coords", "Coordinate converter", (v) => {
    const [lat, lon] = parseCoords(v.in), u = utm(lat, lon);
    const dms = (x, p, n) => { const total = Math.round(Math.abs(x) * 36000) / 10; return `${Math.floor(total / 3600)}°${Math.floor(total / 60) % 60}'${(total % 60).toFixed(1)}"${x < 0 ? n : p}`; };
    return [`Decimal: ${lat.toFixed(6)}, ${lon.toFixed(6)}`, `DMS: ${dms(lat, "N", "S")} ${dms(lon, "E", "W")}`,
      u ? `UTM: ${u.zone}${u.band} ${Math.round(u.easting)} ${Math.round(u.northing)}` : "UTM: outside its range", u ? `MGRS: ${mgrs(u)}` : "", `Plus Code: ${plusCode(lat, lon)}`].filter(Boolean).join("\n");
  }, [line("in", "Latitude and longitude")], { keywords: "utm mgrs gps geolocation" }),
  tool(g, "distance", "Distance and bearing", (v) => {
    const d = distance(parseCoords(v.a), parseCoords(v.b));
    return `${d.km.toFixed(3)} km (${(d.km * 0.621371).toFixed(3)} miles)\nInitial bearing: ${d.bearing.toFixed(1)}°`;
  }, [line("a", "From"), line("b", "To")]),
  tool(g, "sun", "Sun position and shadows", (v) => {
    const [lat, lon] = parseCoords(v.place), at = new Date(v.when.trim().replace(" ", "T") + "Z");
    if (Number.isNaN(at.getTime())) throw new Error("UTC time as YYYY-MM-DD HH:MM");
    const s = sun(at, lat, lon);
    return `Sun elevation: ${s.elevation.toFixed(1)}°\nSun direction: ${s.azimuth.toFixed(1)}° from north\n${s.elevation > 0.5 ? `Shadows point to ${((s.azimuth + 180) % 360).toFixed(1)}° and are ${(1 / Math.tan(rad(s.elevation))).toFixed(2)} × the object's height` : "The sun is down or on the horizon"}`;
  }, [line("place", "Place (latitude, longitude)"), line("when", "UTC time (YYYY-MM-DD HH:MM)")], { keywords: "chronolocation" }),
  { group: g, id: "loupe", name: "Image loupe and measure", keywords: "zoom levels flip photo verify", render: loupe },
  tool(g, "post-time", "Social post ID to time", (v) => postTime(v.in), [line("in", "Post ID or link")], { note: "Decodes known ID formats; services can change them" }),
  tool(g, "stats", "Reporting arithmetic", stats, [choice("kind", "Work out", ["percent change", "rate per 100,000", "margin of error", "inflation adjustment"]), line("a", "First value (old value, count, sample size or amount)"), line("b", "Second (new value, population, percentage, or two index values)")], { keywords: "per capita poll" }),
  tool(g, "anonymise-checklist", "Source protection checklist", () => checklist, []),
  tool(g, "captions", "Shift subtitle and transcript times", (v) => shiftCaptions(v.in, v.seconds), [text("SRT, VTT or transcript"), line("seconds", "Shift by seconds", "1.0")], { keywords: "srt vtt timecode" }),
  tool(g, "headline", "Length limits", (v) => {
    const n = [...v.in].length, words = (v.in.match(/\S+/g) || []).length;
    return [["Headline", 70], ["Search description", 160], ["SMS", 160], ["Post (X)", 280], ["Post (Mastodon)", 500]].map(([name, max]) => `${name}: ${n}/${max}${n > max ? "  OVER by " + (n - max) : ""}`).join("\n") + `\nWords: ${words} (about ${Math.max(1, Math.round(words / 230))} min read)`;
  }, [text()]),
  tool(g, "media-facts", "Audio and video file facts", (v) => (v.file ? mediaFacts(v.file) : ""), [{ id: "file", label: "MP4, MOV, M4A or WAV (stays in this browser)", file: true, raw: true }], { keywords: "codec duration metadata" }),
  { group: g, id: "paper", name: "Paper hand-off (file to QR sheets)", keywords: "airgap print offline", device: true, render: paper },
];
