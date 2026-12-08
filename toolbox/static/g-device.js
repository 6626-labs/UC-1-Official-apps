// Tools about this UC-1 and the computer it is plugged into.
import { tool, text, choice, lines, onDevice } from "./util.js";
import { el, area, button, labelled } from "./ui.js";

const line = (id, label, value) => ({ id, label, value, line: true });

function hashPicker(root, ctx, extra) {
  const file = el("input", { type: "file" });
  const hash = el("input", { className: "mono", autocomplete: "off", spellcheck: false, value: ctx.values.sha256 || "" });
  const note = el("input", { autocomplete: "off", value: ctx.values.note || "" });
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    const { checksum } = await import("./tools-file.js");
    hash.value = /SHA-256: ([0-9a-f]{64})/.exec(await checksum(f, ""))[1];
    note.value ||= f.name;
  };
  root.append(...labelled("File (hashed in this browser, never uploaded)", file), ...labelled("SHA-256", hash), ...labelled("Note", note), ...extra);
  return () => ({ sha256: hash.value, note: note.value, computerTime: new Date().toISOString() });
}

function sealed(root, ctx) {
  const out = area({ readOnly: true, id: "out" });
  let values;
  values = hashPicker(root, ctx, []);
  root.append(button("Seal with this UC-1's key", async () => {
    ctx.fail("");
    try { out.value = await onDevice("seal")(values()); } catch (e) { ctx.fail(e); }
  }, ""), ...labelled("Receipt (copy it somewhere safe)", out));
}

function custody(root, ctx) {
  const out = area({ readOnly: true, id: "out" });
  const values = hashPicker(root, ctx, []);
  const call = async (extra) => {
    ctx.fail("");
    try { out.value = await onDevice("custody")(extra); } catch (e) { ctx.fail(e); }
  };
  root.append(el("div", { className: "row" }, button("Add to the log", () => call(values()), ""), button("Show log", () => call({})), button("Export signed log", () => call({ mode: "export" }))), ...labelled("Log", out));
  call({});
}

async function clockCheck() {
  const before = Date.now();
  const device = await onDevice("time")({});
  const after = Date.now();
  const mid = (before + after) / 2, diff = Date.parse(device) - mid;
  return `UC-1 clock:     ${device}\nThis computer:  ${new Date(mid).toISOString()}\nDifference: ${(diff / 1000).toFixed(2)} s (±${((after - before) / 2000 + 0.001).toFixed(3)} s)\n\nNeither clock is a trusted time source.`;
}

const hostFacts = () => [["Browser (as it claims)", navigator.userAgent], ["Languages", navigator.languages.join(", ")], ["Time zone", Intl.DateTimeFormat().resolvedOptions().timeZone],
  ["Screen", `${screen.width} × ${screen.height}, ${screen.colorDepth}-bit, pixel ratio ${devicePixelRatio}`], ["Window", `${innerWidth} × ${innerHeight}`],
  ["Logical processors", navigator.hardwareConcurrency], ["Touch points", navigator.maxTouchPoints], ["Cookies enabled", navigator.cookieEnabled], ["Do Not Track", navigator.doNotTrack ?? "not set"],
  ["Reports it is online", navigator.onLine], ["Secure context", isSecureContext]].map(([k, v]) => `${k}: ${v}`).join("\n");

function keyboardTest(root) {
  const box = el("input", { placeholder: "Click here and press every key", ariaLabel: "Keyboard test", autocomplete: "off" });
  const seen = new Set(), down = new Set();
  const board = el("div", { className: "keys" });
  const status = el("p", { className: "note" });
  const rows = ["Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12", "Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace",
    "Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash", "CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter",
    "ShiftLeft IntlBackslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight", "ControlLeft MetaLeft AltLeft Space AltRight MetaRight ControlRight ArrowLeft ArrowUp ArrowDown ArrowRight"];
  const keys = new Map();
  for (const r of rows) board.append(el("div", {}, ...r.split(" ").map((code) => { const k = el("span", { textContent: code.replace(/^(Key|Digit|Arrow)/, "") }); keys.set(code, k); return k; })));
  box.onkeydown = (e) => {
    e.preventDefault();
    seen.add(e.code);
    down.add(e.code);
    keys.get(e.code)?.classList.add("hit", "down");
    status.textContent = `${seen.size} different keys seen · ${down.size} held now · last: ${e.code}`;
  };
  box.onkeyup = (e) => { e.preventDefault(); down.delete(e.code); keys.get(e.code)?.classList.remove("down"); };
  root.append(box, status, board, button("Reset", () => { seen.clear(); keys.forEach((k) => k.classList.remove("hit", "down")); status.textContent = ""; }));
}

function screenTest(root) {
  const stage = el("div", { className: "stage", tabIndex: 0 });
  const colours = ["#000", "#fff", "#f00", "#0f0", "#00f", "#808080", "linear-gradient(90deg,#000,#fff)"];
  let i = 0;
  const next = () => (stage.style.background = colours[i++ % colours.length]);
  stage.onclick = stage.onkeydown = next;
  next();
  root.append(el("p", { className: "note", textContent: `Screen ${screen.width} × ${screen.height}. Click the box for the next colour and look for dots that do not change.` }),
    button("Full screen", () => stage.requestFullscreen?.().catch(() => {})), stage);
}

