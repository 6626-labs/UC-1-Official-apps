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

export const tools = [...data, ...encode, ...time, ...numbers, ...network, ...random, ...device, ...barcode];

export function search(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tools.filter((t) => {
    const hay = (t.group + " " + t.name + " " + (t.keywords || "")).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
