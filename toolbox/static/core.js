// The tool registry. A tool is {id, group, name, inputs, run(values)}.
// run is pure and throws an Error with a plain message on bad input.
import data from "./tools-data.js";
import encode from "./tools-encode.js";
import time from "./tools-time.js";
import numbers from "./tools-numbers.js";
import network from "./tools-network.js";
import random from "./tools-random.js";
import device from "./tools-device.js";
import barcode from "./tools-barcode.js";
import compare from "./tools-compare.js";
import more from "./tools-more.js";
import file from "./tools-file.js";
import gData from "./g-data.js";
import gEncode from "./g-encode.js";
import gTokens from "./g-tokens.js";
import gText from "./g-text.js";
import gCompare from "./g-compare.js";
import gPattern from "./g-pattern.js";
import gTime from "./g-time.js";
import gNetwork from "./g-network.js";
import gBarcode from "./g-barcode.js";
import gWeb from "./g-web.js";
import gFiles from "./g-files.js";
import gJournal from "./g-journal.js";
import gOffice from "./g-office.js";
import { deviceTools } from "./g-device.js";
import gMisc from "./g-misc.js";
import { detect } from "./detect.js";
import { savedTools } from "./tools-saved.js";

export const tools = [...data, ...encode, ...time, ...numbers, ...network, ...random, ...device, ...barcode, ...compare, ...more, ...file, ...gData, ...gEncode, ...gTokens, ...gText, ...gCompare, ...gPattern, ...gTime, ...gNetwork, ...gBarcode, ...gWeb, ...gFiles, ...gJournal, ...gOffice, ...gMisc];

// Keep each group together in the list.
const order = [...new Set(tools.map((t) => t.group))];
tools.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));

tools.unshift({
  group: "Start", id: "detect", name: "What is this?", keywords: "paste detect identify",
  inputs: [{ id: "in", label: "Paste anything" }],
  run: (v) => detect(v.in).map((d) => d.name).join("\n") || (v.in.trim() ? "Not recognised" : ""),
  links: (v) => detect(v.in).map((d) => ({ id: d.id, text: "Open in " + tools.find((t) => t.id === d.id).name, input: v.in.trim() })),
});
tools.splice(1, 0, ...savedTools(tools));
tools.push(...deviceTools(tools));

// One line under a tool's title: what its answer does not prove.
export const limits = {
  "jwt-decode": "Decoding is not verifying", cert: "No chain or revocation check", iban: "A valid shape, not a real account",
  luhn: "A check digit, not a real account", "jwt-verify": "Checks the signature only",
};

export const appLinks = {
  Hashes: [["filetools", "File Tools"]], Tokens: [["keyvault", "Key Vault"], ["pgp", "PGP"]],
  Passwords: [["keyvault", "Key Vault"], ["authenticator", "Authenticator"]], Text: [["notepad", "Notepad"], ["markup", "Markup"]],
  Accounting: [["sheets", "Sheets"]], Data: [["code", "Code"]],
};

export function search(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tools.filter((t) => {
    const hay = (t.group + " " + t.name + " " + (t.keywords || "")).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
