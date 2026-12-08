import { tool, text, choice, lines } from "./util.js";

const line = (id, label, value) => ({ id, label, value, line: true });

export function parseIP(s) {
  const t = s.trim().toLowerCase();
  const v4 = (x) => {
    const p = x.split(".");
    if (p.length !== 4 || p.some((o) => !/^(0|[1-9]\d{0,2})$/.test(o) || +o > 255)) throw new Error("Not an IP address: " + s);
    return p.reduce((n, o) => (n << 8n) | BigInt(o), 0n);
  };
  if (!t.includes(":")) return { v: 4, n: v4(t) };
  let text = t.split("%")[0];
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) { const n = v4(tail[1]); text = text.slice(0, -tail[1].length) + (n >> 16n).toString(16) + ":" + (n & 0xffffn).toString(16); }
  const halves = text.split("::");
  const groups = halves.map((h) => (h ? h.split(":") : []));
  const fill = 8 - groups.flat().length;
  if (halves.length > 2 || (halves.length === 1 ? fill !== 0 : fill < 1)) throw new Error("Not an IP address: " + s);
  const all = halves.length === 2 ? [...groups[0], ...Array(fill).fill("0"), ...groups[1]] : groups[0];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) throw new Error("Not an IP address: " + s);
  return { v: 6, n: all.reduce((n, g) => (n << 16n) | BigInt("0x" + g), 0n) };
}

export function formatIP(v, n) {
  if (v === 4) return [24n, 16n, 8n, 0n].map((s) => (n >> s) & 255n).join(".");
  const groups = Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - 16 * i)) & 0xffffn).toString(16));
  let best = [0, 0];
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && groups[j] === "0") j++;
    if (j - i > best[1] - best[0] && j - i > 1) best = [i, j];
    i = j + 1;
  }
  return best[1] ? groups.slice(0, best[0]).join(":") + "::" + groups.slice(best[1]).join(":") : groups.join(":");
}

export function parseCIDR(s) {
  const [addr, len] = s.trim().split("/");
  const ip = parseIP(addr), width = ip.v === 4 ? 32 : 128;
  const bits = len === undefined ? width : Number(len);
  if (!/^\d+$/.test(len ?? "0") || bits > width) throw new Error("Bad prefix length: " + s);
  const size = 1n << BigInt(width - bits), first = ip.n - (ip.n % size);
  return { v: ip.v, bits, first, last: first + size - 1n, ip: ip.n };
}

export function toCIDRs(v, first, last) {
  const width = v === 4 ? 32 : 128, out = [];
  while (first <= last) {
    let host = 0;
    while (host < width && first % (1n << BigInt(host + 1)) === 0n && first + (1n << BigInt(host + 1)) - 1n <= last) host++;
    out.push(`${formatIP(v, first)}/${width - host}`);
    first += 1n << BigInt(host);
  }
  return out;
}

const ranges = (s) => lines(s).flatMap((l) => l.split(/[,\s]+/)).filter(Boolean).map(parseCIDR);

export function mergeRanges(list) {
  const sorted = [...list].sort((a, b) => a.v - b.v || (a.first < b.first ? -1 : a.first > b.first ? 1 : 0));
  const out = [];
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && last.v === r.v && r.first <= last.last + 1n) last.last = r.last > last.last ? r.last : last.last;
    else out.push({ v: r.v, first: r.first, last: r.last });
  }
  return out;
}

export function subtractRanges(a, b) {
  let out = mergeRanges(a);
  for (const cut of mergeRanges(b)) {
    out = out.flatMap((r) => {
      if (r.v !== cut.v || cut.last < r.first || cut.first > r.last) return [r];
      const parts = [];
      if (cut.first > r.first) parts.push({ v: r.v, first: r.first, last: cut.first - 1n });
      if (cut.last < r.last) parts.push({ v: r.v, first: cut.last + 1n, last: r.last });
      return parts;
    });
  }
  return out;
}

const render = (list) => list.flatMap((r) => toCIDRs(r.v, r.first, r.last)).slice(0, 2000).join("\n") || "(empty)";

