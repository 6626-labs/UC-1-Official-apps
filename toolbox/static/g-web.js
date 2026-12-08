import { tool, text, choice, lines } from "./util.js";
import { parseJSON } from "./g-data.js";
import { el, area, labelled } from "./ui.js";

const line = (id, label, value) => ({ id, label, value, line: true });

const headerMap = (s) => {
  const out = new Map();
  for (const l of lines(s)) {
    const m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(l.trim());
    if (m) out.set(m[1].toLowerCase(), out.has(m[1].toLowerCase()) ? out.get(m[1].toLowerCase()) + "\n" + m[2] : m[2]);
  }
  if (!out.size) throw new Error("Paste headers as Name: value lines");
  return out;
};

export function analyseHeaders(s) {
  const h = headerMap(s);
  const wanted = [["strict-transport-security", "forces HTTPS"], ["content-security-policy", "limits what the page can load"], ["x-content-type-options", "stops type guessing"],
    ["referrer-policy", "limits leaked addresses"], ["x-frame-options", "stops framing (or use frame-ancestors)"], ["permissions-policy", "limits browser features"]];
  const out = wanted.map(([name, why]) => `${h.has(name) ? "present" : "MISSING"}  ${name} — ${why}`);
  const warn = [];
  if (h.has("server") && /\d/.test(h.get("server"))) warn.push("Server header reveals a version");
  if (h.has("x-powered-by")) warn.push("X-Powered-By reveals the software");
  if (h.get("access-control-allow-origin") === "*" && h.get("access-control-allow-credentials") === "true") warn.push("CORS allows any origin with credentials");
  if (/max-age=0\b/.test(h.get("strict-transport-security") || "")) warn.push("HSTS is switched off (max-age=0)");
  return [...out, ...(warn.length ? ["", "Warnings:", ...warn] : [])].join("\n");
}

export function analyseCSP(s) {
  const value = s.replace(/^content-security-policy(-report-only)?:\s*/i, "").trim();
  const dirs = new Map(value.split(";").map((d) => d.trim()).filter(Boolean).map((d) => { const [n, ...v] = d.split(/\s+/); return [n.toLowerCase(), v]; }));
  if (!dirs.size) throw new Error("Paste a Content-Security-Policy value");
  const script = dirs.get("script-src") || dirs.get("default-src");
  const warn = [];
  if (!script) warn.push("no script-src or default-src: scripts can load from anywhere");
  else {
    if (script.includes("'unsafe-inline'") && !script.some((v) => /^'(nonce|sha\d+)-/.test(v))) warn.push("'unsafe-inline' allows injected scripts");
    if (script.includes("'unsafe-eval'")) warn.push("'unsafe-eval' allows eval");
    if (script.some((v) => v === "*" || v === "https:" || v === "http:" || v === "data:")) warn.push("scripts allowed from very broad sources");
  }
  if (!dirs.has("object-src") && !dirs.get("default-src")?.includes("'none'")) warn.push("object-src is not restricted");
  if (!dirs.has("base-uri")) warn.push("base-uri is not set");
  if (!dirs.has("frame-ancestors")) warn.push("frame-ancestors is not set: others may frame the page");
  return [...[...dirs].map(([n, v]) => `${n}: ${v.join(" ")}`), "", warn.length ? "Warnings:\n- " + warn.join("\n- ") : "No common weakness found"].join("\n");
}

export function analyseCookie(s) {
  return lines(s).filter((l) => l.trim()).map((l) => {
    const parts = l.replace(/^set-cookie:\s*/i, "").split(";").map((p) => p.trim());
    const [name] = parts[0].split("=");
    const attrs = new Map(parts.slice(1).map((p) => { const [k, ...v] = p.split("="); return [k.toLowerCase(), v.join("=")]; }));
    const warn = [];
    if (!attrs.has("secure")) warn.push("sent over plain HTTP too (no Secure)");
    if (!attrs.has("httponly")) warn.push("readable by scripts (no HttpOnly)");
    if (!attrs.has("samesite")) warn.push("no SameSite");
    if (attrs.get("samesite")?.toLowerCase() === "none" && !attrs.has("secure")) warn.push("SameSite=None requires Secure");
    return [`Cookie: ${name}`, ...[...attrs].map(([k, v]) => `  ${k}${v ? ": " + v : ""}`), ...warn.map((w) => "  WARNING: " + w)].join("\n");
  }).join("\n\n");
}

export function shellWords(s) {
  const words = [];
  let word = null;
  const text = s.replace(/\\\r?\n/g, " ");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) { if (word !== null) words.push(word); word = null; continue; }
    word ??= "";
    if (c === "'") { const end = text.indexOf("'", i + 1); if (end < 0) throw new Error("Unclosed quote"); word += text.slice(i + 1, end); i = end; }
    else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) word += text[i] === "\\" && '"\\$`'.includes(text[i + 1]) ? text[++i] : text[i];
      if (i >= text.length) throw new Error("Unclosed quote");
    } else if (c === "$" && text[i + 1] === "'") {
      for (i += 2; i < text.length && text[i] !== "'"; i++) word += text[i] === "\\" ? { n: "\n", t: "\t", r: "\r" }[text[++i]] ?? text[i] : text[i];
    } else if (c === "\\") word += text[++i] ?? "";
    else word += c;
  }
  if (word !== null) words.push(word);
  return words;
}

