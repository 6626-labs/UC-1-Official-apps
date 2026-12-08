import { tool, text, choice, lines, onDevice } from "./util.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const list = (title, items) => `${title} (${items.length}):\n${items.join("\n")}`;

const hidden = {
  0x00ad: "soft hyphen", 0x00a0: "no-break space", 0x180e: "Mongolian vowel separator", 0x200b: "zero-width space", 0x200c: "zero-width non-joiner",
  0x200d: "zero-width joiner", 0x200e: "left-to-right mark", 0x200f: "right-to-left mark", 0x202a: "LTR embedding", 0x202b: "RTL embedding",
  0x202c: "pop directional formatting", 0x202d: "LTR override", 0x202e: "RTL override", 0x2060: "word joiner", 0x2066: "LTR isolate",
  0x2067: "RTL isolate", 0x2068: "first strong isolate", 0x2069: "pop isolate", 0xfeff: "byte-order mark",
};

export function suspicious(s) {
  const found = [];
  lines(s).forEach((l, n) => {
    [...l].forEach((c, col) => {
      const p = c.codePointAt(0);
      const name = hidden[p] || ((p < 32 && p !== 9) || (p >= 0x7f && p < 0xa0) ? "control character" : p >= 0xe0000 && p <= 0xe007f ? "invisible tag character" : "");
      if (name) found.push(`line ${n + 1}, column ${col + 1}: U+${p.toString(16).toUpperCase().padStart(4, "0")} ${name}`);
    });
    for (const [word] of l.matchAll(/[\p{L}\p{N}_]+/gu)) {
      const scripts = ["Latin", "Cyrillic", "Greek"].filter((sc) => new RegExp(`\\p{Script=${sc}}`, "u").test(word));
      if (scripts.length > 1) found.push(`line ${n + 1}: "${word}" mixes ${scripts.join(" and ")} letters`);
    }
  });
  return found.slice(0, 300).join("\n") || "Nothing suspicious found";
}

const ones = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = ",,twenty,thirty,forty,fifty,sixty,seventy,eighty,ninety".split(",");
const unes = "zéro un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize dix-sept dix-huit dix-neuf".split(" ");
const dizaines = ",,vingt,trente,quarante,cinquante,soixante".split(",");

const en = (n) => {
  if (n < 20) return ones[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? "-" + ones[n % 10] : "");
  if (n < 1000) return ones[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + en(n % 100) : "");
  for (const [size, word] of [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]])
    if (n >= size) return en(Math.floor(n / size)) + " " + word + (n % size ? " " + en(n % size) : "");
};

// Traditional French (France and Canada) spelling.
const fr = (n, final = true) => {
  if (n < 20) return unes[n];
  if (n < 70) {
    const u = n % 10;
    return dizaines[Math.floor(n / 10)] + (u === 1 ? " et un" : u ? "-" + unes[u] : "");
  }
  if (n < 80) return "soixante" + (n === 71 ? " et onze" : "-" + unes[n - 60]);
  if (n < 100) return n === 80 ? "quatre-vingt" + (final ? "s" : "") : "quatre-vingt-" + unes[n - 80];
  if (n < 1000) {
    const h = Math.floor(n / 100), r = n % 100;
    const head = h === 1 ? "cent" : unes[h] + " cent" + (!r && final ? "s" : "");
    return head + (r ? " " + fr(r, final) : "");
  }
  for (const [size, word] of [[1e12, "billion"], [1e9, "milliard"], [1e6, "million"]])
    if (n >= size) {
      const q = Math.floor(n / size);
      return fr(q) + " " + word + (q > 1 ? "s" : "") + (n % size ? " " + fr(n % size, final) : "");
    }
  const q = Math.floor(n / 1000), r = n % 1000;
  return (q === 1 ? "" : fr(q, false) + " ") + "mille" + (r ? " " + fr(r, final) : "");
};

