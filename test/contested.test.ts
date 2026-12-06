import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { judgeChecks, readSite } from "../src/venture/buildJudge.js";
import { contestedFindings, removeNotes, resolvedClaim } from "../src/venture/contested.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "contested-"));
const paywalled = (page: string): boolean => !judgeChecks("licensed_tool", { all: page, page, scripts: "", readme: "" }).find((c) => c.id === "no_own_paywall")!.ok;

test("a proof of concept with a paywall of its own is caught, and an open tool that merely uses the words is not", () => {
  for (const yes of ["Free preview: first 3 paths", "Preview mode: 20 rows", "<h2>Unlock the gate</h2>", "<label>License Key <input></label>", "Company or Dealer ID", "Try Sample License Key", "<button>Get the licence · $79</button>", "A one-time perpetual licence", "<section id=\"pricing\">x</section>", "<div class=\"paywall\">", "Free preview capped at 5 rows"]) assert.equal(paywalled(yes), true, yes);
  for (const no of ["<h1>Batch Tool</h1><button data-paid=\"full-export\">Export all</button>", "Free for everyone while we test it", "Your key results are shown below", "Press the unlock button on the safe to open it in the game", "Load a sample job", "Free 14-day trial of nothing", "Export every plate"]) assert.equal(paywalled(no), false, no);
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
