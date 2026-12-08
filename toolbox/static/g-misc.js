// Numbers, colour, images, reference tables and builders.
import { tool, text, choice, lines } from "./util.js";
import { el, button, labelled, readFile } from "./ui.js";
import { b64encode, b64decode } from "./tools-encode.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const num = (s, what = "a number") => { const n = Number(String(s).trim().replace(/,/g, "")); if (!String(s).trim() || !Number.isFinite(n)) throw new Error("Enter " + what); return n; };
const clean = (n) => +n.toPrecision(10);

export function float(raw, size) {
  const bytes = new DataView(new ArrayBuffer(8));
  const hex = /^0x([0-9a-f]+)$/i.exec(raw.trim());
  if (size === "32-bit") hex ? bytes.setUint32(0, Number(BigInt(raw.trim()) & 0xffffffffn)) : bytes.setFloat32(0, raw.trim() === "NaN" ? NaN : num(raw));
  else hex ? bytes.setBigUint64(0, BigInt(raw.trim())) : bytes.setFloat64(0, raw.trim() === "NaN" ? NaN : num(raw));
  const [width, exp] = size === "32-bit" ? [32, 8] : [64, 11];
  const all = width === 32 ? BigInt(bytes.getUint32(0)) : bytes.getBigUint64(0);
  const bits = all.toString(2).padStart(width, "0");
  return `Value: ${width === 32 ? bytes.getFloat32(0) : bytes.getFloat64(0)}\nHex: 0x${all.toString(16).padStart(width / 4, "0")}\nSign: ${bits[0]}\nExponent: ${bits.slice(1, 1 + exp)} (${parseInt(bits.slice(1, 1 + exp), 2) - (2 ** (exp - 1) - 1)} unbiased)\nMantissa: ${bits.slice(1 + exp)}`;
}

const units = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, inch: 0.0254, foot: 0.3048, yard: 0.9144, mile: 1609.344, "nautical mile": 1852 },
  mass: { g: 0.001, kg: 1, tonne: 1000, ounce: 0.028349523125, pound: 0.45359237 },
  area: { "m²": 1, "km²": 1e6, hectare: 1e4, acre: 4046.8564224, "ft²": 0.09290304 },
  volume: { mL: 0.001, L: 1, "m³": 1000, "US gallon": 3.785411784, "imperial gallon": 4.54609, "US cup": 0.2365882365 },
  speed: { "m/s": 1, "km/h": 1 / 3.6, mph: 0.44704, knot: 1852 / 3600 },
  pressure: { Pa: 1, kPa: 1000, bar: 1e5, psi: 6894.757293168, atm: 101325 },
  energy: { J: 1, kJ: 1000, kWh: 3.6e6, kcal: 4184, BTU: 1055.05585262 },
};

export function convertUnit(value, kind) {
  const parts = /^\s*([-+]?[\d,]*\.?\d+(?:[eE][-+]?\d+)?)\s*(.*?)\s*$/.exec(value);
  if (!parts) throw new Error("A number, optionally followed by a unit");
  const n = num(parts[1]), unit = parts[2];
  if (kind === "temperature") {
    const from = (unit || "C").toUpperCase().replace("°", "");
    const c = from === "C" ? n : from === "F" ? (n - 32) * 5 / 9 : from === "K" ? n - 273.15 : NaN;
    if (Number.isNaN(c)) throw new Error("Use C, F or K");
    return `${clean(c)} °C\n${clean(c * 9 / 5 + 32)} °F\n${clean(c + 273.15)} K`;
  }
  const table = units[kind];
  const from = unit ? Object.keys(table).find((u) => u.toLowerCase() === unit.toLowerCase()) : Object.keys(table).find((u) => table[u] === 1);
  if (!from) throw new Error("Units: " + Object.keys(table).join(", "));
  return Object.entries(table).map(([u, size]) => `${clean(n * table[from] / size)} ${u}`).join("\n");
}

