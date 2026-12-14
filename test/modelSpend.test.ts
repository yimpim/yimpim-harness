/** A finished worker reports what it used per model, without what nested workers used. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { events } from "../src/events.js";
import { PlannerStage } from "../src/plannerStage.js";

const usage = (total: number, cost: number) => ({ prompt: total, completion: 0, total, cost });

test("each worker reports its own models; a nested judge's spend is not counted twice", () => {
  const ends: any[] = [];
  const off = events.onEmit((e) => {
    if (e.type === "agent.end") ends.push(e);
  });
  events.emit({ type: "agent.start", agent: "QA", models: ["m/a"] } as any);
  events.recordUsage("QA", "m/a", usage(100, 0.01));
  events.emit({ type: "agent.start", agent: "SECURITY", models: ["m/b"] } as any);
  events.recordUsage("SECURITY", "m/b", usage(40, 0.002));
  events.recordUsage("SECURITY", "m/a", usage(10, 0.001));
  events.emit({ type: "agent.end", agent: "SECURITY", rounds: 1, outcome: "completed" });
  events.recordUsage("QA", "m/c", usage(5, 0));
  events.emit({ type: "agent.end", agent: "QA", rounds: 1, outcome: "passed" });
  off();
  assert.deepEqual(ends[0].models.map((m: any) => [m.model, m.tokens]), [["m/b", 40], ["m/a", 10]]);
  assert.deepEqual(ends[1].models.map((m: any) => [m.model, m.tokens]), [["m/a", 100], ["m/c", 5]]);
});

test("planner passes add up by model", () => {
  const stage = new PlannerStage(() => "w1", () => 0);
  stage.begin();
  stage.startPass();
  stage.endPass(10, 0.1, [{ model: "m/a", tokens: 10, costUsd: 0.1 }]);
  stage.startPass();
  stage.endPass(5, 0.05, [{ model: "m/a", tokens: 5, costUsd: 0.05 }]);
  const end = stage.close();
  assert.equal(end?.models?.length, 1);
  assert.equal(end?.models?.[0].tokens, 15);
});
