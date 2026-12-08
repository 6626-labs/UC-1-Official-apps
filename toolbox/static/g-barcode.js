import { tool, text, choice, lines, onDevice } from "./util.js";
import { el, area, button, labelled, download, readFile, api } from "./ui.js";
import { unwrapLink } from "./g-encode.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const make = (value, format, output = "PNG") => onDevice("barcode")({ in: value, format, output });

const esc = (s) => s.replace(/([\;,:"])/g, "\\$1");
const vesc = (s) => s.replace(/([\;,])/g, "\\$1").replace(/\n/g, "\\n");

export const wifiPayload = (ssid, password, security) => {
  if (!ssid) throw new Error("Enter the network name");
  return `WIFI:T:${security === "none" ? "nopass" : "WPA"};S:${esc(ssid)};${security === "none" ? "" : "P:" + esc(password) + ";"};`;
};

export function checkDigit(body) {
  const sum = [...body].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

export function validate(raw) {
  const s = raw.replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(s)) {
    const ok = [...s].reduce((t, c, i) => t + (c === "X" ? 10 : +c) * (10 - i), 0) % 11 === 0;
    return `ISBN-10: ${ok ? "correct" : "WRONG check digit"}`;
  }
  if (/^\d{7}[\dX]$/.test(s) && raw.includes("-")) {
    const ok = [...s].reduce((t, c, i) => t + (c === "X" ? 10 : +c) * (8 - i), 0) % 11 === 0;
    return `ISSN: ${ok ? "correct" : "WRONG check digit"}`;
  }
  const names = { 8: "EAN-8 / GTIN-8", 12: "UPC-A / GTIN-12", 13: "EAN-13 / GTIN-13 / ISBN-13", 14: "GTIN-14 / ITF-14", 18: "SSCC" };
  if (/^\d+$/.test(s) && names[s.length]) {
    const want = checkDigit(s.slice(0, -1));
    return `${names[s.length]}: ${want === +s.at(-1) ? "correct" : `WRONG check digit (should be ${want})`}`;
  }
  if (/^\d+$/.test(s) && names[s.length + 1]) return `Add check digit ${checkDigit(s)}: ${s}${checkDigit(s)} (${names[s.length + 1]})`;
  throw new Error("Enter a GTIN, EAN, UPC, SSCC, ISBN or ISSN (write ISSN with its hyphen)");
}

// Application identifiers: [length or max length, fixed?, name]
const AI = {
  "00": [18, true, "SSCC"], "01": [14, true, "GTIN"], "02": [14, true, "Contained GTIN"], "10": [20, false, "Batch or lot"], "11": [6, true, "Production date"],
  "13": [6, true, "Packaging date"], "15": [6, true, "Best before"], "17": [6, true, "Expiry"], "20": [2, true, "Variant"], "21": [20, false, "Serial number"],
  "30": [8, false, "Count"], "37": [8, false, "Count of trade items"], "240": [30, false, "Additional item ID"], "400": [30, false, "Purchase order"],
  "410": [13, true, "Ship to GLN"], "414": [13, true, "Location GLN"], "420": [20, false, "Postal code"], "422": [3, true, "Country of origin"],
  "3100": [6, true, "Net weight kg, 0 decimals"], "3101": [6, true, "Net weight kg, 1 decimal"], "3102": [6, true, "Net weight kg, 2 decimals"], "3103": [6, true, "Net weight kg, 3 decimals"],
  "8004": [30, false, "Individual asset ID"], "8200": [70, false, "Product URL"],
};

export function parseGS1(s) {
  const text = s.trim().replace(/^\]\w\d/, "").replace(/<GS>|\{GS\}/gi, "\x1d");
  const out = [];
  if (text.startsWith("(")) {
    for (const m of text.matchAll(/\((\d{2,4})\)([^(]*)/g)) out.push([m[1], m[2]]);
    if (!out.length) throw new Error("Not a GS1 element string");
  } else {
    for (let i = 0; i < text.length; ) {
      if (text[i] === "\x1d") { i++; continue; }
      const id = [2, 3, 4].map((n) => text.slice(i, i + n)).find((k) => AI[k]);
      if (!id) throw new Error(`Unknown application identifier at position ${i + 1}`);
      i += id.length;
      const [len, fixed] = AI[id];
      const end = fixed ? i + len : (text.indexOf("\x1d", i) + 1 || text.length + 1) - 1;
      out.push([id, text.slice(i, end)]);
      i = end;
    }
  }
  return out.map(([id, value]) => {
    const [len, fixed, name] = AI[id] || [90, false, "Not in this short table"];
    let note = "";
    if (AI[id] && (fixed ? value.length !== len : value.length > len || !value)) note = "   WRONG LENGTH";
    if ((id === "01" || id === "00") && /^\d+$/.test(value) && checkDigit(value.slice(0, -1)) !== +value.at(-1)) note += "   BAD CHECK DIGIT";
    if (/^1[1357]$/.test(id) && /^\d{6}$/.test(value)) note += `   (20${value.slice(0, 2)}-${value.slice(2, 4)}-${value.slice(4) === "00" ? "end of month" : value.slice(4)})`;
    return { id, value, name, note };
  });
}

export function digitalLink(s, domain) {
  if (/^https?:\/\//i.test(s.trim())) {
    const u = new URL(s.trim());
    const parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const at = parts.findIndex((p) => p === "01" || p === "00" || p === "414");
    if (at < 0) throw new Error("No GS1 key found in the path");
    const pairs = [];
    for (let i = at; i + 1 < parts.length; i += 2) pairs.push([parts[i], parts[i + 1]]);
    for (const [k, v] of u.searchParams) if (/^\d{2,4}$/.test(k)) pairs.push([k, v]);
    return pairs.map(([k, v]) => `(${k})${v}`).join("");
  }
  const items = parseGS1(s);
  const get = (id) => items.find((i) => i.id === id);
  const key = get("01") || get("00") || get("414");
  if (!key) throw new Error("A digital link needs (01), (00) or (414)");
  const path = [key, ...["22", "10", "21"].map(get).filter(Boolean)];
  const rest = items.filter((i) => !path.includes(i));
  const query = rest.map((i) => `${i.id}=${encodeURIComponent(i.value)}`).join("&");
  return `https://${domain.replace(/^https?:\/\/|\/+$/g, "")}/${path.map((i) => `${i.id}/${encodeURIComponent(i.value)}`).join("/")}${query ? "?" + query : ""}`;
}

export function boardingPass(s) {
  if (!/^M[1-9]/.test(s) || s.length < 60) throw new Error("Not a boarding pass barcode (IATA BCBP starts with M1)");
  const f = (a, n) => s.slice(a, a + n).trim();
  const day = Number(f(44, 3));
  return [`Passenger: ${f(2, 20)}`, `Booking reference: ${f(23, 7)}`, `From: ${f(30, 3)}  To: ${f(33, 3)}`, `Flight: ${f(36, 3)} ${f(39, 5)}`,
    `Day of year: ${day || "?"}`, `Cabin: ${f(47, 1)}  Seat: ${f(48, 4).replace(/^0+/, "")}`, `Sequence: ${f(52, 5)}`, "",
    "PRIVACY: a booking reference and name can give access to the booking. Do not share photos of passes."].join("\n");
}

const licenceFields = { DCS: "Family name", DAC: "First name", DAD: "Middle name", DBB: "Date of birth", DBA: "Expiry", DBD: "Issued", DBC: "Sex", DAG: "Street", DAI: "City", DAJ: "Province or state", DAK: "Postal code", DAQ: "Licence number", DCG: "Country", DCA: "Vehicle class" };

export function licence(s) {
  if (!/ANSI |AAMVA/.test(s)) throw new Error("Not an AAMVA driving licence barcode");
  const out = [];
  for (const l of lines(s.replace(/\x1d|\x1e/g, "\n"))) {
    const m = /(D[A-Z]{2})(.*)$/.exec(l.replace(/^.*DL(?=D[A-Z]{2})/, ""));
    if (m && licenceFields[m[1]]) out.push(`${licenceFields[m[1]]}: ${m[2].trim()}`);
  }
  return (out.join("\n") || "No known fields") + "\n\nPERSONAL DATA: do not keep or copy this without a lawful reason.";
}

export function epcPayload(name, iban, amount, reference) {
  const account = iban.replace(/\s/g, "").toUpperCase();
  if (!name || name.length > 70 || !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(account)) throw new Error("Enter a payee name (up to 70) and an IBAN");
  if (amount && !/^\d{1,9}(\.\d{1,2})?$/.test(amount)) throw new Error("Amount in euros, for example 12.50");
  return ["BCD", "002", "1", "SCT", "", name, account, amount ? "EUR" + amount : "", "", "", reference.slice(0, 140)].join("\n");
}

export function decodePayment(s) {
  const l = s.split(/\r?\n/);
  if (l[0] === "BCD") return `SEPA transfer (EPC QR)\nPayee: ${l[5]}\nIBAN: ${l[6]}\nAmount: ${l[7] || "not set"}\nReference: ${l[9] || l[10] || ""}`;
  if (l[0] === "SPC") return `Swiss QR-bill\nIBAN: ${l[3]}\nPayee: ${l[5]}\nAmount: ${l[18] || "not set"} ${l[19] || ""}\nReference: ${l[28] || ""}`;
  throw new Error("Not an EPC or Swiss payment code");
}

export const assetTags = (prefix, start, count) => {
  const a = Number(start), n = Number(count);
  if (!Number.isInteger(a) || a < 0 || !Number.isInteger(n) || n < 1 || n > 500) throw new Error("A starting number and 1 to 500 tags");
  return Array.from({ length: n }, (_, i) => {
    const body = String(a + i).padStart(6, "0");
    return `${prefix}${body}${checkDigit(body)}`;
  });
};

// A sheet of labels, printed by the browser.
function labelSheet(initial, defaults = {}) {
  return (root, ctx) => {
    const input = area({ value: ctx.values.in ?? initial });
    const format = el("select", {}, ...["Code 128", "QR code", "Data Matrix", "EAN-13", "Code 39"].map((o) => el("option", { textContent: o })));
    format.value = defaults.format || "Code 128";
    const columns = el("input", { type: "number", min: 1, max: 8, value: 3 });
    const sheet = el("div", { className: "sheet" });
    const draw = button("Make labels", async () => {
      ctx.fail("");
      sheet.textContent = "";
      let rows;
      try {
        rows = defaults.rows ? defaults.rows(input.value) : lines(input.value).filter((l) => l.trim()).map((l) => {
          const [value, ...caption] = l.split(",");
          return { value: value.trim(), caption: caption.join(",").trim() || value.trim() };
        });
        if (rows.length > 120) throw new Error("Up to 120 labels at a time");
      } catch (e) { return ctx.fail(e); }
      sheet.style.gridTemplateColumns = `repeat(${Math.min(8, Math.max(1, +columns.value || 3))}, 1fr)`;
      draw.disabled = true;
      try {
        for (const r of rows) sheet.append(el("figure", {}, el("img", { src: await make(r.value, format.value), alt: r.value }), el("figcaption", { textContent: r.caption })));
      } catch (e) { ctx.fail(e); }
      draw.disabled = false;
    }, "");
    root.append(...labelled(defaults.label || "One label per line: value, caption", input), ...labelled("Barcode type", format), ...labelled("Columns", columns),
      el("div", { className: "row" }, draw, button("Print (sends to this computer's printer)", () => window.print()),
        button("Download values as CSV", () => download("labels.csv", [...sheet.querySelectorAll("figure")].map((f) => `${f.querySelector("img").alt},"${f.querySelector("figcaption").textContent.replaceAll('"', '""')}"`).join("\n"), "text/csv"))), sheet);
  };
}

function scannerStation(root, ctx) {
  const scan = el("input", { autocomplete: "off", spellcheck: false, className: "mono" });
  const expected = area({ value: ctx.values.expected || "" });
  const report = area({ readOnly: true, id: "out" });
  const status = el("p", { className: "note" });
  let tally = new Map(Object.entries(JSON.parse(ctx.values.tally || "{}")));
  const draw = () => {
    const want = new Set(lines(expected.value).map((l) => l.trim()).filter(Boolean));
    const rows = [...tally].map(([code, n]) => `${code},${n}${want.size && !want.has(code) ? ",NOT EXPECTED" : n > 1 ? ",duplicate" : ""}`);
    const missing = [...want].filter((c) => !tally.has(c));
    report.value = ["code,count,note", ...rows, ...missing.map((c) => `${c},0,MISSING`)].join("\n");
    status.textContent = `${tally.size} different codes, ${[...tally.values()].reduce((a, b) => a + b, 0)} scans${want.size ? `, ${missing.length} missing` : ""}`;
  };
  scan.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !scan.value.trim()) return;
    const code = scan.value.trim();
    tally.set(code, (tally.get(code) || 0) + 1);
    scan.value = "";
    draw();
  });
  expected.oninput = draw;
  root.append(...labelled("Scan here (a USB scanner types, then presses Enter)", scan), status, ...labelled("Expected codes (optional)", expected), ...labelled("Tally", report),
    el("div", { className: "row" }, button("Save on UC-1", async () => {
      try {
        await api("items", { method: "POST", body: JSON.stringify({ tool: "scanner", name: "Scan " + new Date().toISOString().slice(0, 16), data: { tally: JSON.stringify(Object.fromEntries(tally)), expected: expected.value } }) });
        status.textContent += " · saved";
      } catch (e) { ctx.fail(e); }
    }), button("Clear", () => { tally = new Map(); draw(); })));
  draw();
  scan.focus();
}