export function curlTo(command, lang) {
  const w = shellWords(command);
  if (w[0] !== "curl") throw new Error("Start with curl");
  let url = "", method = "", body = null;
  const headers = {}, notes = [];
  for (let i = 1; i < w.length; i++) {
    const a = w[i], next = () => w[++i] ?? "";
    if (a === "-X" || a === "--request") method = next();
    else if (a === "-H" || a === "--header") { const h = next(), at = h.indexOf(":"); headers[h.slice(0, at).trim()] = h.slice(at + 1).trim(); }
    else if (/^(-d|--data|--data-raw|--data-binary|--data-ascii)$/.test(a)) body = body === null ? next() : body + "&" + next();
    else if (a === "--json") { body = next(); headers["Content-Type"] = "application/json"; headers.Accept = "application/json"; }
    else if (a === "-u" || a === "--user") headers.Authorization = "Basic " + btoa(String.fromCharCode(...new TextEncoder().encode(next())));
    else if (a === "-A" || a === "--user-agent") headers["User-Agent"] = next();
    else if (a === "-b" || a === "--cookie") headers.Cookie = next();
    else if (a === "--url") url = next();
    else if (/^-[sSLvki]+$|^--(silent|location|compressed|insecure|verbose|include|show-error)$/.test(a)) { if (/k|insecure/.test(a)) notes.push("curl was told to skip certificate checks; the code below does NOT"); }
    else if (a.startsWith("-")) notes.push("option not translated: " + a);
    else url = a;
  }
  if (!url) throw new Error("No URL found");
  method ||= body === null ? "GET" : "POST";
  if (body !== null && !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["Content-Type"] = "application/x-www-form-urlencoded";
  const q = JSON.stringify;
  let code;
  if (lang === "JavaScript fetch") code = `const response = await fetch(${q(url)}, {\n  method: ${q(method)},\n  headers: ${JSON.stringify(headers, null, 2).replace(/\n/g, "\n  ")},${body === null ? "" : `\n  body: ${q(body)},`}\n});\nconsole.log(response.status, await response.text());`;
  else if (lang === "Python requests") code = `import requests\n\nresponse = requests.request(\n    ${q(method)},\n    ${q(url)},\n    headers=${q(headers)},${body === null ? "" : `\n    data=${q(body)}.encode(),`}\n    timeout=30,\n)\nprint(response.status_code, response.text)`;
  else code = `${body === null ? "" : `body := strings.NewReader(${q(body)})\n`}req, err := http.NewRequest(${q(method)}, ${q(url)}, ${body === null ? "nil" : "body"})\nif err != nil {\n\tlog.Fatal(err)\n}\n${Object.entries(headers).map(([k, v]) => `req.Header.Set(${q(k)}, ${q(v)})\n`).join("")}res, err := http.DefaultClient.Do(req)\nif err != nil {\n\tlog.Fatal(err)\n}\ndefer res.Body.Close()`;
  return [...notes.map((n) => "# " + n), code].join("\n");
}

const secretHeaders = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization|x-csrf-token|x-xsrf-token)$/i;
const secretParams = /^(token|access_token|refresh_token|id_token|key|api_key|apikey|secret|password|passwd|pwd|sig|signature|code|session|sessionid)$/i;

