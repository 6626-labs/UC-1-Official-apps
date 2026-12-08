import { tool, text, choice, lines, onDevice } from "./util.js";

const line = (id, label, value) => ({ id, label, value, line: true });

const num = (s, what) => {
  const n = Number(s.trim().replace(/,/g, ""));
  if (!s.trim() || !Number.isFinite(n)) throw new Error("Enter a number for " + what);
  return n;
};
const money = (n) => (Math.round((n + Math.sign(n) * Number.EPSILON) * 100) / 100).toFixed(2);

const statuses = `200 OK
201 Created
202 Accepted
204 No Content
206 Partial Content
301 Moved Permanently
302 Found
303 See Other
304 Not Modified
307 Temporary Redirect
308 Permanent Redirect
400 Bad Request
401 Unauthorized
403 Forbidden
404 Not Found
405 Method Not Allowed
408 Request Timeout
409 Conflict
410 Gone
413 Content Too Large
415 Unsupported Media Type
422 Unprocessable Content
429 Too Many Requests
500 Internal Server Error
501 Not Implemented
502 Bad Gateway
503 Service Unavailable
504 Gateway Timeout`;

const ports = `20-21 FTP
22 SSH
23 Telnet
25 SMTP
53 DNS
67-68 DHCP
80 HTTP
110 POP3
123 NTP
143 IMAP
161-162 SNMP
389 LDAP
443 HTTPS
445 SMB
465 SMTP over TLS
514 Syslog
587 Mail submission
636 LDAPS
993 IMAP over TLS
995 POP3 over TLS
1433 Microsoft SQL Server
1521 Oracle
3306 MySQL
3389 Remote Desktop
5432 PostgreSQL
5900 VNC
6379 Redis
8080 HTTP alternate
27017 MongoDB`;

const lookup = (table) => (v) =>
  lines(table).filter((l) => l.toLowerCase().includes(v.q.trim().toLowerCase())).join("\n") || "Not in this short list";

export default [
  tool("Text", "trim", "Clean up whitespace", (v) =>
    lines(v.in).map((l) => l.replace(/[\t  ]+/g, " ").trim()).filter(Boolean).join("\n"), undefined, { keywords: "trim blank lines" }),
  tool("Text", "replace", "Find and replace", (v) => {
    if (!v.find) return v.in;
    return v.in.split(v.find).join(v.with);
  }, [line("find", "Find (exact text)"), line("with", "Replace with"), text()]),
  tool("Legal", "number-lines", "Number lines or exhibits", (v) => {
    const start = num(v.start, "the first number"), width = num(v.width, "the digits");
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(width) || width < 1 || width > 12) throw new Error("Use whole numbers; 1 to 12 digits");
    return lines(v.in).map((l, i) => `${v.prefix}${String(start + i).padStart(width, "0")}  ${l}`).join("\n");
  }, [line("prefix", "Prefix", "EX-"), line("start", "First number", "1"), line("width", "Digits", "4"), text("One item per line")], { keywords: "bates index" }),
  tool("Accounting", "tax", "Add or remove sales tax", (v) => {
    const amount = num(v.amount, "the amount"), rate = num(v.rate, "the rate");
    if (rate <= -100) throw new Error("The rate must be above -100");
    const net = v.mode === "amount includes tax" ? amount / (1 + rate / 100) : amount;
    const tax = Number(money(net * rate / 100));
    const [before, total] = v.mode === "amount includes tax" ? [amount - tax, amount] : [net, net + tax];
    return `Before tax: ${money(before)}\nTax: ${money(tax)}\nTotal: ${money(total)}`;
  }, [line("amount", "Amount"), line("rate", "Rate (%)", "14.975"), choice("mode", "The amount is", ["before tax", "amount includes tax"])], { keywords: "gst qst vat" }),
  tool("Accounting", "percent", "Percentage change", (v) => {
    const a = num(v.a, "the old value"), b = num(v.b, "the new value");
    if (a === 0) throw new Error("The old value cannot be zero");
    return `Difference: ${money(b - a)}\nChange: ${((b - a) / Math.abs(a) * 100).toFixed(2)}%`;
  }, [line("a", "Old value"), line("b", "New value")]),
  tool("Numbers", "bytes", "Data sizes", (v) => {
    const n = num(v.in, "the size") * 1024 ** ["bytes", "KiB", "MiB", "GiB", "TiB"].indexOf(v.unit);
    return [["B", 1], ["kB", 1e3], ["MB", 1e6], ["GB", 1e9], ["KiB", 1024], ["MiB", 1024 ** 2], ["GiB", 1024 ** 3]]
      .map(([u, s]) => `${u}: ${+(n / s).toFixed(4)}`).join("\n");
  }, [line("in", "Size"), choice("unit", "Unit", ["bytes", "KiB", "MiB", "GiB", "TiB"])], { keywords: "megabytes convert" }),
  tool("Numbers", "colour", "Colour hex and RGB", (v) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(v.in.trim());
    if (!m) throw new Error("Six hex digits, for example #2f6f6a");
    const rgb = m[1].match(/../g).map((h) => parseInt(h, 16));
    const lum = rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((t, c, i) => t + c * [0.2126, 0.7152, 0.0722][i], 0);
    return `rgb(${rgb.join(", ")})\nContrast on white: ${(1.05 / (lum + 0.05)).toFixed(2)}:1\nContrast on black: ${((lum + 0.05) / 0.05).toFixed(2)}:1`;
  }, [line("in", "Hex colour")]),
  tool("Web", "url-parts", "Take a URL apart", (v) => {
    let u;
    try { u = new URL(v.in.trim()); } catch { throw new Error("Not a full URL"); }
    return [`Scheme: ${u.protocol.slice(0, -1)}`, `Host: ${u.hostname}`, `Port: ${u.port || "default"}`, `Path: ${u.pathname}`,
      ...[...u.searchParams].map(([k, val]) => `Query ${k} = ${val}`), `Fragment: ${u.hash.slice(1)}`,
      u.username ? "WARNING: the address contains a user name" : ""].filter(Boolean).join("\n");
  }, [line("in", "URL")], { keywords: "query string parse" }),
  tool("Reference", "http-status", "HTTP status codes", lookup(statuses), [line("q", "Code or words (blank lists all)")], { auto: true }),
  tool("Reference", "ports", "Common ports", lookup(ports), [line("q", "Port or service (blank lists all)")], { auto: true }),
  tool("Tokens", "csr", "Decode a certificate request", onDevice("csr"), [text("PEM certificate request")], { keywords: "csr x509" }),
  tool("Tokens", "key-match", "Does this key match this certificate?", onDevice("key-match"),
    [text("PEM certificate"), { id: "key", label: "PEM private key (unencrypted)" }], { keywords: "pair tls" }),
];
