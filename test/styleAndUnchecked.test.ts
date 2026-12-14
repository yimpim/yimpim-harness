/** Styles join the page they are for; a pass names what it did not check and lists it for the person. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeStylesWithPage } from "../src/styleMerge.js";
import { uncheckedPoints, labelUnchecked } from "../src/unchecked.js";
import { plannerSystem, PLANNER_SYSTEM } from "../src/prompts.js";
import { parsePlan } from "../src/planner.js";
import { AgentTools } from "../src/agentTools.js";

const phase = (name: string, files: string[], executor = "EDITOR") => ({ id: name, name, goal: `do ${name}`, executor, files, newFiles: [], changes: [`change ${name}`], verification: [`[A] ${name}`] }) as any;
const names = (r: { phases: any[] }) => r.phases.map((p) => p.name);

test("the run that failed: ratio, styles, page become one phase before QA", () => {
  const plan = [phase("ratio", ["tokens.css"]), phase("styles", ["styles.css"]), phase("page", ["index.html"]), phase("check", [], "QA")];
  const r = mergeStylesWithPage(plan, 3);
  assert.deepEqual(names(r), ["page", "check"]);
  assert.deepEqual(r.phases[0].files, ["tokens.css", "styles.css", "index.html"]);
  assert.deepEqual(r.phases[0].changes, ["change ratio", "change styles", "change page"]);
  assert.equal(r.phases[0].verification.length, 3);
  assert.match(r.phases[0].goal, /do page .*do ratio .*do styles/);
});

test("the limit holds, and unrelated or non-page work is left alone", () => {
  const plan = [phase("ratio", ["tokens.css"]), phase("styles", ["styles.css"]), phase("page", ["index.html"])];
  assert.deepEqual(names(mergeStylesWithPage(plan, 2)), ["ratio", "page"], "only the styles nearest the page fit");
  assert.deepEqual(names(mergeStylesWithPage(plan, 1)), ["ratio", "styles", "page"]);
  assert.equal(mergeStylesWithPage([phase("styles", ["a.css"]), phase("api", ["server.ts"])], 3).merges.length, 0);
  assert.equal(mergeStylesWithPage([phase("page", ["index.html"]), phase("styles", ["a.css"])], 3).merges.length, 0);
  assert.equal(mergeStylesWithPage([phase("styles", ["a.css"]), phase("check", [], "QA"), phase("page", ["index.html"])], 3).merges.length, 0);
});

test("a parsed plan is merged under the default limit", () => {
  const result = parsePlan(JSON.stringify({ goal: "g", phases: [phase("styles", ["styles.css"]), phase("page", ["index.html"])] }), "g");
  assert.deepEqual(result.plan.phases.map((p) => p.name), ["page"]);
  assert.equal(result.styleMerges?.length, 1);
});

test("with grouped phases nothing still says one file per phase is the default", () => {
  assert.match(PLANNER_SYSTEM, /one-file-per-phase default/);
  const grouped = plannerSystem(3);
  assert.doesNotMatch(grouped, /one-file-per-phase default|one file at a time/);
});

test("a pass names what it did not check", () => {
  const entries = [
    { gate: "assertion A1", status: "pass", detail: "ok" },
    { gate: "assertion A3", status: "inconclusive", detail: "A3 the frame is 3:2" },
    { gate: "assertion A5", status: "inconclusive", detail: "passes as written, but the Editor reported changing this one" },
    { gate: "QA investigation", status: "inconclusive", detail: "x" },
  ];
  const found = uncheckedPoints(entries, ["QA could not verify: A4: rendered screenshot of the 3:2 rectangle", "web: some state"]);
  assert.deepEqual(found.map((f) => f.id), ["A3", "A4"]);
  assert.equal(labelUnchecked("**Verdict: PASS**  (confidence: verified)\n", found), "**Verdict: PASS**  (confidence: verified; 2 points not checked: A3, A4)\n");
  assert.equal(labelUnchecked("(confidence: verified)", []), "(confidence: verified)");
});

test("unchecked points are listed once among the person's steps", () => {
  const tools = Object.create(AgentTools.prototype) as any;
  tools.manualSteps = [];
  const points = [{ id: "A4", why: "the frame is 3:2" }];
  tools.noteUnchecked(points, "Phase one");
  tools.noteUnchecked(points, "Phase one");
  assert.deepEqual(tools.manualSteps.map((m: any) => m.step), ["Check yourself: the frame is 3:2"]);
});
