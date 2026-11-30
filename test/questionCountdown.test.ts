/** The wait on a question: restarted by activity, drawn on one row, listed afterwards, and never a model's say on a risky one. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { askAnywhere, countdownText, runControl, setAnswerDeadline, setAssumptionRoot, setTimeoutResolver, takeAutoAnswers } from "../src/remote/control.js";
import { rowBelowSequence } from "../src/terminalInput.js";
import { ConfigSchema } from "../src/config.js";

const question = (id: string, over: object = {}) => ({ id, kind: "blocking" as const, prompt: "Pick a colour", fallback: "blue", askedAt: new Date().toISOString(), ...over });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quiet = () => {
  setAssumptionRoot(undefined);
  setTimeoutResolver(null);
  runControl.reset();
  takeAutoAnswers();
};

test("five minutes by default, and no model answering for the person", () => {
  const i = ConfigSchema.parse({}).interaction;
  assert.equal(i.answerTimeoutMinutes, 5);
  assert.equal(i.modelAnswersOnTimeout, false);
});

test("activity starts the wait again, and a client is told when it will end", async () => {
  quiet();
  setAnswerDeadline(150);
  let seen: { answerBy?: string; unanswered?: string } | undefined;
  const listen = (q: any) => (seen = q);
  runControl.onQuestion(listen);
  const started = Date.now();
  const answer = askAnywhere(question("held"), "Pick > ");
  await wait(100);
  assert.equal(seen?.unanswered, '"blue"');
  const first = Date.parse(seen!.answerBy!);
  runControl.touch("held");
  assert.equal(await answer, "blue");
  assert.ok(Date.now() - started >= 230, "the full wait ran again from the touch");
  assert.ok(Date.parse(seen!.answerBy!) > first);
  runControl.offQuestion(listen);
  setAnswerDeadline(0);
});

test("what was answered for the person is listed once", async () => {
  quiet();
  setAnswerDeadline(20);
  await askAnywhere(question("listed"), "Pick > ");
  assert.deepEqual(takeAutoAnswers(), [{ question: "Pick a colour", answer: "blue" }]);
  assert.deepEqual(takeAutoAnswers(), []);
  setAnswerDeadline(0);
});

test("a guarded question keeps its safe default even when a model is set to answer", async () => {
  quiet();
  setAnswerDeadline(20);
  setTimeoutResolver(async () => ({ answer: "y", reason: "seems fine" }));
  assert.equal(await askAnywhere(question("guarded", { fallback: "n", onNoAnswer: "default" }), "Install? "), "n");
  assert.equal(await askAnywhere(question("open", { fallback: "n" }), "Install? "), "y");
  quiet();
  setAnswerDeadline(0);
});

test("the countdown is one row below the prompt, rewritten in place", () => {
  assert.equal(countdownText(272_000, '"Approve"'), '⏱ 4:32 left, then "Approve" (typing restarts it)');
  const bytes = rowBelowSequence("x", 0, 4);
  assert.equal(bytes, "\n\r\x1b[2Kx\x1b[1A\x1b[5G");
  assert.equal(bytes.split("\n").length, 2, "one move down, nothing printed again");
  assert.ok(rowBelowSequence("x", 3, 0).startsWith("\x1b[3B\n"));
});

test("risky questions are guarded where they are asked", () => {
  const index = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.equal(index.split('onNoAnswer: "default",').length - 1, 13);
  for (const id of ["pushfix_", "link_", "gitpush_", "roadmap_cost_", "roadmap_reset_", "queue_"]) {
    assert.match(index, new RegExp(`id: \`${id}[^\\n]*\\n\\s*onNoAnswer: "default",`), id);
  }
  assert.ok(index.includes("onHoldQuestion: (questionId) => runControl.touch(questionId),"));
});
