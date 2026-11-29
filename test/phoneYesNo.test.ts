/** A yes/no prompt is sent with both answers and the default named. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { phoneAnswerLabel, phoneAnswerValue, phoneQuestionView, parseYesNo } from "../src/promptStyle.js";
import { parseApprovalAnswer } from "../src/orchestrator.js";

const q = (fallback: string, extra: Record<string, unknown> = {}) => ({ id: "q", kind: "blocking", prompt: "Install it?", fallback, askedAt: "t", ...extra });

test("[y/N] and [Y/n] defaults both become Yes and No, with the default as the fallback", () => {
  const no = phoneQuestionView(q("n"));
  assert.deepEqual([no.choices, no.fallback, no.allowCustom], [["Yes", "No"], "No", false]);
  const yes = phoneQuestionView(q("y"));
  assert.deepEqual([yes.choices, yes.fallback], [["Yes", "No"], "Yes"]);
  assert.equal(phoneQuestionView(q("no")).allowCustom, true, "a word default may be an open question: typing stays");
});

test("questions with their own options, approvals and open questions are left alone", () => {
  for (const other of [q("no", { choices: ["yes next", "no"] }), q("no", { kind: "approval" }), q("skip"), q("")]) {
    assert.equal(phoneQuestionView(other), other);
  }
});

test("the tapped label comes back as y or n, which every consumer accepts", () => {
  for (const label of ["Yes", "Yes (Recommended)"]) assert.equal(phoneAnswerValue(q("n"), label), "y");
  for (const label of ["No", "No (Recommended)"]) assert.equal(phoneAnswerValue(q("n"), label), "n");
  assert.equal(phoneAnswerValue(q("n"), "only if it is free"), "only if it is free");
  assert.equal(phoneAnswerValue(undefined, "Yes"), "Yes");
  assert.equal(parseApprovalAnswer("y"), true);
  assert.equal(parseApprovalAnswer("n"), false);
  assert.equal(parseYesNo("n", "yes"), false);
  assert.equal(phoneAnswerLabel(q("n"), "y"), "Yes");
});

test("both ways a question reaches a phone use the same view", () => {
  const src = (f: string) => fs.readFileSync(f, "utf8");
  assert.match(src("src/remote/client.ts"), /phoneQuestionView\(q\)\];/);
  assert.match(src("src/index.ts"), /options: phoneQuestionView\(q\)\.choices \?\? \[\],/);
  assert.match(src("src/index.ts"), /phoneAnswerValue\(runControl\.pending\(\)\.find\(\(q\) => q\.id === questionId\), answer\)/);
});
