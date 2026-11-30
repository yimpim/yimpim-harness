/** The Planner reads in larger pieces, and a default its plan already follows does not buy a second plan. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentTools, PLANNER_MIN_RANGE_LINES } from "../src/agentTools.js";
import { buildVerifyMessages, verifyQuestionsFromCode } from "../src/questionVerify.js";
import { PLANNER_SYSTEM } from "../src/prompts.js";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line${i + 1};`).join("\n");

async function inRepo(run: (tools: AgentTools) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yp-reads-"));
  fs.writeFileSync(path.join(root, "small.css"), lines(170));
  fs.writeFileSync(path.join(root, "large.css"), lines(1600));
  const tools = new AgentTools(root, { limits: { maxFileBytes: 100_000 }, safety: { blockedPatterns: [] } } as any);
  tools.beginPlannerInspection(["small.css", "large.css"], 8);
  try {
    await run(tools);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("a slice of a small file returns all of it, and what was asked is what is recorded", async () => {
  await inRepo(async (tools) => {
    const got = await tools.readForPlanner("small.css", 70, 120);
    assert.match(got, /line1;/);
    assert.match(got, /line170;/);
    assert.deepEqual(tools.plannerInspectedRangesThisPass().get("small.css"), [{ start: 70, end: 120 }]);
  });
});

test("a short slice of a long file comes back wider; a wide one is as asked", async () => {
  await inRepo(async (tools) => {
    const got = await tools.readForPlanner("large.css", 500, 560);
    assert.match(got, new RegExp(`line${500 + PLANNER_MIN_RANGE_LINES - 1};`));
    assert.doesNotMatch(got, /line499;/);
    const wide = await tools.readForPlanner("large.css", 900, 1400);
    assert.match(wide, /line1400;/);
    assert.doesNotMatch(wide, /line1401;/);
  });
});

test("a small file too big in bytes for one read still returns the lines asked for", async () => {
  await inRepo(async (tools) => {
    (tools as any).config.limits.maxFileBytes = 200;
    assert.match(await tools.readForPlanner("small.css", 150, 160), /line160;/);
  });
});

test("the Planner is told to read in few turns and to plan on its first option", () => {
  assert.match(PLANNER_SYSTEM, /READ IN AS FEW TURNS AS YOU CAN/);
  assert.match(PLANNER_SYSTEM, /Write the plan on that first option/);
});

test("the check reports which defaults the plan already follows, only for unsettled questions with a plan", async () => {
  const [, user] = buildVerifyMessages(["Grid or row?"], [{ path: "a.css", text: "x" }], "Step: grid", ["a grid"]);
  assert.match(user.content, /0\. Grid or row\? \[default: a grid\]/);
  const reply = JSON.stringify({ answers: [{ index: 0, kind: "choice", planFollows: true }, { index: 1, kind: "choice", planFollows: false }, { index: 2, kind: "choice", planFollows: true }] });
  const ask = async (plan?: string) => {
    const planFollows = new Set<number>();
    await verifyQuestionsFromCode({ questions: ["a", "b", "c"], planFiles: [], discoveryFiles: [], repoRoot: os.tmpdir(), extra: [{ path: "TASK", text: "do it" }], defaults: ["x", "y", undefined], plan, planFollows, complete: async () => reply });
    return [...planFollows];
  };
  assert.deepEqual(await ask("Step: x"), [0]);
  assert.deepEqual(await ask(undefined), []);
});

test("the planner loop uses it", () => {
  const src = fs.readFileSync("src/index.ts", "utf8");
  assert.ok(src.includes("if (planFollows.has(askListAll.indexOf(cq))) d.needsReplan = false;"));
  assert.ok(fs.readFileSync("src/agentLoop.ts", "utf8").includes("agentTools.readForPlanner(relPath, startLine, endLine)"));
});