const classify = (ip) => {
  const inside = (c) => { const r = parseCIDR(c); return r.v === ip.v && ip.n >= r.first && ip.n <= r.last; };
  const table = [["::1/128", "loopback"], ["::/128", "unspecified"], ["fe80::/10", "link-local"], ["fc00::/7", "unique local (private)"], ["ff00::/8", "multicast"], ["2001:db8::/32", "documentation"], ["::ffff:0:0/96", "IPv4-mapped"], ["2002::/16", "6to4"], ["2000::/3", "global unicast"],
    ["127.0.0.0/8", "loopback"], ["10.0.0.0/8", "private"], ["172.16.0.0/12", "private"], ["192.168.0.0/16", "private"], ["169.254.0.0/16", "link-local"], ["100.64.0.0/10", "carrier-grade NAT"], ["224.0.0.0/4", "multicast"], ["192.0.2.0/24", "documentation"]];
  return table.find(([c]) => inside(c))?.[1] || (ip.v === 4 ? "public" : "reserved");
};

export function vlsm(network, wanted) {
  const net = parseCIDR(network);
  if (net.v !== 4) throw new Error("IPv4 only");
  const needs = lines(wanted).filter((l) => l.trim()).map((l) => {
    const m = /^(.*?)[,:\s]+(\d+)$/.exec(l.trim());
    if (!m || +m[2] < 1) throw new Error("Each line: name, number of hosts");
    let bits = 30;
    while (bits > 0 && (1 << (32 - bits)) - 2 < +m[2]) bits--;
    return { name: m[1], hosts: +m[2], bits };
  }).sort((a, b) => a.bits - b.bits);
  let at = net.first;
  const out = ["name,hosts wanted,subnet,first host,last host,usable"];
  for (const n of needs) {
    const size = 1n << BigInt(32 - n.bits);
    if (at + size - 1n > net.last) throw new Error(`"${n.name}" does not fit in ${network}`);
    out.push(`${n.name},${n.hosts},${formatIP(4, at)}/${n.bits},${formatIP(4, at + 1n)},${formatIP(4, at + size - 2n)},${size - 2n}`);
    at += size;
  }
  return out.join("\n");
}

export function dnsRecord(s) {
  const t = s.trim().replace(/^"|"$/g, "").replace(/"\s+"/g, "");
  if (/^v=spf1\b/i.test(t)) {
    const words = t.split(/\s+/).slice(1);
    const lookups = words.filter((w) => /^[+\-~?]?(include|a|mx|ptr|exists|redirect)([:=/]|$)/i.test(w)).length;
    const meaning = { "-": "fail", "~": "soft fail", "?": "neutral", "+": "PASS" };
    const all = words.find((w) => /all$/i.test(w));
    return ["SPF record", ...words.map((w) => "  " + w), "", `DNS lookups used here: ${lookups} (limit 10, includes add more)`,
      all ? `Everything else: ${meaning[all[0]] || "PASS"}` : "No 'all' mechanism: the default is neutral",
      !all || /^(\+|\?)?all$/i.test(all) ? "WARNING: this does not stop spoofing" : ""].join("\n").trim();
  }
  const tags = Object.fromEntries(t.split(";").map((p) => p.trim()).filter(Boolean).map((p) => [p.slice(0, p.indexOf("=")).trim(), p.slice(p.indexOf("=") + 1).trim()]));
  if (tags.v === "DMARC1") {
    return ["DMARC record", `Policy: ${tags.p || "MISSING"}${tags.p === "none" ? " (monitoring only, nothing is rejected)" : ""}`, `Subdomains: ${tags.sp || tags.p}`, `Applied to: ${tags.pct || 100}%`, `Reports to: ${tags.rua || "nobody"}`, `DKIM alignment: ${tags.adkim === "s" ? "strict" : "relaxed"}`, `SPF alignment: ${tags.aspf === "s" ? "strict" : "relaxed"}`].join("\n");
  }
  if (tags.v === "DKIM1" || tags.p !== undefined) {
    const bytes = Math.floor((tags.p || "").replace(/\s/g, "").length * 3 / 4);
    return ["DKIM key record", `Key type: ${tags.k || "rsa"}`, tags.p ? `Public key: about ${bytes} bytes${(tags.k || "rsa") === "rsa" && bytes < 200 ? " (a 1024-bit key: weak)" : ""}` : "REVOKED (empty key)", tags.t === "y" ? "Testing mode" : ""].join("\n").trim();
  }
  const caa = /^(\d+)\s+(issue|issuewild|iodef)\s+"?([^"]*)"?$/i.exec(s.trim());
  if (caa) return `CAA record\n${caa[2]}: ${caa[3] || "(no certificate authority may issue)"}${+caa[1] & 128 ? "\nCritical flag set" : ""}`;
  throw new Error("Paste an SPF, DKIM, DMARC or CAA record value");
}

