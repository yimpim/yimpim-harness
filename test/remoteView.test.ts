/** Routine console lines and long text stay on the desktop. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { forRemote } from "../src/remote/remoteView.js";

const log = (message: string, level = "log") => forRemote("log", { level, message, taskId: "t" });

test("console lines are not sent; only errors are", () => {
  for (const level of ["log", "info", "warn"]) assert.equal(log("[REPAIR] + created tsconfig.json +22 -0", level), null, level);
  assert.match(String(log("OpenRouter: insufficient credits", "error")?.message), /insufficient credits/);
  assert.ok(String(log("x".repeat(5000), "error")?.message).length <= 800);
});

test("check details and verdict lists are cut; files, screenshots, questions and answers are untouched", () => {
  assert.ok(String(forRemote("gate.result", { detail: "d".repeat(2000) })?.detail).length <= 300);
  const verdict = forRemote("verdict", { advisories: Array(40).fill("a".repeat(900)), blockingFailures: [] }) as { advisories: string[] };
  assert.equal(verdict.advisories.length, 12);
  assert.ok(verdict.advisories[0].length <= 160);
  for (const [kind, payload] of [["file.changed", { path: "a.ts" }], ["screenshot.chunk", { data: "x".repeat(5000) }], ["question.ask", { question: "q".repeat(900) }], ["question.answered", { answer: "yes" }], ["worker.end", { outcome: "completed" }]] as const) {
    assert.equal(forRemote(kind, payload as any), payload, kind);
  }
});
