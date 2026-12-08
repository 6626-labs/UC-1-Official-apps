import { tool } from "./util.js";

const line = (id, label) => ({ id, label, line: true });

function ipv4(s) {
  const p = s.trim().split(".");
  if (p.length !== 4 || p.some((o) => !/^(0|[1-9]\d{0,2})$/.test(o) || Number(o) > 255)) throw new Error("Not an IPv4 address: " + s);
  return p.reduce((n, o) => n * 256 + Number(o), 0);
}
const dotted = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");

export default [
  tool("Network", "subnet", "IPv4 subnet calculator", (v) => {
    const [addr, len, extra] = v.in.trim().split("/");
    if (extra !== undefined || !/^\d{1,2}$/.test(len || "") || Number(len) > 32) throw new Error("Use address/prefix, for example 192.168.1.10/24");
    const bits = Number(len), size = 2 ** (32 - bits), ip = ipv4(addr);
    const first = ip - (ip % size), last = first + size - 1;
    // /31 and /32 have no network or broadcast address to set aside.
    const [lo, hi] = bits >= 31 ? [first, last] : [first + 1, last - 1];
    return [`Network: ${dotted(first)}/${bits}`, `Mask: ${dotted(2 ** 32 - size)}`, `Wildcard: ${dotted(size - 1)}`,
      `Broadcast: ${bits >= 31 ? "none" : dotted(last)}`, `Hosts: ${dotted(lo)} - ${dotted(hi)}`,
      `Usable addresses: ${hi - lo + 1}`].join("\n");
  }, [line("in", "Address/prefix")], { keywords: "cidr netmask" }),
  tool("Network", "ip-convert", "IPv4 number formats", (v) => {
    const n = ipv4(v.in);
    return `Decimal: ${n}\nHex: 0x${n.toString(16).padStart(8, "0")}\nBinary: ${n.toString(2).padStart(32, "0").match(/.{8}/g).join(".")}`;
  }, [line("in", "IPv4 address")]),
  tool("Network", "chmod", "Unix permissions", (v) => {
    const s = v.in.trim();
    if (!/^[0-7]{3}$/.test(s)) throw new Error("Three octal digits, for example 640");
    const sym = [...s].map((d) => "rwx".split("").map((c, i) => (Number(d) & (4 >> i) ? c : "-")).join("")).join("");
    return `${sym}\nchmod ${s} file`;
  }, [line("in", "Octal mode")], { keywords: "chmod file mode" }),
];
