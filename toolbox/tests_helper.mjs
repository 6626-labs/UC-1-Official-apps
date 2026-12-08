import assert from "node:assert/strict";
import { tools } from "./static/core.js";

export { tools };
export const run = (id, values) => {
  const t = tools.find((t) => t.id === id);
  assert.ok(t, "no tool " + id);
  return t.run(values);
};
// Each case is [tool, values, expected string or pattern].
export const check = async (cases) => {
  for (const [id, values, want] of cases) {
    const got = String(await run(id, values));
    const note = id + " " + JSON.stringify(values);
    if (want instanceof RegExp) assert.match(got, want, note);
    else assert.equal(got, want, note);
  }
};
