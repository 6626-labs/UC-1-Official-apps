// "What is this?": guess what pasted text is and which tools open it.
const checks = [
  ["PEM certificate", "cert", (s) => s.includes("-----BEGIN CERTIFICATE-----")],
  ["JSON Web Token", "jwt-decode", (s) => /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(s)],
  ["JSON", "json-format", (s) => { try { return typeof JSON.parse(s) === "object"; } catch { return false; } }],
  ["IBAN", "iban", (s) => /^[A-Z]{2}\d{2}( ?[A-Z0-9]){11,30}$/.test(s)],
  ["IPv4 network", "subnet", (s) => /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(s)],
  ["IPv4 address", "ip-convert", (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s)],
  ["Unix time", "unix-time", (s) => /^1\d{9}(\d{3})?$/.test(s)],
  ["Percent-encoded text", "url", (s) => /%[0-9a-f]{2}/i.test(s) && !/\s/.test(s)],
  ["Hex bytes", "hex", (s) => /^([0-9a-f]{2}[ :]?){4,}$/i.test(s)],
  ["Base64", "base64", (s) => s.length >= 8 && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s)],
];

export const detect = (input) => {
  const s = input.trim();
  return s ? checks.filter(([, , test]) => test(s)).map(([name, id]) => ({ name, id })) : [];
};
