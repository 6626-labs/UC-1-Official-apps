// Each group's two-character mark and one line, in the order shown.
export const groups = [
  ["Start", "▸", "Paste detection, saved items, recipes"],
  ["Data", "{}", "JSON, YAML, XML, CSV, SQL"],
  ["Encode", "64", "Base64, URL, hex, compression"],
  ["Hashes", "#", "Checksums, HMAC, password hashes"],
  ["Tokens", "PK", "JWT, certificates, keys"],
  ["Passwords", "**", "Generate, split, draw"],
  ["Text", "Aa", "Clean, count, convert, inspect"],
  ["Compare", "±", "Text, data, files, pictures"],
  ["Patterns", ".*", "Regular expressions and globs"],
  ["Time", "24", "Zones, deadlines, cron, timelines"],
  ["Network", "IP", "Subnets, records, logs"],
  ["Web", "</", "Headers, curl, HAR, links"],
  ["Barcodes", "||", "QR, labels, scanning, GS1"],
  ["Files and security", "FS", "File types, archives, email, indicators"],
  ["Verification and journalism", "✓", "Places, images, sources"],
  ["Legal", "§", "Exhibits, filings, contracts"],
  ["Accounting", "$", "Audit tests, identifiers, schedules"],
  ["Numbers", "01", "Bases, sizes"],
  ["Numbers and images", "x²", "Units, colour, pictures"],
  ["This device and computer", "U1", "Receipts, hardware tests, self-test"],
  ["Reference", "?", "Short tables"],
  ["Reference and builders", "<>", "Tables and snippets"],
];

// Small groups from the first batches are shown with their larger neighbours.
export const merged = { Numbers: "Numbers and images", Reference: "Reference and builders" };
