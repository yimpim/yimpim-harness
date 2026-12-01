/** One list of what the person still has to do: marked done it goes, taken back it returns, and it reads plainly. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { markStep } from "../src/manualSteps.js";
import { bareDetail, plainUnchecked } from "../src/unchecked.js";

test("a step marked done leaves the list and is remembered, and can be taken back", () => {
  const memory = { pendingManualSteps: [{ step: "Add the key" }, { step: "Check yourself: the icon shows" }], liveRules: ["keep"] };
  const removed = new Map<string, { step: string }>();
  assert.ok(markStep(memory, removed, "Add the key", true));
  assert.deepEqual(memory.pendingManualSteps.map((s) => s.step), ["Check yourself: the icon shows"]);
  assert.equal(memory.liveRules.length, 2);
  assert.equal(markStep(memory, removed, "Add the key", true), false, "already gone");
  assert.ok(markStep(memory, removed, "Add the key", false));
  assert.deepEqual(memory.liveRules, ["keep"]);
  assert.equal(memory.pendingManualSteps.length, 2);
  assert.ok(markStep(memory, removed, "Check yourself: the icon shows", true));
  assert.deepEqual(memory.liveRules, ["keep"], "something to look at is not a project fact");
});

const DETAIL = '[A1] INCONCLUSIVE: In index.html, the head links the new icon and no longe — "`index.html` is listed in FILES TOUCHED" (not seen)';

test("the checker's labels, quotes and reasons are left out", async () => {
  assert.equal(bareDetail(DETAIL), "In index.html, the head links the new icon and no longe");
  const plain = await plainUnchecked([{ id: "A1", why: DETAIL }], async () => 'ok {"A1": "Open the page and look for the new icon in the tab."}');
  assert.equal(plain[0].why, "Open the page and look for the new icon in the tab.");
  const failed = await plainUnchecked([{ id: "A1", why: DETAIL, ask: "The tab shows the new icon" }], async () => "no");
  assert.equal(failed[0].why, "The tab shows the new icon");
});

test("it is wired in: one list, a clean start for each run, and a command to mark a step", () => {
  const index = fs.readFileSync("src/index.ts", "utf8");
  assert.ok(index.includes("agentTools.clearManualSteps();"));
  assert.equal(index.split("const manualSteps = memory.pendingManualSteps;").length, 3);
  assert.ok(index.includes("onStepDone: (step, done) => markManualStep?.(step, done),"));
});
