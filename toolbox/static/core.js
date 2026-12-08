// The tool registry. A tool is {id, group, name, inputs, run(values)}.
// run is pure and throws an Error with a plain message on bad input.
import data from "./tools-data.js";
import encode from "./tools-encode.js";

export const tools = [...data, ...encode];

export function search(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tools.filter((t) => {
    const hay = (t.group + " " + t.name + " " + (t.keywords || "")).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