export function parseLogs(s, filter) {
  const rows = [];
  for (const l of lines(s).filter((x) => x.trim())) {
    let m;
    if (l.trim().startsWith("{")) {
      try { const o = JSON.parse(l); rows.push([o.time || o.ts || o.timestamp || "", o.host || o.hostname || "", o.level || o.severity || o.status || "", o.msg || o.message || l]); continue; } catch { /* text */ }
    }
    if ((m = /^(\S+) \S+ (\S+) \[([^\]]+)\] "([^"]*)" (\d{3}) (\S+)/.exec(l))) rows.push([m[3], m[1], m[5], `${m[4]} ${m[6]}B ${m[2] === "-" ? "" : "user " + m[2]}`.trim()]);
    else if ((m = /^(?:<(\d+)>)?(\w{3} [ \d]\d \d\d:\d\d:\d\d|\d{4}-\d\d-\d\dT\S+) (\S+) ([^:]+): (.*)$/.exec(l))) rows.push([m[2], m[3], m[1] ? ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"][+m[1] % 8] : "", `${m[4]}: ${m[5]}`]);
    else rows.push(["", "", "", l]);
  }
  const q = filter.toLowerCase();
  const shown = rows.filter((r) => !q || r.join(" ").toLowerCase().includes(q));
  const cell = (c) => String(c).replace(/\t/g, " ");
  return `${shown.length} of ${rows.length} lines\n\ntime\thost\tlevel/status\tmessage\n` + shown.slice(0, 2000).map((r) => r.map(cell).join("\t")).join("\n");
}

const g = "Network";
export default [
  tool(g, "ipv6", "IPv6 subnet, expand and classify", (v) => {
    const r = parseCIDR(v.in);
    if (r.v !== 6) throw new Error("Enter an IPv6 address");
    const full = r.ip.toString(16).padStart(32, "0").match(/.{4}/g).join(":");
    return `Compressed: ${formatIP(6, r.ip)}\nExpanded: ${full}\nType: ${classify({ v: 6, n: r.ip })}\nNetwork: ${formatIP(6, r.first)}/${r.bits}\nLast address: ${formatIP(6, r.last)}\nAddresses: 2^${128 - r.bits}`;
  }, [line("in", "Address or address/prefix")]),
  tool(g, "cidr-sets", "CIDR merge, subtract, overlap and contains", (v) => {
    const a = ranges(v.a), b = ranges(v.b);
    if (v.op === "merge") return render(mergeRanges([...a, ...b]));
    if (v.op === "subtract B from A") return render(subtractRanges(a, b));
    if (v.op === "overlap") return render(subtractRanges(a, subtractRanges(a, b)));
    const left = subtractRanges(b, a);
    return left.length ? "NOT fully contained. Outside A:\n" + render(left) : "Everything in B is contained in A.";
  }, [{ id: "a", label: "Set A (addresses or CIDRs)" }, { id: "b", label: "Set B" }, choice("op", "Do", ["merge", "subtract B from A", "overlap", "does A contain B"])]),
  tool(g, "vlsm", "Subnet planner (VLSM)", (v) => vlsm(v.net, v.in), [line("net", "Network", "10.0.0.0/22"), text("Name and hosts, one per line (office, 120)")]),
  tool(g, "ip-range", "IP range to CIDR blocks", (v) => {
    const a = parseIP(v.a), b = parseIP(v.b);
    if (a.v !== b.v || a.n > b.n) throw new Error("Give a start and end of the same family, in order");
    return toCIDRs(a.v, a.n, b.n).join("\n") + `\n\nAddresses: ${b.n - a.n + 1n}\nType of first: ${classify(a)}`;
  }, [line("a", "First address"), line("b", "Last address")]),
  tool(g, "mac", "MAC address formats and generator", (v) => {
    let hex = v.in.replace(/[:\-.\s]/g, "").toLowerCase();
    if (!hex) {
      const b = crypto.getRandomValues(new Uint8Array(6));
      b[0] = (b[0] | 2) & 0xfe;
      hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    }
    if (!/^[0-9a-f]{12}$/.test(hex)) throw new Error("A MAC address has 12 hex digits");
    const pairs = hex.match(/../g), first = parseInt(pairs[0], 16);
    return [pairs.join(":"), pairs.join("-").toUpperCase(), hex.match(/.{4}/g).join("."), hex,
      "", first & 2 ? "Locally administered (not a vendor address)" : "Universally administered (vendor address)", first & 1 ? "Multicast / group" : "Unicast",
      `Vendor prefix (OUI): ${pairs.slice(0, 3).join(":")}`].join("\n");
  }, [line("in", "MAC address (blank makes a local one)")], { random: true }),
  tool(g, "transfer-time", "Bandwidth and transfer time", (v) => {
    const size = Number(v.size) * { MB: 1e6, GB: 1e9, TB: 1e12 }[v.unit], rate = Number(v.rate) * 1e6, eff = Number(v.eff) / 100;
    if (!(size > 0 && rate > 0 && eff > 0 && eff <= 1)) throw new Error("Enter positive numbers; efficiency up to 100");
    const s = (size * 8) / (rate * eff);
    const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
    return `${d ? d + " d " : ""}${h} h ${m} min ${(s % 60).toFixed(0)} s\nEffective: ${((rate * eff) / 8e6).toFixed(2)} MB/s`;
  }, [line("size", "Size", "100"), choice("unit", "Unit", ["GB", "MB", "TB"]), line("rate", "Link speed (Mbit/s)", "1000"), line("eff", "Efficiency (%)", "90")]),
  tool(g, "raid", "RAID and storage capacity", (v) => {
    const n = Number(v.disks), size = Number(v.size);
    const levels = { "RAID 0": [n, 2, 0], "RAID 1": [1, 2, n - 1], "RAID 5": [n - 1, 3, 1], "RAID 6": [n - 2, 4, 2], "RAID 10": [n / 2, 4, 1] };
    const [data, min, faults] = levels[v.level];
    if (!Number.isInteger(n) || n < min || !(size > 0) || (v.level === "RAID 10" && n % 2)) throw new Error(`${v.level} needs at least ${min} disks${v.level === "RAID 10" ? ", an even number" : ""}`);
    return `Usable: ${+(data * size).toFixed(2)} TB (${+(data * size * 1e12 / 2 ** 40).toFixed(2)} TiB)\nSurvives at least ${faults} failed disk(s)\nEfficiency: ${Math.round(data / n * 100)}%`;
  }, [line("disks", "Disks", "4"), line("size", "Size of each (TB)", "4"), choice("level", "Level", ["RAID 5", "RAID 0", "RAID 1", "RAID 6", "RAID 10"])], { note: "RAID is not a backup" }),
  tool(g, "dns-record", "SPF, DKIM, DMARC and CAA records", (v) => dnsRecord(v.in), [text("Record value")], { note: "Reads what you paste; no DNS lookup" }),
  tool(g, "dns-build", "Build SPF and DMARC records", (v) => v.kind === "SPF"
    ? ["v=spf1", ...v.value.split(/[\s,]+/).filter(Boolean).map((x) => (/^\d+\.\d+\.\d+\.\d+/.test(x) ? "ip4:" + x : x.includes(":") ? "ip6:" + x : "include:" + x)), v.policy === "reject" ? "-all" : "~all"].join(" ")
    : `v=DMARC1; p=${v.policy}${v.value.includes("@") ? "; rua=mailto:" + v.value.trim() : ""}; adkim=s; aspf=s`,
    [choice("kind", "Record", ["SPF", "DMARC"]), line("value", "SPF: senders (IPs, domains). DMARC: report address"), choice("policy", "Policy", ["quarantine", "reject", "none"])]),
  tool(g, "log-parser", "Log parser", (v) => parseLogs(v.in, v.filter), [text("Web, syslog or JSON log lines"), line("filter", "Filter")]),
  tool(g, "acl", "Firewall wildcard mask helper", (v) => lines(v.in).filter((l) => l.trim()).map((l) => {
    const r = parseCIDR(l.trim());
    if (r.v !== 4) throw new Error("IPv4 only");
    const size = r.last - r.first;
    return `${l.trim().padEnd(20)} ${formatIP(4, r.first)} ${formatIP(4, size)}   (netmask ${formatIP(4, 0xffffffffn - size)})${r.bits === 32 ? "  or: host " + formatIP(4, r.first) : ""}`;
  }).join("\n"), [text("Networks, one per line")], { keywords: "cisco access list" }),
];
