import { tool, text, onDevice } from "./util.js";

export default [
  tool("Hashes", "hash", "Hash text", onDevice("hash"), [text()], { keywords: "sha256 md5 checksum" }),
  tool("Hashes", "hmac", "HMAC", onDevice("hmac"), [text("Message"), { id: "key", label: "Key", line: true }]),
  tool("Tokens", "cert", "Decode certificates", onDevice("cert"), [text("PEM certificates, or DER as Base64")], { keywords: "x509 tls ssl expiry" }),
  tool("Tokens", "jwt-verify", "Verify a JWT signature", onDevice("jwt-verify"),
    [text("JWT"), { id: "key", label: "Shared secret, PEM public key or certificate" }]),
];
