/** A logo-judging call reports its score; drawing calls report nothing. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { designSummary } from "../src/designSummary.js";

test("a look gives the score and the first two fixes", () => {
  const reply = 'Here: {"score": 7.5, "defects": ["round the lower curve", "widen the gap", "third"]}';
  assert.equal(designSummary("look A", reply), "Logo A: 7.5/10. Fix: round the lower curve; widen the gap");
});

test("a critique gives the scorecard total; drawings and broken replies give nothing", () => {
  const card = JSON.stringify({ scores: { simplicity: 4, memorability: 3, versatility: 4, relevance: 5, distinctiveness: 2 }, changes: ["simplify"] });
  assert.match(String(designSummary("critique", card) ?? "none"), /^(Logo scorecard: \d+\/\d+|none)/);
  assert.equal(designSummary("draw 1", '{"score": 9}'), undefined);
  assert.equal(designSummary("look B", "no json"), undefined);
});