export function inWords(raw, lang, style) {
  const m = /^(-?)(\d{1,15})(?:\.(\d{1,2}))?$/.exec(raw.trim().replace(/[ ,$]/g, ""));
  if (!m) throw new Error("A number with at most two decimals, below a quadrillion");
  const whole = Number(m[2]), cents = (m[3] || "").padEnd(2, "0");
  const say = lang === "French" ? fr : en;
  const sign = m[1] ? (lang === "French" ? "moins " : "minus ") : "";
  if (style === "cheque") {
    const unit = lang === "French" ? (whole > 1 ? "dollars" : "dollar") : whole === 1 ? "dollar" : "dollars";
    const text = sign + say(whole) + (lang === "French" ? ` ${unit} et ${cents}/100` : ` ${unit} and ${cents}/100`);
    return text[0].toUpperCase() + text.slice(1);
  }
  return sign + say(whole) + (m[3] ? (lang === "French" ? " virgule " : " point ") + [...m[3]].map((d) => say(Number(d))).join(" ") : "");
}

export function pseudonymise(s, extra) {
  const maps = new Map();
  const counts = {};
  const replace = (kind, value) => {
    if (!maps.has(value)) maps.set(value, `${kind}-${(counts[kind] = (counts[kind] || 0) + 1)}`);
    return maps.get(value);
  };
  let out = s;
  for (const term of lines(extra).map((t) => t.trim()).filter(Boolean).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    out = out.replace(re, () => replace("NAME", term));
  }
  out = out.replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g, (m) => replace("EMAIL", m));
  out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => replace("IP", m));
  out = out.replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, (m) => replace("MAC", m));
  out = out.replace(/(?<![\w.])\+?\d{0,2}[ .-]?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w.])/g, (m) => replace("PHONE", m));
  return { text: out, mapping: [...maps].map(([from, to]) => `${to} = ${from}`) };
}

const nato = "Alfa Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima Mike November Oscar Papa Quebec Romeo Sierra Tango Uniform Victor Whiskey Xray Yankee Zulu".split(" ");
const digits = "Zero One Two Three Four Five Six Seven Eight Nine".split(" ");

