import { test } from "node:test";
import assert from "node:assert/strict";
import { shuffle, nextRound } from "./static/shuffle.js";

test("shuffle keeps every song exactly once", () => {
  const list = Array.from({ length: 500 }, (_, i) => "s" + i);
  const out = shuffle(list);
  assert.equal(out.length, list.length);
  assert.deepEqual([...out].sort(), [...list].sort());
  assert.notDeepEqual(out, list);
});

test("shuffle does not change its input", () => {
  const list = ["a", "b", "c"];
  shuffle(list);
  assert.deepEqual(list, ["a", "b", "c"]);
});

test("a new round never starts with the song just played", () => {
  for (let i = 0; i < 200; i++) {
    const list = ["a", "b", "c", "d"];
    const round = nextRound(list, "a");
    assert.notEqual(round[0], "a");
    assert.deepEqual([...round].sort(), [...list].sort());
  }
});

test("a single song can repeat", () => {
  assert.deepEqual(nextRound(["only"], "only"), ["only"]);
});