export function scrubHAR(har) {
  let removed = 0;
  const hide = () => { removed++; return "REDACTED"; };
  const pairs = (list, test) => list?.forEach((p) => { if (test.test(p.name)) p.value = hide(); });
  const url = (s) => {
    try {
      const u = new URL(s);
      for (const k of [...u.searchParams.keys()]) if (secretParams.test(k)) u.searchParams.set(k, hide());
      if (u.username || u.password) { u.username = ""; u.password = ""; removed++; }
      return u.href;
    } catch { return s; }
  };
  for (const e of har.log?.entries || []) {
    const { request: q = {}, response: r = {} } = e;
    pairs(q.headers, secretHeaders);
    pairs(r.headers, secretHeaders);
    pairs(q.queryString, secretParams);
    q.cookies?.forEach((c) => (c.value = hide()));
    r.cookies?.forEach((c) => (c.value = hide()));
    q.url = url(q.url);
    if (r.redirectURL) r.redirectURL = url(r.redirectURL);
    // Bodies routinely carry tokens and personal data, so they all go.
    if (q.postData) q.postData = { mimeType: q.postData.mimeType, text: hide() };
    if (r.content?.text) r.content.text = hide();
    if (e._webSocketMessages) e._webSocketMessages = [];
  }
  return removed;
}

export function semver(a, b, range) {
  const parse = (s) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s.trim());
    if (!m) throw new Error("Not a semantic version: " + s);
    return { n: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : [] };
  };
  const cmp = (x, y) => {
    for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return Math.sign(x.n[i] - y.n[i]);
    if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length) || 0;
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
      const p = x.pre[i], q = y.pre[i];
      if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
      if (p === q) continue;
      const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
      return pn && qn ? Math.sign(p - q) : pn ? -1 : qn ? 1 : p < q ? -1 : 1;
    }
    return 0;
  };
  const v = parse(a), out = [];
  if (b.trim()) out.push(`${a.trim()} is ${["older than", "the same as", "newer than"][cmp(v, parse(b)) + 1]} ${b.trim()}`);
  if (range.trim()) {
    const ok = range.split("||").some((alt) => alt.trim().split(/\s+/).every((term) => {
      const m = /^(\^|~|>=|<=|>|<|=)?v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(-[0-9A-Za-z.-]+)?$/.exec(term);
      if (term === "*" || term === "") return true;
      if (!m) throw new Error("Cannot read the range term: " + term);
      const [, op = "", major, minor, patch, pre = ""] = m;
      const known = (x) => x !== undefined && x !== "x" && x !== "*";
      const low = parse(`${major}.${known(minor) ? minor : 0}.${known(patch) ? patch : 0}${pre}`);
      const bump = (i) => ({ n: low.n.map((x, j) => (j < i ? x : j === i ? x + 1 : 0)), pre: [] });
      const c = cmp(v, low);
      if (op === ">=") return c >= 0;
      if (op === "<=") return c <= 0;
      if (op === ">") return c > 0;
      if (op === "<") return c < 0;
      if (op === "^") return c >= 0 && cmp(v, bump(+major ? 0 : +low.n[1] ? 1 : 2)) < 0;
      if (op === "~") return c >= 0 && cmp(v, bump(known(minor) ? 1 : 0)) < 0;
      if (!known(minor)) return v.n[0] === +major;
      if (!known(patch)) return v.n[0] === +major && v.n[1] === +minor;
      return c === 0;
    }));
    out.push(`${a.trim()} ${ok ? "SATISFIES" : "does NOT satisfy"} ${range.trim()}`);
  }
  return out.join("\n") || `major ${v.n[0]}, minor ${v.n[1]}, patch ${v.n[2]}${v.pre.length ? ", pre-release " + v.pre.join(".") : ""}`;
}

