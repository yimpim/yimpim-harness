/** A stopped or failed request is never recorded as done, including work nested inside a prompt's task. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { taskEndState } from "../src/taskScope.js";

test("a Stop outranks everything, nested failure beats done, and success stays done", () => {
  assert.equal(taskEndState("done", { stopped: true, workFailed: true }), "aborted");
  assert.equal(taskEndState("done", { stopped: true, workFailed: false }), "aborted");
  assert.equal(taskEndState("done", { stopped: false, workFailed: true }), "failed");
  assert.equal(taskEndState("failed", { stopped: false, workFailed: false }), "failed");
  assert.equal(taskEndState("aborted", { stopped: false, workFailed: false }), "aborted");
  assert.equal(taskEndState("done", { stopped: false, workFailed: false }), "done");
});
