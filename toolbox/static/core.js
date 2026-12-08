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
import { detect } from "./detect.js";

export const tools = [...data, ...encode, ...time, ...numbers, ...network, ...random, ...device, ...barcode, ...compare, ...more, ...file];

// Keep each group together in the list.
const order = [...new Set(tools.map((t) => t.group))];
tools.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));

tools.unshift({
  group: "Start", id: "detect", name: "What is this?", keywords: "paste detect identify",
  inputs: [{ id: "in", label: "Paste anything" }],
  run: (v) => detect(v.in).map((d) => d.name).join("\n") || (v.in.trim() ? "Not recognised" : ""),
  links: (v) => detect(v.in).map((d) => ({ id: d.id, text: "Open in " + tools.find((t) => t.id === d.id).name, input: v.in.trim() })),
});

export function search(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tools.filter((t) => {
    const hay = (t.group + " " + t.name + " " + (t.keywords || "")).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
