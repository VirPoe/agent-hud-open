import { test } from "node:test";
import assert from "node:assert/strict";
import { moveRowToTarget } from "../src/settings/agents/panel-order.ts";

const rows = ["a", "b", "c"];

test("a row dropped on its next neighbour takes that neighbour's place", () => {
  assert.deepEqual(moveRowToTarget(rows, rows, "a", "b"), ["b", "a", "c"]);
});

test("a row dropped on a later row lands where that row was", () => {
  assert.deepEqual(moveRowToTarget(rows, rows, "a", "c"), ["b", "c", "a"]);
});

test("a row dropped on an earlier row lands where that row was", () => {
  assert.deepEqual(moveRowToTarget(rows, rows, "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(moveRowToTarget(rows, rows, "b", "a"), ["b", "a", "c"]);
});

test("rows the panel does not show keep their places", () => {
  const order = ["a", "hidden", "b", "c"];
  assert.deepEqual(moveRowToTarget(order, ["a", "b", "c"], "a", "c"), [
    "hidden",
    "b",
    "c",
    "a",
  ]);
});

test("another account's row stays where it is", () => {
  const order = ["a", "b", "other", "c"];
  assert.deepEqual(moveRowToTarget(order, ["a", "b", "c"], "a", "c"), [
    "b",
    "other",
    "c",
    "a",
  ]);
});

test("a drop with no move changes nothing", () => {
  assert.deepEqual(moveRowToTarget(rows, rows, "a", "a"), rows);
  assert.deepEqual(moveRowToTarget(rows, ["a", "b"], "a", "c"), rows);
  assert.deepEqual(moveRowToTarget(rows, rows, "missing", "a"), rows);
});
