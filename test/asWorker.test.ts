/** A wait on a model that is not a completion still shows as a worker. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { asWorker } from "../src/agentLoop.js";
import { events, type YimpimEvent } from "../src/events.js";

const seen: YimpimEvent[] = [];
events.onEmit((e) => {
  if (e.type === "agent.start" || e.type === "agent.end") seen.push(e);
});
const last = () => seen[seen.length - 1] as any;

test("a picture being drawn is a worker for as long as it runs", async () => {
  seen.length = 0;
  const result = await asWorker("DESIGNER", ["vendor/painter"], "Design: drawing board 1", async () => {
    assert.deepEqual(seen.map((e) => e.type), ["agent.start"]);
    return 7;
  });
  assert.equal(result, 7);
  assert.deepEqual(seen.map((e) => e.type), ["agent.start", "agent.end"]);
  assert.equal(last().outcome, "completed");
});

test("the worker ends when the call fails", async () => {
  seen.length = 0;
  await assert.rejects(asWorker("DESIGNER", [], "Design: drawing", async () => Promise.reject(new Error("no picture"))), /no picture/);
  assert.equal(last().type, "agent.end");
  assert.equal(last().outcome, "error");
});
