/** A check whose subject QA never sees is dropped; test runs stay out of the real history. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { withoutUncheckable } from "../src/planner.js";
import { VERIFICATION_BULLET_RULES } from "../src/prompts.js";

test("a check about PROGRESS.md is removed, other checks stay", () => {
  const phase = { verification: ["[A1] The page shows a portrait box.", "[A2] PROGRESS.md retains all existing phases.", "[A3][requires:device] `QA_REVIEW.md` lists it."] };
  assert.deepEqual(withoutUncheckable(phase).verification, ["[A1] The page shows a portrait box."]);
  const only = { verification: ["[A1] PROGRESS.md has a new entry."] };
  assert.equal(withoutUncheckable(only), only);
  const mention = { verification: ["[A1] The README does not mention PROGRESS.md."] };
  assert.equal(withoutUncheckable(mention), mention);
});

test("the planner is told not to write checks that cannot pass or only tidy", () => {
  for (const rule of [/Never assert anything about PROGRESS\.md/, /checked in the phase that writes that text/, /never for hairlines/]) {
    assert.match(VERIFICATION_BULLET_RULES, rule);
  }
});

test("the judge does not fail a no-hard-coded-values check on a hairline", async () => {
  const { ASSERTION_AUDIT_SYSTEM } = await import("../src/assertionAudit.js");
  assert.match(ASSERTION_AUDIT_SYSTEM, /1px or 2px line \(border, outline, divider\) or a zero is not a violation/);
});
