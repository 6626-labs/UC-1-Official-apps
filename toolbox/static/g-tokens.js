import { tool, text, choice, onDevice } from "./util.js";
import { b64decode } from "./tools-encode.js";
import { secretKind } from "./secrets.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const pem = (label = "PEM, or DER as Base64") => text(label);
const sets = ["letters, digits and symbols", "letters and digits", "no look-alikes", "digits", "hex", "Base32", "URL-safe"];

// A rough, explainable estimate; it is no substitute for a cracking model.
export function strength(pw) {
  if (!pw) return "";
  const pools = [[/[a-z]/, 26], [/[A-Z]/, 26], [/\d/, 10], [/[^A-Za-z0-9]/, 33]];
  let bits = pw.length * Math.log2(pools.reduce((n, [re, size]) => n + (re.test(pw) ? size : 0), 0) || 1);
  const problems = [];
  if (/^(password|passw0rd|qwerty|azerty|letmein|welcome|admin|iloveyou|dragon|monkey|soleil|motdepasse|123456)/i.test(pw)) { problems.push("starts with a very common password"); bits = Math.min(bits, 20); }
  if (/(.)\1{2,}/.test(pw)) { problems.push("repeated characters"); bits *= 0.75; }
  if (/0123|1234|2345|3456|4567|abcd|qwer|asdf/i.test(pw)) { problems.push("keyboard or counting sequence"); bits *= 0.75; }
  if (/(19|20)\d\d/.test(pw)) { problems.push("looks like it contains a year"); bits -= 6; }
  if (pw.length < 12) problems.push("shorter than 12 characters");
  const word = bits < 40 ? "Weak" : bits < 60 ? "Fair" : bits < 80 ? "Good" : "Strong";
  return `${word}: at most about ${Math.max(0, Math.round(bits))} bits\n${problems.map((p) => "- " + p).join("\n")}`.trim();
}

export function identify(s) {
  const kind = secretKind(s);
  const found = [...s.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)].map((m) => {
    const where = /PRIVATE KEY/.test(m[1]) ? "secret: keep it in Key Vault" : /PGP/.test(m[1]) ? "use the PGP app" : /CERTIFICATE REQUEST/.test(m[1]) ? "use Decode a certificate request" : /CERTIFICATE/.test(m[1]) ? "use Decode certificates" : /CRL/.test(m[1]) ? "use the CRL inspector" : "a PEM block";
    return `${m[1]}: ${where}`;
  });
  if (kind && !found.length) found.push(`${kind}: secret, keep it in Key Vault`);
  if (/^eyJ[\w-]+\./.test(s.trim())) found.push("JSON Web Token: use Decode a JWT");
  if (/^ssh-(rsa|ed25519)|^ecdsa-sha2/m.test(s)) found.push("SSH public key: use SSH key fingerprints");
  if (/^AIza[\w-]{35}$/.test(s.trim())) found.push("Google API key");
  if (/^sk-ant-/.test(s.trim())) found.push("Anthropic API key: secret");
  return found.join("\n") || "Not recognised";
}