// A small calculator: no eval. Integers in hex or binary keep bit operations.
export function calculate(expr) {
  const tokens = expr.match(/0x[0-9a-f]+|0b[01]+|\d+(\.\d+)?([eE][+-]?\d+)?|<<|>>|\*\*|[-+*/%&|^~()]|[a-z]+|\S/gi) || [];
  let at = 0, depth = 0;
  const peek = () => tokens[at];
  const take = () => tokens[at++];
  const levels = [["|"], ["^"], ["&"], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
  const apply = { "|": (a, b) => a | b, "^": (a, b) => a ^ b, "&": (a, b) => a & b, "<<": (a, b) => a * 2 ** b, ">>": (a, b) => Math.floor(a / 2 ** b), "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b, "%": (a, b) => a % b };
  const bits = (op, a, b) => ("|^&".includes(op) ? Number({ "|": BigInt(a) | BigInt(b), "^": BigInt(a) ^ BigInt(b), "&": BigInt(a) & BigInt(b) }[op]) : apply[op](a, b));
  const binary = (level) => {
    if (level === levels.length) return power();
    let v = binary(level + 1);
    while (levels[level].includes(peek())) { const op = take(); v = bits(op, v, binary(level + 1)); }
    return v;
  };
  const power = () => { const base = unary(); if (peek() === "**") { take(); return base ** power(); } return base; };
  const unary = () => {
    if (++depth > 200) throw new Error("Too deeply nested");
    const t = take();
    let v;
    if (t === "-") v = -unary();
    else if (t === "+") v = unary();
    else if (t === "~") v = Number(~BigInt(unary()));
    else if (t === "(") { v = binary(0); if (take() !== ")") throw new Error("Missing )"); }
    else if (/^(0x|0b|\d)/i.test(t || "")) v = Number(t);
    else if (t === "pi") v = Math.PI;
    else if (t === "e") v = Math.E;
    else if (["sqrt", "log", "ln", "abs", "round", "floor", "ceil"].includes(t)) v = { sqrt: Math.sqrt, log: Math.log10, ln: Math.log, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil }[t](unary());
    else throw new Error(t ? `Unexpected "${t}"` : "Incomplete expression");
    depth--;
    return v;
  };
  if (!tokens.length) return "";
  const result = binary(0);
  if (at < tokens.length) throw new Error(`Unexpected "${peek()}"`);
  if (Number.isNaN(result)) throw new Error("Not a number");
  return Number.isInteger(result) && Math.abs(result) < Number.MAX_SAFE_INTEGER ? `${result}\nhex: ${result < 0 ? "-" : ""}0x${Math.abs(result).toString(16)}\nbinary: ${result < 0 ? "-" : ""}${Math.abs(result).toString(2)}` : String(clean(result));
}

const rgb = (s) => { const m = /^#?([0-9a-f]{6})$/i.exec(s.trim()); if (!m) throw new Error("Six hex digits, such as #2f6f6a"); return m[1].match(/../g).map((h) => parseInt(h, 16)); };
const luminance = (c) => c.map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((t, x, i) => t + x * [0.2126, 0.7152, 0.0722][i], 0);

export function contrast(a, b) {
  const [x, y] = [luminance(rgb(a)), luminance(rgb(b))].sort((p, q) => q - p);
  const ratio = (x + 0.05) / (y + 0.05);
  const pass = (need) => (ratio >= need ? "pass" : "FAIL");
  return `Contrast ratio: ${ratio.toFixed(2)}:1\nNormal text AA: ${pass(4.5)}, AAA: ${pass(7)}\nLarge text AA: ${pass(3)}, AAA: ${pass(4.5)}`;
}

export function colourFormats(s) {
  const [r, g, b] = rgb(s).map((c) => c / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const k = 1 - max;
  return `rgb(${rgb(s).join(", ")})\nhsl(${Math.round(h * 60)}, ${Math.round(d ? d / (1 - Math.abs(2 * l - 1)) * 100 : 0)}%, ${Math.round(l * 100)}%)\nhsv(${Math.round(h * 60)}, ${Math.round(max ? d / max * 100 : 0)}%, ${Math.round(max * 100)}%)\ncmyk(${[r, g, b].map((c) => Math.round(k === 1 ? 0 : (1 - c - k) / (1 - k) * 100)).join(", ")}, ${Math.round(k * 100)})`;
}

const vision = {
  "protanopia (no red)": [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  "deuteranopia (no green)": [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  "tritanopia (no blue)": [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  "no colour": [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722],
};

function pictureTool(controls, draw, afterButtons) {
  return (root, ctx) => {
    const file = el("input", { type: "file", accept: "image/*" });
    const canvas = el("canvas");
    const fields = controls();
    let img = null;
    const redraw = () => {
      if (!img) return;
      ctx.fail("");
      try { draw(canvas, img, Object.fromEntries(fields.map(([id, , f]) => [id, f.value]))); } catch (e) { ctx.fail(e); }
    };
    file.onchange = async () => {
      try {
        const next = new Image();
        next.src = await readFile(file.files[0]);
        await next.decode();
        if (next.width * next.height > 40e6) throw new Error("too large");
        img = next;
        redraw();
      } catch { ctx.fail("That picture cannot be shown (up to 40 megapixels)"); }
    };
    root.append(...labelled("Picture (stays in this browser)", file));
    for (const [, label, f] of fields) { f.oninput = redraw; root.append(...labelled(label, f)); }
    root.append(el("div", { className: "row" }, ...(afterButtons?.(canvas, () => img, () => Object.fromEntries(fields.map(([id, , f]) => [id, f.value]))) || [])), canvas);
  };
}

const select = (options) => el("select", {}, ...options.map((o) => el("option", { textContent: o })));
const box = (value = "") => el("input", { value, inputMode: "numeric" });
const savePicture = (canvas, name, type) => {
  const a = el("a", { download: name + "." + type.split("/")[1], href: canvas.toDataURL(type, 0.9) });
  a.click();
};

const imageConvert = pictureTool(
  () => [["width", "Width in pixels (blank keeps)", box()], ["crop", "Crop: left, top, width, height (blank keeps all)", box()], ["format", "Format", select(["image/png", "image/jpeg", "image/webp"])]],
  (canvas, img, v) => {
    const crop = v.crop.trim() ? v.crop.split(/[ ,]+/).map(Number) : [0, 0, img.width, img.height];
    if (crop.length !== 4 || crop.some((n) => !(n >= 0)) || !crop[2] || !crop[3]) throw new Error("Crop is four numbers");
    const width = v.width.trim() ? Number(v.width) : crop[2];
    if (!(width >= 1 && width <= 10000)) throw new Error("Width: 1 to 10000");
    canvas.width = width;
    canvas.height = Math.max(1, Math.round((width * crop[3]) / crop[2]));
    const c = canvas.getContext("2d");
    if (v.format === "image/jpeg") { c.fillStyle = "#fff"; c.fillRect(0, 0, canvas.width, canvas.height); }
    c.drawImage(img, ...crop, 0, 0, canvas.width, canvas.height);
  },
  (canvas, img, values) => [button("Download (re-encoding drops metadata)", () => img() && savePicture(canvas, "picture", values().format), "")],
);

const visionSim = pictureTool(
  () => [["kind", "Simulate", select(Object.keys(vision))]],
  (canvas, img, v) => {
    const scale = Math.min(1, 1200 / img.width);
    canvas.width = img.width * scale;
    canvas.height = img.height * scale;
    const c = canvas.getContext("2d");
    c.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = c.getImageData(0, 0, canvas.width, canvas.height), p = data.data, m = vision[v.kind];
    for (let i = 0; i < p.length; i += 4) {
      const [r, g, b] = [p[i], p[i + 1], p[i + 2]];
      p[i] = m[0] * r + m[1] * g + m[2] * b;
      p[i + 1] = m[3] * r + m[4] * g + m[5] * b;
      p[i + 2] = m[6] * r + m[7] * g + m[8] * b;
    }
    c.putImageData(data, 0, 0);
  },
);

const favicons = pictureTool(
  () => [["size", "Preview size", select(["180", "512", "192", "48", "32", "16"])]],
  (canvas, img, v) => {
    canvas.width = canvas.height = Number(v.size);
    const side = Math.min(img.width, img.height);
    canvas.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  },
  (canvas, img, values) => [button("Download this size", () => img() && savePicture(canvas, "icon-" + values().size, "image/png"), ""),
    button("Show as data URI", () => { if (!img()) return; const area = el("textarea", { readOnly: true, className: "mono", value: canvas.toDataURL("image/png") }); canvas.parentNode.append(area); area.select(); })],
);

export function minifySVG(s) {
  if (!/<svg[\s>]/i.test(s)) throw new Error("Not an SVG");
  return s.replace(/<\?xml[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->|<metadata[\s\S]*?<\/metadata>|<(title|desc)[\s\S]*?<\/\1>/gi, "")
    .replace(/<script[\s\S]*?<\/script>|<script[^>]*\/>/gi, "").replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\s+(sodipodi|inkscape):[\w-]+\s*=\s*"[^"]*"/g, "").replace(/>\s+</g, "><").replace(/(\d+\.\d{3})\d+/g, "$1").trim();
}

const ascii = Array.from({ length: 128 }, (_, i) => {
  const names = "NUL SOH STX ETX EOT ENQ ACK BEL BS TAB LF VT FF CR SO SI DLE DC1 DC2 DC3 DC4 NAK SYN ETB CAN EM SUB ESC FS GS RS US".split(" ");
  return `${String(i).padStart(3)}  0x${i.toString(16).padStart(2, "0")}  ${i < 32 ? names[i] : i === 32 ? "space" : i === 127 ? "DEL" : String.fromCharCode(i)}`;
}).join("\n");

const masks = Array.from({ length: 33 }, (_, bits) => {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const dotted = [24, 16, 8, 0].map((s) => (mask >>> s) & 255).join(".");
  return `/${String(bits).padEnd(3)} ${dotted.padEnd(16)} ${2 ** (32 - bits)} addresses`;
}).join("\n");

const search = (table) => (v) => lines(table).filter((l) => l.toLowerCase().includes((v.q || "").trim().toLowerCase())).join("\n") || "Not in this short list";
const reference = (id, name, table, keywords) => tool("Reference and builders", id, name, search(table), [line("q", "Search")], { auto: true, keywords });

const regexSyntax = `. any character
\\d digit   \\D not a digit
\\w word character   \\W not
\\s white space   \\S not
[abc] one of   [^abc] none of   [a-z] range
^ start   $ end   \\b word boundary
* zero or more   + one or more   ? optional
{3} exactly 3   {2,5} between   {2,} at least 2
*? +? ?? lazy (as few as possible)
(...) capture group   (?:...) group only   (?P<name>...) named (RE2, Go, Python)
a|b either
(?=...) followed by (not in RE2)   (?<=...) preceded by (not in RE2)
\\1 backreference (not in RE2)
(?i) ignore case   (?m) ^ and $ per line   (?s) dot matches newline`;

const cheats = `git status — what changed
git log --oneline --graph --all — history as a graph
git switch -c NAME — new branch
git restore --staged FILE — unstage
git reset --soft HEAD~1 — undo last commit, keep changes
git stash push -u / git stash pop — set work aside
git reflog — find lost commits
git bisect start BAD GOOD — find the breaking commit
git commit --amend — change the last commit
shell: find . -name '*.log' -mtime +7 — old log files
shell: grep -rn PATTERN . — search files
shell: du -sh * | sort -h — what uses space
shell: df -h — free space
shell: ss -tlnp — listening ports
shell: ps aux --sort=-%mem | head — memory users
shell: tail -F file — follow a log
shell: tar -czf out.tgz dir / tar -xzf out.tgz — pack and unpack
shell: chmod 600 file / chown user:group file — permissions
shell: journalctl -u NAME -f — follow a service log
vim: i insert, Esc normal, :w save, :q quit, :q! discard
vim: dd cut line, yy copy line, p paste, u undo, Ctrl+R redo
vim: /text search, n next, :%s/a/b/g replace all
vim: gg top, G bottom, :42 go to line`;

const signals = `signal 1 SIGHUP hang up / reload
signal 2 SIGINT interrupt (Ctrl+C)
signal 3 SIGQUIT quit with core
signal 6 SIGABRT abort
signal 9 SIGKILL kill, cannot be caught
signal 11 SIGSEGV bad memory access
signal 13 SIGPIPE write to closed pipe
signal 15 SIGTERM polite stop
signal 17 SIGCHLD child changed
signal 19 SIGSTOP stop, cannot be caught
errno 1 EPERM operation not permitted
errno 2 ENOENT no such file or directory
errno 5 EIO input/output error
errno 12 ENOMEM out of memory
errno 13 EACCES permission denied
errno 17 EEXIST file exists
errno 24 EMFILE too many open files
errno 28 ENOSPC no space left on device
errno 98 EADDRINUSE address in use
errno 110 ETIMEDOUT timed out
errno 111 ECONNREFUSED connection refused
exit 0 success
exit 1 general error
exit 2 wrong usage
exit 126 found but not executable
exit 127 command not found
exit 128+N killed by signal N
exit 130 stopped with Ctrl+C
exit 137 killed (often out of memory)
exit 139 segmentation fault
exit 143 terminated`;

const tls = `Table as of December 2026
TLS 1.3 — current; use it
TLS 1.2 — acceptable with AEAD suites
TLS 1.1, TLS 1.0, SSL 3, SSL 2 — deprecated; disable
0x1301 TLS_AES_128_GCM_SHA256 (1.3)
0x1302 TLS_AES_256_GCM_SHA384 (1.3)
0x1303 TLS_CHACHA20_POLY1305_SHA256 (1.3)
0xC02B ECDHE-ECDSA-AES128-GCM-SHA256 (1.2, good)
0xC02F ECDHE-RSA-AES128-GCM-SHA256 (1.2, good)
0xC02C ECDHE-ECDSA-AES256-GCM-SHA384 (1.2, good)
0xC030 ECDHE-RSA-AES256-GCM-SHA384 (1.2, good)
0xCCA8 ECDHE-RSA-CHACHA20-POLY1305 (1.2, good)
0xCCA9 ECDHE-ECDSA-CHACHA20-POLY1305 (1.2, good)
0x009C RSA-AES128-GCM-SHA256 (no forward secrecy)
0x002F RSA-AES128-SHA (CBC, weak)
0x000A RSA-3DES-EDE-CBC-SHA (weak)
0x0005 RSA-RC4-SHA (broken)`;

const countries = `AR Argentina ARS Spanish +54
AT Austria EUR German +43
AU Australia AUD English +61
BE Belgium EUR Dutch, French, German +32
BR Brazil BRL Portuguese +55
CA Canada CAD English, French +1
CH Switzerland CHF German, French, Italian +41
CL Chile CLP Spanish +56
CN China CNY Chinese +86
CO Colombia COP Spanish +57
CZ Czechia CZK Czech +420
DE Germany EUR German +49
DK Denmark DKK Danish +45
EG Egypt EGP Arabic +20
ES Spain EUR Spanish +34
FI Finland EUR Finnish, Swedish +358
FR France EUR French +33
GB United Kingdom GBP English +44
GR Greece EUR Greek +30
HK Hong Kong HKD Chinese, English +852
HU Hungary HUF Hungarian +36
ID Indonesia IDR Indonesian +62
IE Ireland EUR English, Irish +353
IL Israel ILS Hebrew, Arabic +972
IN India INR Hindi, English +91
IT Italy EUR Italian +39
JP Japan JPY Japanese +81
KE Kenya KES Swahili, English +254
KR South Korea KRW Korean +82
MA Morocco MAD Arabic +212
MX Mexico MXN Spanish +52
NG Nigeria NGN English +234
NL Netherlands EUR Dutch +31
NO Norway NOK Norwegian +47
NZ New Zealand NZD English, Maori +64
PH Philippines PHP Filipino, English +63
PK Pakistan PKR Urdu, English +92
PL Poland PLN Polish +48
PT Portugal EUR Portuguese +351
RO Romania RON Romanian +40
RU Russia RUB Russian +7
SA Saudi Arabia SAR Arabic +966
SE Sweden SEK Swedish +46
SG Singapore SGD English, Malay, Chinese, Tamil +65
TH Thailand THB Thai +66
TR Turkey TRY Turkish +90
TW Taiwan TWD Chinese +886
UA Ukraine UAH Ukrainian +380
AE United Arab Emirates AED Arabic +971
US United States USD English +1
VN Vietnam VND Vietnamese +84
ZA South Africa ZAR several, incl. English +27`;

const openssl = {
  req: "create or read certificate requests", x509: "read, convert or sign certificates", genpkey: "make a private key", pkey: "read or convert keys", s_client: "connect to a TLS server (uses the network)",
  verify: "check a chain", pkcs12: "make or open .p12/.pfx bundles", enc: "symmetric encryption (avoid for files you care about)", dgst: "hash or sign", rand: "random bytes",
  "-new": "make a new request", "-newkey": "make a new key of this type", "-x509": "output a self-signed certificate instead of a request", "-days": "validity in days", "-nodes": "do NOT encrypt the private key",
  "-noenc": "do NOT encrypt the private key", "-keyout": "where to write the key", "-out": "output file", "-in": "input file", "-text": "print the contents readably", "-noout": "do not print the encoded form",
  "-subj": "subject name without prompting", "-addext": "add an extension such as subjectAltName", "-key": "private key to use", "-CAfile": "trusted roots file", "-untrusted": "intermediate certificates",
  "-connect": "host:port to connect to", "-servername": "SNI name to send", "-showcerts": "print the whole chain sent", "-inform": "input format (PEM or DER)", "-outform": "output format",
  "-export": "make a .p12", "-fingerprint": "print the fingerprint", "-sha256": "use SHA-256", "-dates": "print validity dates", "-subject": "print the subject", "-issuer": "print the issuer", "-pubkey": "print the public key", "-algorithm": "key algorithm", "-pkeyopt": "key option such as size or curve",
};

export const explainOpenssl = (command) => {
  const words = command.trim().split(/\s+/);
  if (words[0] !== "openssl") throw new Error("Start with openssl");
  return words.slice(1).filter((w) => w.startsWith("-") || openssl[w]).map((w) => `${w.padEnd(14)} ${openssl[w] || "not in this reference"}`).join("\n") || "Nothing recognised";
};

const enc = encodeURIComponent;

export function connection(v) {
  if (v.in.trim()) {
    let u;
    try { u = new URL(v.in.trim().replace(/^jdbc:/, "")); } catch { throw new Error("Not a connection URL"); }
    return [`Scheme: ${u.protocol.slice(0, -1)}`, `Host: ${u.hostname}`, `Port: ${u.port || "default"}`, `User: ${decodeURIComponent(u.username)}`, `Password: ${u.password ? "(present, hidden)" : "none"}`, `Database: ${u.pathname.slice(1)}`, ...[...u.searchParams].map(([k, x]) => `${k}: ${x}`)].join("\n");
  }
  if (!v.host) throw new Error("Paste a URL to read, or give at least a host");
  const scheme = { PostgreSQL: "postgresql", MySQL: "mysql", MongoDB: "mongodb", Redis: "redis", AMQP: "amqp" }[v.kind];
  return `${scheme}://${v.user ? enc(v.user) + ":PASSWORD@" : ""}${v.host}${v.port ? ":" + v.port : ""}/${enc(v.db)}${v.kind === "PostgreSQL" ? "?sslmode=verify-full" : ""}`;
}

export function snippet(v) {
  const name = v.name.trim() || "app", host = v.host.trim() || "example.com", port = v.port.trim() || "8080";
  if (/[\n{};]/.test(name + host + port)) throw new Error("Names may not contain braces, semicolons or new lines");
  if (v.kind === "nginx reverse proxy") return `server {\n    listen 443 ssl;\n    server_name ${host};\n    ssl_certificate     /etc/ssl/${name}.pem;\n    ssl_certificate_key /etc/ssl/private/${name}.key;\n\n    location / {\n        proxy_pass http://127.0.0.1:${port};\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto $scheme;\n    }\n}`;
  if (v.kind === "SSH client config") return `Host ${name}\n    HostName ${host}\n    User ${v.user.trim() || "admin"}\n    Port ${v.port.trim() || "22"}\n    IdentityFile ~/.ssh/id_ed25519\n    IdentitiesOnly yes\n    ServerAliveInterval 60`;
  return `[Unit]\nDescription=${name}\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nExecStart=/usr/local/bin/${name}\nUser=${v.user.trim() || name}\nRestart=on-failure\nNoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=yes\nPrivateTmp=yes\n\n[Install]\nWantedBy=multi-user.target`;
}

export function checkRobots(s, kind) {
  if (kind === "security.txt") {
    const fields = lines(s).filter((l) => l && !l.startsWith("#")).map((l) => l.split(":")[0].toLowerCase());
    const problems = [];
    if (!fields.includes("contact")) problems.push("Contact is required");
    if (fields.filter((f) => f === "expires").length !== 1) problems.push("exactly one Expires is required");
    else if (Date.parse(/^expires:\s*(.*)$/im.exec(s)[1]) < Date.now()) problems.push("it has EXPIRED");
    return problems.join("\n") || "Required fields are present. Publish it at /.well-known/security.txt";
  }
  const problems = [];
  let agent = false;
  lines(s).forEach((l, i) => {
    const t = l.replace(/#.*/, "").trim();
    if (!t) return;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(t);
    if (!m) return problems.push(`line ${i + 1}: not a "Field: value" line`);
    const f = m[1].toLowerCase();
    if (f === "user-agent") agent = true;
    else if ((f === "allow" || f === "disallow") && !agent) problems.push(`line ${i + 1}: rule before any User-agent`);
    else if (!["allow", "disallow", "sitemap", "crawl-delay"].includes(f)) problems.push(`line ${i + 1}: unknown field ${m[1]}`);
    if (f === "disallow" && m[2] === "/") problems.push(`line ${i + 1}: blocks the whole site`);
  });
  return problems.join("\n") || "No problem found. robots.txt asks; it does not protect anything.";
}

const N = "Numbers and images", R = "Reference and builders";
export default [
  tool(N, "bits", "Bit view and two's complement", (v) => {
    const width = Number(v.width);
    let n;
    try { n = BigInt(v.in.trim()); } catch { throw new Error("A whole number, such as -5 or 0xff"); }
    const unsigned = BigInt.asUintN(width, n);
    return `Bits: ${unsigned.toString(2).padStart(width, "0").match(/.{1,8}/g).join(" ")}\nUnsigned: ${unsigned}\nSigned (two's complement): ${BigInt.asIntN(width, n)}\nHex: 0x${unsigned.toString(16).padStart(width / 4, "0")}${BigInt.asIntN(width, n) !== n && unsigned !== n ? "\nWARNING: the value does not fit; high bits were dropped" : ""}`;
  }, [line("in", "Number"), choice("width", "Width", ["8", "16", "32", "64"])]),
  tool(N, "float", "IEEE 754 float inspector", (v) => float(v.in, v.size), [line("in", "Number, or raw bits as 0x…"), choice("size", "Size", ["64-bit", "32-bit"])]),
  tool(N, "units", "Unit converter", (v) => convertUnit(v.in, v.kind), [line("in", "Value and unit, such as 12 mile"), choice("kind", "Quantity", ["length", "mass", "temperature", "area", "volume", "speed", "pressure", "energy"])]),
  tool(N, "ratio", "Percentages and ratios", (v) => {
    const a = num(v.a), b = num(v.b);
    if (v.kind === "A% of B") return String(clean(a / 100 * b));
    if (v.kind === "A is what % of B") { if (!b) throw new Error("B cannot be zero"); return clean(a / b * 100) + "%"; }
    const gcd = (x, y) => (y ? gcd(y, x % y) : x);
    if (!Number.isInteger(a) || !Number.isInteger(b) || !a || !b) throw new Error("A ratio needs two whole numbers");
    const d = Math.abs(gcd(a, b));
    return `${a / d}:${b / d}`;
  }, [choice("kind", "Work out", ["A% of B", "A is what % of B", "simplify A:B"]), line("a", "A"), line("b", "B")]),
  tool(N, "calc", "Calculator with hex and bit operations", (v) => calculate(v.in), [line("in", "Expression, such as (0xff & 0x0f) << 2")]),
  tool(N, "colour-formats", "Colour converter", (v) => colourFormats(v.in), [line("in", "Hex colour", "#2f6f6a")]),
  tool(N, "contrast", "Contrast checker (WCAG)", (v) => contrast(v.a, v.b), [line("a", "Text colour", "#1d1d1f"), line("b", "Background", "#ffffff")]),
  { group: N, id: "vision", name: "Colour vision simulator", keywords: "accessibility colour blind", render: visionSim },
  { group: N, id: "image-convert", name: "Resize, crop and convert pictures", keywords: "png jpeg webp metadata", render: imageConvert },
  { group: N, id: "favicons", name: "Favicon and data URI", keywords: "icon", render: favicons },
  tool(N, "svg", "SVG viewer and cleaner", (v) => {
    const out = minifySVG(v.in);
    // Shown through <img>, where scripts never run.
    return v.mode === "view" ? "data:image/svg+xml;base64," + b64encode(out) : out;
  }, [text("SVG source"), choice("mode", "Do", ["clean and minify", "view"])]),
  reference("ascii", "ASCII table", ascii),
  reference("mask-table", "Subnet mask table", masks, "cidr netmask"),
  reference("regex-syntax", "Regular expression syntax", regexSyntax),
  reference("cheats", "Git, shell and vim notes", cheats),
  reference("signals", "Signals, errno and exit codes", signals),
  reference("tls", "TLS versions and cipher suites", tls),
  reference("countries", "Country, currency, language and dialling codes", countries, "iso"),
  tool(R, "connection", "Connection string builder and reader", connection, [line("in", "URL to read (or leave blank and build)"), choice("kind", "Kind", ["PostgreSQL", "MySQL", "MongoDB", "Redis", "AMQP"]), line("host", "Host"), line("port", "Port"), line("user", "User"), line("db", "Database")], { secret: true }),
  tool(R, "auth-header", "Basic and Bearer headers", (v) => {
    const s = v.in.trim().replace(/^authorization:\s*/i, "");
    if (/^basic /i.test(s)) return b64decode(s.slice(6));
    if (/^bearer /i.test(s)) return "Bearer token:\n" + s.slice(7);
    if (v.user) return "Authorization: Basic " + b64encode(`${v.user}:${v.password}`);
    if (s) return "Authorization: Bearer " + s;
    return "";
  }, [line("in", "Header to decode, or a token to wrap"), line("user", "User (for Basic)"), line("password", "Password")], { secret: true }),
  tool(R, "mailto", "Email link and signature builder", (v) => {
    const link = `mailto:${v.to.trim()}?subject=${enc(v.subject)}&body=${enc(v.in)}`;
    return `${link}\n\n-- \n${[v.name, v.title, v.to].filter(Boolean).join("\n")}`;
  }, [line("name", "Your name"), line("title", "Title"), line("to", "Email address"), line("subject", "Subject"), text("Message")]),
  tool(R, "snippets", "nginx, SSH and systemd snippets", snippet, [choice("kind", "Snippet", ["nginx reverse proxy", "SSH client config", "systemd service"]), line("name", "Name", "app"), line("host", "Host name"), line("port", "Port"), line("user", "User")], { note: "Review before using" }),
  tool(R, "robots", "robots.txt and security.txt", (v) => {
    if (v.in.trim()) return checkRobots(v.in, v.kind);
    return v.kind === "security.txt" ? `Contact: mailto:security@example.com\nExpires: ${new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)}T00:00:00Z\nPreferred-Languages: en, fr` : "User-agent: *\nDisallow: /private/\nSitemap: https://example.com/sitemap.xml";
  }, [choice("kind", "File", ["robots.txt", "security.txt"]), text("Paste to check, or leave blank for a starter")], { auto: true }),
  tool(R, "openssl-explain", "OpenSSL command explainer", (v) => explainOpenssl(v.in), [line("in", "openssl command")], { note: "Reference only; nothing is run" }),
];