export function userAgent(ua) {
  const find = (table) => table.map(([re, name]) => { const m = re.exec(ua); return m ? `${name}${m[1] ? " " + m[1].replace(/_/g, ".") : ""}` : null; }).find(Boolean) || "unknown";
  const browser = find([[/Edg(?:e|A|iOS)?\/([\d.]+)/, "Edge"], [/OPR\/([\d.]+)/, "Opera"], [/SamsungBrowser\/([\d.]+)/, "Samsung Internet"], [/(?:Firefox|FxiOS)\/([\d.]+)/, "Firefox"], [/(?:Chrome|CriOS)\/([\d.]+)/, "Chrome or Chromium-based"], [/Version\/([\d.]+).*Safari/, "Safari"], [/curl\/([\d.]+)/, "curl"], [/Wget\/([\d.]+)/, "Wget"], [/python-requests\/([\d.]+)/, "Python requests"], [/Go-http-client\/([\d.]+)/, "Go client"]]);
  const os = find([[/Windows NT ([\d.]+)/, "Windows NT"], [/Android ([\d.]+)/, "Android"], [/(?:iPhone|CPU) OS ([\d_]+)/, "iOS"], [/Mac OS X ([\d_.]+)/, "macOS"], [/CrOS \S+ ([\d.]+)/, "ChromeOS"], [/Linux/, "Linux"]]);
  const bot = /bot|crawler|spider|slurp|preview/i.test(ua) ? "\nLooks like an automated client" : "";
  return `Client: ${browser}\nSystem: ${os}\nDevice: ${/Mobile|iPhone|Android/.test(ua) ? "phone or tablet" : "computer or server"}${bot}`;
}

export function dockerToCompose(command) {
  const w = shellWords(command);
  const at = w.indexOf("run");
  if (w[0] !== "docker" && w[0] !== "podman" || at < 0) throw new Error("Start with docker run");
  const svc = {}, lists = {}, notes = [];
  let name = "app", image = "", cmd = [];
  const add = (k, v) => (lists[k] ||= []).push(v);
  const flags = { "-p": "ports", "--publish": "ports", "-v": "volumes", "--volume": "volumes", "-e": "environment", "--env": "environment", "--env-file": "env_file", "--network": "networks", "--cap-add": "cap_add", "--cap-drop": "cap_drop", "--device": "devices", "--add-host": "extra_hosts", "-l": "labels", "--label": "labels", "--dns": "dns", "--tmpfs": "tmpfs", "--security-opt": "security_opt" };
  const single = { "--restart": "restart", "-u": "user", "--user": "user", "-w": "working_dir", "--workdir": "working_dir", "--entrypoint": "entrypoint", "-h": "hostname", "--hostname": "hostname", "-m": "mem_limit", "--memory": "mem_limit" };
  for (let i = at + 1; i < w.length; i++) {
    if (image) { cmd.push(w[i]); continue; }
    let [flag, value] = w[i].startsWith("--") && w[i].includes("=") ? [w[i].slice(0, w[i].indexOf("=")), w[i].slice(w[i].indexOf("=") + 1)] : [w[i], undefined];
    const next = () => value ?? w[++i];
    if (flags[flag]) add(flags[flag], next());
    else if (single[flag]) svc[single[flag]] = next();
    else if (flag === "--name") name = next();
    else if (/^-[dit]+$|^--(detach|rm|interactive|tty)$/.test(flag)) { if (flag.includes("i") && flag.length < 5) svc.stdin_open = true; if (flag.includes("t") && flag.length < 5) svc.tty = true; }
    else if (flag === "--privileged") svc.privileged = true;
    else if (flag === "--read-only") svc.read_only = true;
    else if (flag.startsWith("-")) notes.push("# not translated: " + flag);
    else image = flag;
  }
  if (!image) throw new Error("No image found");
  const q = (s) => JSON.stringify(String(s));
  const out = ["services:", `  ${name.replace(/[^\w.-]/g, "-")}:`, `    image: ${q(image)}`];
  for (const [k, v] of Object.entries(svc)) out.push(`    ${k}: ${typeof v === "boolean" ? v : q(v)}`);
  for (const [k, v] of Object.entries(lists)) out.push(`    ${k}:`, ...v.map((x) => `      - ${q(x)}`));
  if (cmd.length) out.push("    command:", ...cmd.map((x) => `      - ${q(x)}`));
  return [...notes, ...out].join("\n");
}

