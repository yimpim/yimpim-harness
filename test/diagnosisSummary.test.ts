/** The repair planner's diagnosis is carried on its end event, cut to a sensible length. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnosisSummary } from "../src/agentLoop.js";

test("a diagnosis is trimmed and capped; nothing gives nothing", () => {
  assert.equal(diagnosisSummary("  Root cause: a missing import.  "), "Root cause: a missing import.");
  assert.equal(diagnosisSummary("x".repeat(5000))?.length, 900);
  assert.equal(diagnosisSummary("   "), undefined);
  assert.equal(diagnosisSummary(undefined), undefined);
});