function safeQR(root, ctx) {
  const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif" });
  const out = area({ readOnly: true, id: "out" });
  file.oninput = async () => {
    ctx.fail("");
    out.value = "";
    if (!file.files[0]) return;
    try {
      const read = await onDevice("barcode-read")({ image: await readFile(file.files[0]) });
      const [, ...rest] = read.split("\n");
      const content = rest.join("\n");
      const warnings = [];
      let shown = content;
      if (/^https?:\/\//i.test(content)) {
        const u = new URL(content);
        shown = unwrapLink(content);
        if (u.protocol === "http:") warnings.push("not encrypted (http)");
        if (u.username) warnings.push("the address hides its real host behind a user name");
        if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) warnings.push("points at a bare IP address");
        if (u.hostname.includes("xn--")) warnings.push("internationalised name that may imitate another");
        if (/^(bit\.ly|t\.co|tinyurl\.com|goo\.gl|is\.gd|ow\.ly|qrco\.de)$/.test(u.hostname)) warnings.push("shortened link: the destination cannot be seen offline");
      }
      out.value = [warnings.length ? "WARNINGS:\n- " + warnings.join("\n- ") : "No warning signs found (that is not proof it is safe)", "", "Contents:", shown].join("\n");
    } catch (e) { ctx.fail(e); }
  };
  root.append(...labelled("Picture of a QR code: choose or paste", file), ...labelled("What it really contains (nothing is opened)", out));
}