export function openapiSummary(doc) {
  if (!doc.openapi && !doc.swagger) throw new Error("Not an OpenAPI or Swagger document");
  const out = [`${doc.info?.title || "API"} ${doc.info?.version || ""} (${doc.openapi ? "OpenAPI " + doc.openapi : "Swagger " + doc.swagger})`, ""];
  for (const [path, item] of Object.entries(doc.paths || {})) {
    for (const method of ["get", "post", "put", "patch", "delete", "head", "options"]) {
      const op = item?.[method];
      if (!op) continue;
      out.push(`${method.toUpperCase().padEnd(7)} ${path}${op.summary ? "   — " + op.summary : ""}`);
      const params = [...(item.parameters || []), ...(op.parameters || [])].filter((p) => p.name).map((p) => `${p.name}${p.required ? "*" : ""} (${p.in})`);
      if (params.length) out.push("        params: " + params.join(", "));
      if (op.requestBody) out.push("        body: " + Object.keys(op.requestBody.content || {}).join(", "));
      out.push("        responses: " + Object.keys(op.responses || {}).join(", "));
    }
  }
  const schemas = Object.keys(doc.components?.schemas || doc.definitions || {});
  if (schemas.length) out.push("", "Schemas: " + schemas.join(", "));
  return out.slice(0, 3000).join("\n");
}

const mime = `.7z application/x-7z-compressed
.avif image/avif
.bin application/octet-stream
.css text/css
.csv text/csv
.doc application/msword
.docx application/vnd.openxmlformats-officedocument.wordprocessingml.document
.eml message/rfc822
.gif image/gif
.gz application/gzip
.html text/html
.ico image/vnd.microsoft.icon
.ics text/calendar
.jpg image/jpeg
.js text/javascript
.json application/json
.md text/markdown
.mp3 audio/mpeg
.mp4 video/mp4
.pdf application/pdf
.png image/png
.pptx application/vnd.openxmlformats-officedocument.presentationml.presentation
.svg image/svg+xml
.tar application/x-tar
.txt text/plain
.wasm application/wasm
.webp image/webp
.woff2 font/woff2
.xlsx application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
.xml application/xml
.yaml application/yaml
.zip application/zip`;

const methods = `GET: read; safe and repeatable
HEAD: like GET without a body
POST: create or act; not repeatable
PUT: replace; repeatable
PATCH: change part
DELETE: remove; repeatable
OPTIONS: ask what is allowed (CORS preflight)
CONNECT: open a tunnel
TRACE: echo the request (usually disabled)`;