function pointerTest(root) {
  const stage = el("div", { className: "stage light" });
  const status = el("p", { className: "note", textContent: "Move, click, scroll and touch inside the box." });
  const seen = new Set();
  const log = (what) => { seen.add(what); status.textContent = "Seen: " + [...seen].join(", "); };
  stage.onpointerdown = (e) => {
    log(`${e.pointerType} ${["left", "middle", "right", "back", "forward"][e.button] ?? ""} button`);
  };
  stage.onpointermove = (e) => {
    const dot = el("i");
    dot.style.left = e.offsetX + "px";
    dot.style.top = e.offsetY + "px";
    stage.append(dot);
    while (stage.childElementCount > 300) stage.firstChild.remove();
  };
  stage.onwheel = (e) => { e.preventDefault(); log(e.deltaY > 0 ? "scroll down" : "scroll up"); };
  stage.oncontextmenu = (e) => e.preventDefault();
  stage.ondblclick = () => log("double click");
  root.append(status, stage);
}

function speakerTest(root, ctx) {
  let audio = null;
  const stop = () => { audio?.close(); audio = null; };
  const play = (pan, hz) => {
    try {
      stop();
      audio = new AudioContext();
      const osc = audio.createOscillator(), gain = audio.createGain(), side = audio.createStereoPanner();
      osc.frequency.value = hz;
      gain.gain.value = 0.1;
      side.pan.value = pan;
      osc.connect(gain).connect(side).connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + 1.2);
    } catch (e) { ctx.fail(e); }
  };
  root.append(el("p", { className: "note", textContent: "Quiet tones. Lower the volume first." }), el("div", { className: "row" },
    button("Left", () => play(-1, 440)), button("Right", () => play(1, 440)), button("Both, low (100 Hz)", () => play(0, 100)), button("Both, high (8 kHz)", () => play(0, 8000)), button("Stop", stop)));
  return stop;
}

// Published test vectors, run against this browser and this UC-1.
const vectors = [
  ["hash", { in: "abc" }, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  ["hmac", { in: "The quick brown fox jumps over the lazy dog", key: "key" }, "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"],
  ["hash-more", { in: "abc" }, "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532"],
  ["jwt-verify", { in: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", key: "your-256-bit-secret" }, "is valid"],
  ["base64", { in: "foobar", dir: "encode" }, "Zm9vYmFy"],
  ["base32", { in: "foobar", dir: "encode" }, "MZXW6YTBOI======"],
  ["hex", { in: "hi", dir: "encode" }, "6869"],
  ["url", { in: "a b", dir: "encode" }, "a%20b"],
  ["json-minify", { in: "{ }" }, "{}"],
  ["tape", { in: "0.1\n0.2" }, "0.3"],
  ["iban", { in: "GB82 WEST 1234 5698 7654 32" }, "correct"],
  ["cvss", { in: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }, "9.8"],
  ["check-digit", { in: "4006381333931" }, "correct"],
  ["subnet", { in: "10.0.0.1/24" }, "10.0.0.255"],
];

export async function selfTest(tools) {
  const out = [];
  let failed = 0;
  for (const [id, values, want] of vectors) {
    const t = tools.find((t) => t.id === id);
    let ok = false;
    try { ok = String(await t.run(values)).includes(want); } catch { ok = false; }
    if (!ok) failed++;
    out.push(`${ok ? "pass" : "FAIL"}  ${t?.name || id}`);
  }
  const { Sha256 } = await import("./sha256.js");
  const streamed = new Sha256().update(new TextEncoder().encode("abc")).hex() === vectors[0][2];
  if (!streamed) failed++;
  out.push(`${streamed ? "pass" : "FAIL"}  File checksum in this browser`);
  return [failed ? `${failed} CHECK(S) FAILED. Do not rely on those tools.` : `All ${out.length} checks passed.`, "", ...out].join("\n");
}

const g = "This device and computer";
export const deviceTools = (tools) => [
  { group: g, id: "receipt", name: "Sealed receipt for a file", keywords: "evidence sign timestamp proof", device: true, render: sealed, note: "Not a trusted timestamp; the key is not in secure hardware" },
  tool(g, "receipt-verify", "Verify a receipt", onDevice("receipt-verify"), [text("Receipt"), line("sha256", "SHA-256 of the file (optional)")]),
  { group: g, id: "custody", name: "Custody log", keywords: "chain of custody evidence", device: true, render: custody, note: "A signed, linked record; not a trusted timestamp" },
  tool(g, "clock", "Clock check: UC-1 and this computer", clockCheck, [], { device: true, random: true }),
  tool(g, "host-facts", "What this computer tells a web page", hostFacts, [], { random: true }),
  { group: g, id: "keyboard-test", name: "Keyboard tester", keywords: "keys hardware", render: keyboardTest },
  { group: g, id: "screen-test", name: "Screen and dead pixel test", keywords: "monitor", render: screenTest },
  { group: g, id: "pointer-test", name: "Mouse, trackpad and touch test", keywords: "click", render: pointerTest },
  { group: g, id: "speaker-test", name: "Speaker and tone test", keywords: "audio sound", render: speakerTest },
  tool(g, "self-test", "Self-test", () => selfTest(tools), [], { random: true, keywords: "test vectors verify" }),
  tool(g, "recovery-sheet", "Printable hand-over sheet", async (v) => (v.in.trim() ? onDevice("barcode")({ in: v.in, format: "QR code", output: "PNG" }) : ""),
    [text("Text to put in a QR code (print it, then keep it safe)")], { device: true, secret: true }),
];