export const slug = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const g = "Text";
export default [
  tool(g, "line-tools", "Line tools", (v) => {
    const l = lines(v.in);
    if (v.op === "reverse") return l.reverse().join("\n");
    if (v.op === "shuffle") {
      for (let i = l.length - 1; i > 0; i--) { const r = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [l[i], l[r]] = [l[r], l[i]]; }
      return l.join("\n");
    }
    if (v.op === "number") return l.map((x, i) => `${i + 1}. ${x}`).join("\n");
    if (v.op === "add prefix") return l.map((x) => v.extra + x).join("\n");
    if (v.op === "add suffix") return l.map((x) => x + v.extra).join("\n");
    if (v.op === "join") return l.join(v.extra);
    return v.in.split(v.extra || ",").map((x) => x.trim()).join("\n");
  }, [text(), choice("op", "Do", ["reverse", "shuffle", "number", "add prefix", "add suffix", "join", "split"]), line("extra", "Prefix, suffix or separator")]),
  tool(g, "suspicious", "Find invisible and lookalike characters", (v) => suspicious(v.in), [text()], { keywords: "zero width bidi homoglyph trojan source" }),
  tool(g, "unicode", "Unicode inspector", onDevice("unicode"), [text()], { keywords: "code point name character" }),
  tool(g, "pdf-cleanup", "Clean text copied from a PDF", (v) =>
    v.in.replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"').replace(/ﬀ/g, "ff").replace(/ﬁ/g, "fi").replace(/ﬂ/g, "fl").replace(/ﬃ/g, "ffi").replace(/ﬄ/g, "ffl")
      .replace(/­/g, "").replace(/ /g, " ").replace(/(\p{L})-\r?\n(\p{Ll})/gu, "$1$2").split(/\r?\n\s*\r?\n/).map((p) => p.replace(/\s*\r?\n\s*/g, " ").trim()).filter(Boolean).join("\n\n"),
    [text()], { keywords: "smart quotes ligatures hyphenation" }),
  tool(g, "pseudonymise", "Pseudonymise text and logs", (v) => {
    const r = pseudonymise(v.in, v.names);
    return v.map === "include mapping" ? r.text + "\n\n--- mapping (sensitive) ---\n" + r.mapping.join("\n") : r.text;
  }, [text(), { id: "names", label: "Names or words to replace, one per line" }, choice("map", "Mapping", ["leave out", "include mapping"])], { note: "Check the result: not every identifier is recognised", keywords: "anonymise redact" }),
  tool(g, "slug", "Slugs and safe file names", (v) => {
    const seen = new Map();
    return lines(v.in).map((l) => {
      const dot = v.kind === "file name" ? l.lastIndexOf(".") : -1;
      let stem = slug(dot > 0 ? l.slice(0, dot) : l).slice(0, 100) || "untitled";
      const ext = dot > 0 ? "." + slug(l.slice(dot + 1)) : "";
      const n = (seen.get(stem + ext) || 0) + 1;
      seen.set(stem + ext, n);
      return (n > 1 ? `${stem}-${n}` : stem) + ext;
    }).join("\n");
  }, [text("One name per line"), choice("kind", "Make", ["slug", "file name"])], { keywords: "rename sanitise" }),
  tool(g, "spelling", "NATO spelling alphabet", (v) => [...v.in.toUpperCase()].map((c) => {
    const i = c.charCodeAt(0) - 65;
    return c === " " ? "(space)" : i >= 0 && i < 26 ? nato[i] : digits[c] ?? c;
  }).join(" "), [line("in", "Text to spell")], { keywords: "phonetic" }),
  tool(g, "number-words", "Numbers to words", (v) => inWords(v.in, v.lang, v.style), [line("in", "Number"), choice("lang", "Language", ["English", "French"]), choice("style", "Style", ["plain", "cheque"])], { keywords: "cheque amount letters" }),
  tool(g, "placeholder", "Placeholder text and fake records", (v) => {
    const n = Number(v.n);
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new Error("From 1 to 500");
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    const words = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua".split(" ");
    if (v.kind === "paragraphs") return Array.from({ length: n }, () => Array.from({ length: 4 }, () => { const s = Array.from({ length: 8 }, () => pick(words)).join(" "); return s[0].toUpperCase() + s.slice(1) + "."; }).join(" ")).join("\n\n");
    return "id,name,email,amount\n" + Array.from({ length: n }, (_, i) => { const name = "Test " + pick(["Alpha", "Bravo", "Delta", "Echo", "Kilo"]); return `${i + 1},${name} ${i + 1},user${i + 1}@example.test,${(Math.random() * 1000).toFixed(2)}`; }).join("\n");
  }, [choice("kind", "Make", ["paragraphs", "CSV records"]), line("n", "How many", "5")], { random: true, keywords: "lorem ipsum" }),
  tool(g, "quote-check", "Does this quotation appear in the source?", (v) => {
    const norm = (s) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();
    const q = norm(v.quote).split(" ").filter(Boolean), words = norm(v.in).split(" ");
    if (!q.length) return "";
    if (q.length > 200 || words.length > 100000) throw new Error("Up to 200 quoted words and 100,000 source words");
    if ((" " + words.join(" ") + " ").includes(" " + q.join(" ") + " ")) return "FOUND word for word (ignoring punctuation and capitals).";
    const want = new Map();
    for (const w of q) want.set(w, (want.get(w) || 0) + 1);
    let best = { score: 0, at: 0 };
    for (let i = 0; i < Math.max(1, words.length - q.length + 1); i++) {
      const left = new Map(want);
      let score = 0;
      for (const w of words.slice(i, i + q.length)) if (left.get(w)) { left.set(w, left.get(w) - 1); score++; }
      if (score > best.score) best = { score, at: i };
    }
    return `NOT found word for word.\nClosest passage shares ${best.score} of ${q.length} words:\n"${words.slice(best.at, best.at + q.length).join(" ")}"`;
  }, [{ id: "quote", label: "Quotation" }, text("Source text")], { keywords: "journalism verify" }),
];