export default [
  tool("Tokens", "identify", "What is this key or PEM block?", (v) => identify(v.in), [text("Paste it")], { keywords: "secret identify" }),
  tool("Tokens", "jwt-sign", "Build and sign a test JWT", onDevice("jwt-sign"),
    [text("Claims (JSON)"), choice("alg", "Algorithm", ["HS256", "RS256", "ES256", "EdDSA"]), { id: "key", label: "Test secret or PEM private key" }], { note: "Use test keys only", secret: true }),
  tool("Tokens", "chain", "Check a certificate chain", onDevice("chain"),
    [text("Server certificate, then intermediates"), { id: "roots", label: "Trusted roots (optional)" }, line("name", "Host name to match (optional)")], { keywords: "intermediate tls" }),
  tool("Tokens", "cert-make", "Make a CSR or self-signed certificate", onDevice("cert-make"),
    [line("in", "Names (host names or IPs, space separated)"), choice("kind", "Make", ["certificate request (CSR)", "self-signed certificate"])], { note: "The key appears once and is not kept", secret: true }),
  tool("Tokens", "test-ca", "Throwaway test CA", onDevice("test-ca"), [line("in", "Server names", "localhost 127.0.0.1")], { note: "For testing only; valid 30 days", secret: true }),
  tool("Tokens", "pem-convert", "Convert PEM, DER, PKCS#7 and PKCS#12", onDevice("pem-convert"),
    [choice("mode", "Convert", ["PEM to DER (Base64)", "DER (Base64) to PEM", "PKCS#7 to PEM", "PKCS#12 to PEM"]), pem("Input (not used for PKCS#12)"),
      { id: "file", label: "PKCS#12 file", file: true, accept: ".p12,.pfx" }, line("password", "PKCS#12 password")], { secret: true }),
  tool("Tokens", "asn1", "ASN.1 tree viewer", onDevice("asn1"), [pem()]),
  tool("Tokens", "crl", "Revocation list (CRL) inspector", onDevice("crl"), [pem("CRL"), line("serial", "Serial number to look up (hex)")]),
  tool("Tokens", "jwk", "Public key and JWK converter", onDevice("jwk"), [text("PEM public key or certificate, or a JWK")], { keywords: "thumbprint" }),
  tool("Tokens", "ssh-key", "SSH key fingerprints", onDevice("ssh-key"), [text("Public keys, authorized_keys or known_hosts lines")]),
  tool("Tokens", "saml", "Decode SAML requests and responses", async (v) => {
    let s = v.in.trim().replace(/^.*SAML(Request|Response)=([^&]+).*$/s, "$2");
    try { s = decodeURIComponent(s); } catch { /* not percent-encoded */ }
    let xml;
    try { xml = b64decode(s); } catch { xml = null; }
    // Redirect-binding messages are deflated before Base64.
    if (!xml?.trimStart().startsWith("<")) xml = await onDevice("compress")({ in: s, kind: "deflate", dir: "decompress" });
    return "SIGNATURE NOT CHECKED\n\n" + xml.replace(/></g, ">\n<");
  }, [text("SAMLRequest or SAMLResponse value, or the whole URL")]),
  tool("Passwords", "password", "Password generator", onDevice("password"), [line("length", "Length", "24"), choice("set", "Characters", sets)], { random: true, secret: true }),
  tool("Passwords", "passphrase", "Passphrase generator", onDevice("passphrase"), [line("words", "Words", "6")], { random: true, secret: true, note: "Made-up pronounceable words" }),
  tool("Passwords", "token", "API key and token generator", onDevice("token"),
    [line("prefix", "Prefix", "test_"), line("length", "Random characters", "40"), choice("set", "Characters", ["letters and digits", "URL-safe", "hex", "Base32"]), line("n", "How many", "1")], { random: true, secret: true }),
  tool("Passwords", "uuid", "UUID, ULID and NanoID", onDevice("ids"),
    [line("in", "Decode this one (blank makes new ones)"), choice("kind", "Make", ["UUID v4", "UUID v7", "ULID", "NanoID"]), line("n", "How many", "5")], { random: true, keywords: "guid" }),
  tool("Passwords", "strength", "Password strength", (v) => strength(v.in), [line("in", "Password")], { secret: true, note: "A rough estimate, computed in this browser" }),
  tool("Passwords", "shamir", "Split a secret into shares", onDevice("shamir"),
    [choice("mode", "Do", ["split", "recombine"]), text("Secret to split, or shares to recombine (one per line)"), line("shares", "Shares to make", "5"), line("needed", "Shares needed", "3")], { secret: true, keywords: "shamir recovery" }),
  tool("Passwords", "draw", "Auditable random draw and shuffle", onDevice("draw"),
    [text("Entries, one per line"), line("take", "How many to draw", "1"), line("seed", "Seed (blank makes one; reuse it to repeat the draw)")], { keywords: "lottery sample fair" }),
];
