import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSaveQueue,
  type SaveFailure,
} from "../src/settings/save-queue.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a setting changed while a save runs is saved after it, never dropped", async () => {
  const calls: [string, unknown][] = [];
  const first = deferred();
  const queue = createSaveQueue(
    async (key, value) => {
      calls.push([key, value]);
      if (calls.length === 1) await first.promise;
    },
    () => {},
  );
  queue.push("appearance", "dark");
  queue.push("language", "zh-CN");
  queue.push("quotaDisplay", "remaining");
  assert.deepEqual(
    calls,
    [["appearance", "dark"]],
    "the later changes wait for the save already running",
  );
  first.resolve();
  await queue.idle();
  assert.deepEqual(calls, [
    ["appearance", "dark"],
    ["language", "zh-CN"],
    ["quotaDisplay", "remaining"],
  ]);
});

test("a setting changed again while it waits writes only its last value", async () => {
  const calls: [string, unknown][] = [];
  const first = deferred();
  const queue = createSaveQueue(
    async (key, value) => {
      calls.push([key, value]);
      if (calls.length === 1) await first.promise;
    },
    () => {},
  );
  queue.push("appearance", "dark");
  queue.push("appearance", "light");
  queue.push("appearance", "system");
  first.resolve();
  await queue.idle();
  assert.deepEqual(
    calls,
    [
      ["appearance", "dark"],
      ["appearance", "system"],
    ],
    "the superseded choice never reaches the app",
  );
});

test("a failed save is reported and the changes behind it still run", async () => {
  const calls: string[] = [];
  const failures: (SaveFailure | null)[] = [];
  const queue = createSaveQueue(
    async (key) => {
      calls.push(key);
      if (key === "language") throw new Error("Language could not be changed");
    },
    (failure) => failures.push(failure),
  );
  queue.push("language", "zh-CN");
  queue.push("showMenuBarIcon", false);
  await queue.idle();
  assert.deepEqual(calls, ["language", "showMenuBarIcon"]);
  assert.deepEqual(
    failures.filter((failure) => failure !== null),
    [{ key: "language", message: "Language could not be changed" }],
  );
});

test("a value changed while its own save runs is written again after it", async () => {
  const calls: [string, unknown][] = [];
  const first = deferred();
  const queue = createSaveQueue(
    async (key, value) => {
      calls.push([key, value]);
      if (calls.length === 1) await first.promise;
    },
    () => {},
  );
  queue.push("launchAtLogin", true);
  queue.push("launchAtLogin", false);
  first.resolve();
  await queue.idle();
  assert.deepEqual(calls, [
    ["launchAtLogin", true],
    ["launchAtLogin", false],
  ]);
  assert.equal(calls.length, 2, "no further writes once the queue drains");
});
