/** A question answered the way the plan already went does not buy a re-plan. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { acceptVerified, buildVerifyMessages, planSummary } from "../src/questionVerify.js";

const files = [{ path: "styles.css", text: ".brand-mark { text-transform: lowercase; }" }];

test("the check is told what the plan intends", () => {
  const summary = planSummary({ goal: "Header in caps", assumptions: ["the header brand link"], phases: [{ goal: "Uppercase it", changes: ["text-transform: uppercase"] }] });
  assert.match(summary, /Goal: Header in caps[\s\S]*Assumes: the header brand link[\s\S]*Step: Uppercase it[\s\S]*change: text-transform/);
  const [system, user] = buildVerifyMessages(["Which element?"], files, summary);
  assert.match(system.content, /set "confirms" to true only when the plan already does exactly what your answer says/);
  assert.match(user.content, /PLAN:\nGoal: Header in caps/);
  assert.doesNotMatch(buildVerifyMessages(["q"], files)[1].content, /PLAN:/);
});

test("an agreeing answer to an ordinary question is kept as agreeing", () => {
  const raw = { answers: [{ index: 0, kind: "code", answer: "the brand link", confirms: true, file: "styles.css", quote: ".brand-mark { text-transform: lowercase; }" }] };
  assert.equal(acceptVerified(raw, 1, files)[0].confirms, true);
});

test("the planner loop re-plans only for answers that do not agree", () => {
  const src = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.ok(src.includes("plan: planSummary(activePlan),"));
  assert.ok(src.includes("if (v.confirms) {"));
  assert.ok(!src.includes('v.confirms && q.question.startsWith("The plan assumes:")'));
  assert.ok(src.includes("The answers agree with the plan, so it is not planned again."));
});
