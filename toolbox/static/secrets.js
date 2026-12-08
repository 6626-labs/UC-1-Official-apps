// Spot values that should not be saved or shown by accident.
const luhn = (d) => [...d].reverse().reduce((s, c, i) => { const n = c * (i % 2 ? 2 : 1); return s + (n > 9 ? n - 9 : n); }, 0) % 10 === 0;

export function secretKind(s) {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(s)) return "private key";
  if (/\bAKIA[0-9A-Z]{16}\b/.test(s)) return "AWS access key";
  if (/\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_\w{40,}/.test(s)) return "GitHub token";
  if (/\bsk_live_[A-Za-z0-9]{16,}/.test(s)) return "Stripe secret key";
  if (/\bxox[abpr]-[A-Za-z0-9-]{10,}/.test(s)) return "Slack token";
  for (const m of s.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const d = m[0].replace(/\D/g, "");
    if (/^[3-6]/.test(d) && luhn(d)) return "card number";
  }
  return "";
}
