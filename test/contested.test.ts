import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { judgeChecks, readSite } from "../src/venture/buildJudge.js";
import { contestedFindings, removeNotes, resolvedClaim } from "../src/venture/contested.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "contested-"));
const capped = (page: string): boolean => judgeChecks("licensed_tool", { all: page, page, scripts: "", readme: "" }).find((c) => c.id === "capped_preview")!.ok;

test("a capped preview is any count of anything the product works on, but not a trial length, a price or a size", () => {
  for (const ok of ["Free preview: first 3 paths", "Free export is limited to 5 pages", "Try it free with up to 10 files", "3 items per job in the free trial", "Preview mode: 20 rows", "Free preview capped at 3 low-res path elements"]) assert.equal(capped(ok), true, ok);
  for (const no of ["Free 14-day trial", "Free preview, then $79 one-time", "Free for 30 days", "Free preview of 2 MB files", "Free trial, 100% of features", "Free preview of the cleaner"]) assert.equal(capped(no), false, no);
});

test("the judge reads the product, not what is written about it afterwards", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>Tool</h1>");
  fs.writeFileSync(path.join(dir, "README.md"), "A tool.");
  for (const f of ["LAUNCH_KIT.md", "HANDOFF.html", "BUILD_JUDGE.md", "SUMMARY.md", "JUDGE_NOTES.md", "QA_REVIEW.md"]) fs.writeFileSync(path.join(dir, f), "monthly subscription, 10 users, works offline");
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, "docs", "LAUNCH_KIT.md"), "a file with that name deeper in is the product's own");
  const site = readSite(dir);
  assert.ok(!/monthly|10 users|offline/.test(site.all), "none of it is read");
  assert.ok(/own/.test(site.all) && /A tool/.test(site.all));
  assert.ok(!/monthly/.test(site.page), "and HANDOFF.html is not the page");
});

test("what the builder wrote under Resolved is read, and only a finding it was told about and says it fixed is contested", () => {
  const dir = tmp();
  fs.writeFileSync(
    path.join(dir, "JUDGE_NOTES.md"),
    "# What the Build Judge found so far\n\nFix each of these:\n\n- Add a free preview.\n- Remove 'no server'.\n\n## Resolved\n\n- Free preview is now capped at 3 paths.\n  Do not raise this again.\n"
  );
  const got = contestedFindings(dir, ["Add a free preview.", "Something new.", "Remove 'no server'."]);
  assert.deepEqual(got.contested, ["Add a free preview.", "Remove 'no server'."]);
  assert.match(got.claim, /capped at 3 paths/);
  assert.equal(resolvedClaim("# x\n\n- a\n"), "");
  assert.deepEqual(contestedFindings(tmp(), ["a"]), { contested: [], claim: "" });
  fs.writeFileSync(path.join(dir, "JUDGE_NOTES.md"), "# found\n\n- Add a free preview.\n");
  assert.deepEqual(contestedFindings(dir, ["Add a free preview."]), { contested: [], claim: "" }, "nothing claimed as fixed: nothing is contested");
  removeNotes(dir);
  assert.ok(!fs.existsSync(path.join(dir, "JUDGE_NOTES.md")));
  removeNotes(dir);
});