function keyInspector(root) {
  const box = el("input", { placeholder: "Click here and press keys", ariaLabel: "Key input", autocomplete: "off" });
  const out = area({ readOnly: true, id: "out" });
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") e.preventDefault();
    const mods = ["ctrlKey", "altKey", "shiftKey", "metaKey"].filter((m) => e[m]).map((m) => m.replace("Key", ""));
    out.value = `key: ${JSON.stringify(e.key)}  code: ${e.code}  keyCode: ${e.keyCode}  ${mods.join("+")}${e.repeat ? "  (repeat)" : ""}\n` + out.value.slice(0, 4000);
  });
  root.append(box, ...labelled("Events, newest first", out));
}

const g = "Web";
export default [
  tool(g, "url-clean", "Remove tracking from links", (v) => lines(v.in).filter((l) => l.trim()).map((l) => {
    let u;
    try { u = new URL(l.trim()); } catch { throw new Error("Not a full URL: " + l); }
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|mc_)|^(fbclid|gclid|dclid|msclkid|igshid|yclid|_hsenc|_hsmi|vero_id|mkt_tok|ref_src|ref_url|si)$/i.test(k)) u.searchParams.delete(k);
    return u.href;
  }).join("\n"), [text("Links, one per line")], { keywords: "utm fbclid" }),
  tool(g, "headers", "HTTP header analyser", (v) => analyseHeaders(v.in), [text("Response headers")], { keywords: "security hsts" }),
  tool(g, "csp", "Content Security Policy reader", (v) => analyseCSP(v.in), [text("Policy")]),
  tool(g, "cookie", "Cookie parser", (v) => analyseCookie(v.in), [text("Set-Cookie lines")]),
  tool(g, "curl-code", "curl command to code", (v) => curlTo(v.in, v.lang), [text("curl command"), choice("lang", "Language", ["JavaScript fetch", "Python requests", "Go"])], { note: "Nothing is sent" }),
  tool(g, "har", "HAR viewer and secret scrubber", (v) => {
    const har = parseJSON(v.in);
    if (!har.log?.entries) throw new Error("Not a HAR file");
    if (v.mode === "list requests") return har.log.entries.slice(0, 2000).map((e) => `${e.response?.status ?? "?"} ${e.request?.method} ${e.request?.url?.slice(0, 160)}  ${Math.round(e.time)} ms`).join("\n");
    const n = scrubHAR(har);
    return `// ${n} values redacted. Check the result before sharing it.\n` + JSON.stringify(har, null, 2);
  }, [text("HAR file contents"), choice("mode", "Do", ["list requests", "scrub secrets"])], { secret: true }),
  tool(g, "semver", "Semantic version compare and range", (v) => semver(v.a, v.b, v.range), [line("a", "Version"), line("b", "Compare with (optional)"), line("range", "Range (optional), such as ^1.2.0")]),
  tool(g, "user-agent", "User agent decoder", (v) => userAgent(v.in), [line("in", "User-Agent string")], { note: "Clients can claim to be anything" }),
  tool(g, "docker-compose", "docker run to Compose", (v) => dockerToCompose(v.in), [text("docker run command")]),
  tool(g, "openapi", "OpenAPI file viewer", async (v) => {
    const s = v.in.trim();
    if (s.startsWith("{")) return openapiSummary(parseJSON(s));
    const { onDevice } = await import("./util.js");
    return openapiSummary(JSON.parse((await onDevice("yaml-json")({ in: s })).split("\n\nWarnings:")[0]));
  }, [text("OpenAPI JSON or YAML")], { keywords: "swagger api" }),
  { group: g, id: "keys", name: "Key code inspector", keywords: "keyboard event", render: keyInspector },
  tool(g, "mime-types", "MIME types", (v) => lines(mime).filter((l) => l.includes(v.q.trim().toLowerCase())).join("\n") || "Not in this short list", [line("q", "Extension or type")], { auto: true }),
  tool(g, "http-methods", "HTTP methods", () => methods, []),
];