const g = "Barcodes";
export default [
  tool(g, "qr-wifi", "Wi-Fi QR code", (v) => make(wifiPayload(v.ssid, v.password, v.security), "QR code"),
    [line("ssid", "Network name"), line("password", "Password"), choice("security", "Security", ["WPA", "none"])], { device: true, secret: true }),
  tool(g, "qr-contact", "Contact (vCard) QR code", (v) => {
    if (!v.name) throw new Error("Enter a name");
    return make(["BEGIN:VCARD", "VERSION:3.0", "FN:" + vesc(v.name), v.org && "ORG:" + vesc(v.org), v.phone && "TEL:" + vesc(v.phone), v.email && "EMAIL:" + vesc(v.email), "END:VCARD"].filter(Boolean).join("\n"), "QR code");
  }, [line("name", "Name"), line("org", "Organisation"), line("phone", "Phone"), line("email", "Email")], { device: true }),
  { group: g, id: "safe-qr", name: "Safe QR reader", keywords: "phishing quishing link", device: true, render: safeQR },
  { group: g, id: "scanner", name: "Scanner station (stock count)", keywords: "inventory usb tally", render: scannerStation },
  { group: g, id: "labels", name: "Batch labels from a list", keywords: "print sheet csv", device: true, render: labelSheet("") },
  { group: g, id: "asset-tags", name: "Asset tag series", keywords: "inventory register", device: true,
    render: labelSheet("UC-, 1, 12", { label: "Prefix, first number, how many", rows: (s) => { const [p, a, n] = s.split(",").map((x) => x.trim()); return assetTags(p, a, n).map((value) => ({ value, caption: value })); } }) },
  { group: g, id: "exhibit-labels", name: "Bates and exhibit barcode sheet", keywords: "legal", device: true,
    render: labelSheet("EX-, 1, 12", { label: "Prefix, first number, how many", rows: (s) => { const [p, a, n] = s.split(",").map((x) => x.trim()); if (!(+n >= 1 && +n <= 120) || !Number.isInteger(+a)) throw new Error("Prefix, number, 1 to 120"); return Array.from({ length: +n }, (_, i) => { const value = p + String(+a + i).padStart(4, "0"); return { value, caption: value }; }); } }) },
  tool(g, "check-digit", "Check digits: EAN, UPC, GTIN, ISBN, SSCC", (v) => validate(v.in), [line("in", "Number")], { keywords: "issn validate" }),
  tool(g, "gs1", "GS1 element strings", (v) => parseGS1(v.in).map((i) => `(${i.id}) ${i.name}: ${i.value}${i.note}`).join("\n"), [text("(01)09506000134352(10)AB-123, or scanned data")], { keywords: "application identifier" }),
  tool(g, "gs1-link", "GS1 Digital Link", (v) => digitalLink(v.in, v.domain), [line("in", "Element string, or a digital link URL"), line("domain", "Your domain", "id.example.com")]),
  tool(g, "boarding-pass", "Boarding pass decoder", (v) => boardingPass(v.in), [line("in", "Scanned text")], { secret: true }),
  tool(g, "licence", "Driving licence barcode fields", (v) => licence(v.in), [text("Scanned text")], { secret: true }),
  tool(g, "payment-qr", "Payment QR (SEPA) builder", (v) => make(epcPayload(v.name, v.iban, v.amount, v.reference), "QR code"),
    [line("name", "Payee name"), line("iban", "IBAN"), line("amount", "Amount (EUR, optional)"), line("reference", "Message")], { device: true, note: "Check every field before anyone pays from it" }),
  tool(g, "payment-decode", "Payment QR decoder (SEPA, Swiss)", (v) => decodePayment(v.in), [text("Scanned text")]),
  tool(g, "label-size", "Label print size and quiet zone", (v) => {
    const modules = Number(v.modules), x = Number(v.x), dpi = Number(v.dpi);
    if (!(modules > 0 && x > 0 && dpi > 0)) throw new Error("Positive numbers");
    const quiet = v.kind === "2D (QR)" ? 4 : v.kind === "2D (Data Matrix)" ? 1 : 10;
    const dots = (x / 25.4) * dpi;
    const width = (modules + 2 * quiet) * x;
    return `Total width: ${width.toFixed(2)} mm (including ${quiet}X quiet zones)\nPrinter dots per module: ${dots.toFixed(2)}${Math.abs(dots - Math.round(dots)) > 0.1 ? "  WARNING: not a whole number, bars will be uneven" : ""}${dots < 2 ? "  WARNING: too fine for this printer" : ""}`;
  }, [choice("kind", "Symbol", ["1D", "2D (QR)", "2D (Data Matrix)"]), line("modules", "Width in modules", "95"), line("x", "Module size (mm)", "0.33"), line("dpi", "Printer dpi", "300")], { note: "Not a print-quality verifier" }),
];
