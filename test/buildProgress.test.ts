/**
 * What a running build says about itself: the phase its output shows, what its usage database holds as it fills, and which story files exist.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BUILD_FILES, listArtifacts, phaseOfLine, qaCost, usageSnapshot } from "../src/venture/buildProgress.js";
import { toWire } from "../src/venture/wire.js";

const roots: string[] = [];
const tmp = (): string => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "buildprogress-"));
  roots.push(r);
  return r;
};
after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

describe("which part of the work a line says the build is in", () => {
  test("writing code: the Editor, Repair and the Designer, also inside the progress frames of a call", () => {
    assert.equal(phaseOfLine("[EDITOR] Starting implementation for 1/6 Design Tokens Definition..."), "code");
    assert.equal(phaseOfLine("[EDITOR] ✓ 11s · 102.9k tokens · $0.0075"), "code");
    assert.equal(phaseOfLine("[REPAIR] Fixing the failing check"), "code");
    assert.equal(phaseOfLine("\u001b[K[API] Calling deepseek/deepseek-v4.1-flash-1017 (EDITOR) — 3s elapsed"), "code");
  });

  test("checking it: the verifier and QA, with the colour codes the build writes stripped", () => {
    assert.equal(phaseOfLine("[VERIFIER] Running verification for 1/6 Design Tokens Definition (Attempt 1/11)..."), "qa");
    assert.equal(phaseOfLine("[QA] Static review: the phase under test is to create \u001b[36mdesign-system/tokens.css\u001b[0m"), "qa");
    assert.equal(phaseOfLine("[QA ADVISORY] ~ visual QA — project exposes no UI surface to capture"), "qa");
    assert.equal(phaseOfLine("\u001b[K[API] Calling deepseek/deepseek-v4.1-flash-1017 (VERIFIER) — 1s elapsed"), "qa");
  });

  test("the last mention on a line is the one that counts, and a line that says neither says nothing", () => {
    assert.equal(phaseOfLine("\u001b[K[API] Calling x (EDITOR) — 0s elapsed [K[API] Calling x (VERIFIER) — 1s elapsed"), "qa");
    assert.equal(phaseOfLine("\u001b[K[API] Calling x (VERIFIER) — 0s elapsed [EDITOR] Scanned directory"), "code");
    assert.equal(phaseOfLine("### PHASE 1/6: Design Tokens Definition"), null);
    assert.equal(phaseOfLine(""), null);
    assert.equal(phaseOfLine("using a key to build"), null);
  });
});

describe("what the usage database says while the build runs", () => {
  const make = (dir: string, total: number, cost: number, agents: [string, number, number][]): string => {
    const file = path.join(dir, "usage.json.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE usage_meta (id INTEGER PRIMARY KEY, totals_json TEXT NOT NULL); CREATE TABLE usage_buckets (kind TEXT NOT NULL, key TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0);");
    db.prepare("INSERT INTO usage_meta (id, totals_json) VALUES (1, ?)").run(JSON.stringify({ total, cost }));
    for (const [k, t, c] of agents) db.prepare("INSERT INTO usage_buckets (kind, key, total, cost) VALUES ('agent', ?, ?, ?)").run(k, t, c);
    db.prepare("INSERT INTO usage_buckets (kind, key, total, cost) VALUES ('model', 'x/y', 1, 9)").run();
    db.close();
    return file;
  };

  test("reads the tokens and cost so far, and what each agent has used", () => {
    const file = make(tmp(), 5_583_845, 1.0835, [["EDITOR", 4_375_260, 0.174], ["QA", 387_168, 0.602], ["QA_PLANNER", 1000, 0.01]]);
    const u = usageSnapshot(file);
    assert.equal(u.tokens, 5_583_845);
    assert.ok(Math.abs(u.cost - 1.0835) < 1e-9);
    assert.deepEqual(Object.keys(u.byAgent).sort(), ["EDITOR", "QA", "QA_PLANNER"], "only agents, not the models");
    assert.ok(Math.abs(qaCost(u) - 0.612) < 1e-9, "QA and its helpers are the checking");
  });

  test("a build that has not started its database has used nothing, and a broken one does not stop the run", () => {
    const dir = tmp();
    assert.deepEqual(usageSnapshot(path.join(dir, "usage.json")), { cost: 0, tokens: 0, byAgent: {} });
    fs.writeFileSync(path.join(dir, "usage.json.sqlite"), "this is not a database");
    assert.deepEqual(usageSnapshot(path.join(dir, "usage.json")), { cost: 0, tokens: 0, byAgent: {} });
  });
});

describe("the files that tell a build's story", () => {
  test("lists only the known files that exist, with their sizes", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "design-system"));
    fs.writeFileSync(path.join(dir, "BRIEF.md"), "12345");
    fs.writeFileSync(path.join(dir, "design-system", "MASTER.md"), "123");
    fs.writeFileSync(path.join(dir, "secret.env"), "no");
    fs.writeFileSync(path.join(dir, "QA_REVIEW.md"), "12");
    assert.deepEqual(listArtifacts(dir), [
      { path: "BRIEF.md", role: "builder", bytes: 5 },
      { path: "design-system/MASTER.md", role: "builder", bytes: 3 },
      { path: "QA_REVIEW.md", role: "qa", bytes: 2 },
    ]);
    assert.ok(BUILD_FILES.every((f) => !f.path.includes("..")));
    assert.deepEqual(listArtifacts(tmp()), []);
  });
});

describe("what goes to the phone about a running build", () => {
  test("cost carries tokens and the checking spend by idea, only for real ideas and sane numbers", () => {
    const w = toWire("run-1", { type: "cost", discovery: 0.1, build: { a: 0.5 }, buildTokens: { a: 12_345, "../x": 1, b: -4 }, buildQa: { a: 0.2, c: Infinity } } as never)!;
    assert.deepEqual(w.payload.buildTokens, { a: 12_345 });
    assert.deepEqual(w.payload.buildQa, { a: 0.2 });
    assert.equal("buildTokens" in toWire("run-1", { type: "cost", discovery: 0, build: {} } as never)!.payload, false);
  });

  test("a phase is code or qa, and an artifact is a short plain relative name with a size", () => {
    assert.deepEqual(toWire("run-1", { type: "build_phase", idea: "a", phase: "qa" } as never), { kind: "venture.build_phase", payload: { runId: "run-1", idea: "a", phase: "qa" } });
    assert.equal(toWire("run-1", { type: "build_phase", idea: "a", phase: "sleeping" } as never), null);
    assert.equal(toWire("run-1", { type: "build_phase", idea: "../a", phase: "code" } as never), null);
    const ok = toWire("run-1", { type: "artifact", idea: "a", role: "qa", path: "QA_REVIEW.md", bytes: 12 } as never)!;
    assert.deepEqual(ok.payload, { runId: "run-1", idea: "a", role: "qa", path: "QA_REVIEW.md", bytes: 12 });
    assert.ok(toWire("run-1", { type: "artifact", idea: "a", role: "builder", path: "design-system/MASTER.md", bytes: 3 } as never));
    for (const path of ["../secret", "/etc/passwd", "a/b/c/d.md", "C:\\x", "a b.md", ""]) assert.equal(toWire("run-1", { type: "artifact", idea: "a", role: "qa", path, bytes: 1 } as never), null, path);
    assert.equal(toWire("run-1", { type: "artifact", idea: "a", role: "judge", path: "A.md", bytes: 1 } as never), null);
  });
});

describe("what goes to the phone about the plan, the funnel and the Build Judge", () => {
  test("a plan phase, planner and launch artifacts, and the Planner's own spend", () => {
    assert.deepEqual(toWire("run-1", { type: "build_phase", idea: "a", phase: "plan" } as never), { kind: "venture.build_phase", payload: { runId: "run-1", idea: "a", phase: "plan" } });
    assert.ok(toWire("run-1", { type: "artifact", idea: "a", role: "planner", path: "BUILD_SPEC.md", bytes: 4000 } as never));
    assert.ok(toWire("run-1", { type: "artifact", idea: "a", role: "launch", path: "LAUNCH_KIT.md", bytes: 900 } as never));
    assert.deepEqual(toWire("run-1", { type: "cost", discovery: 0, build: { a: 0.3 }, buildPlan: { a: 0.04, "../x": 1 } } as never)!.payload.buildPlan, { a: 0.04 });
    assert.deepEqual(listArtifacts(tmp()), []);
    assert.ok(BUILD_FILES.some((f) => f.path === "BUILD_SPEC.md" && f.role === "planner"));
  });

  test("the Build Judge's ruling carries what it found, clipped, and a round of the funnel is checked field by field", () => {
    const j = toWire("run-1", { type: "build_judged", idea: "a", ok: false, issues: 2, found: ["x".repeat(600), "second"] } as never)!;
    assert.equal(j.kind, "venture.build_judged");
    assert.equal((j.payload.found as string[])[0]!.length, 320);
    assert.equal(toWire("run-1", { type: "build_judged", idea: "../a", ok: true, issues: 0 } as never), null);
    const idea = { idea: "a", name: "Alpha", oneLiner: "o", audience: "au", pain: "p", model: "saas", feasibility: 8, willingnessToPay: 7, differentiation: 6, mean: 7, survived: true, reason: "kept" };
    const f = toWire("run-1", { type: "funnel", round: 1, bar: 7, posts: 12, proposed: 5, ideas: [idea, { ...idea, idea: "../bad" }, { ...idea, idea: "b", mean: 99 }] } as never)!;
    assert.equal(f.kind, "venture.funnel");
    assert.equal((f.payload.ideas as unknown[]).length, 1, "an idea with a bad slug or an impossible score is dropped, not sent");
    assert.equal(toWire("run-1", { type: "funnel", round: 1, bar: 7, posts: 1, proposed: 1 } as never), null);
  });

  test("a surviving idea's Inventor report goes to the phone as clipped text only; a dropped idea's never does", () => {
    const base = { idea: "a", name: "Alpha", oneLiner: "o", audience: "au", pain: "p", model: "saas", feasibility: 8, willingnessToPay: 7, differentiation: 6, mean: 7, reason: "kept" };
    const report = { pricing: "$49 one-time", mvp: "m".repeat(900), demo: "d", moat: "a key", buyer: "b", adjacent: "adj", scenario: "s", reach: "r", economics: "e", risks: "k", firstTest: "t", grounding: "direct, 2 verified quotes from 2 posts", quotes: ["q1", "q2", "q3", "q4"], alternatives: ["x"], costs: ["Pages (free): $0/mo at 10 users"], notes: ["weakest: pay"], domains: ["alpha.com free"], extra: "never sent" };
    const f = toWire("run-1", { type: "funnel", round: 1, bar: 7, posts: 3, proposed: 2, ideas: [{ ...base, survived: true, report }, { ...base, idea: "b", survived: false, report }] } as never)!;
    const [kept, dropped] = f.payload.ideas as { report?: Record<string, unknown> }[];
    assert.equal((kept!.report!.mvp as string).length, 600);
    assert.deepEqual(kept!.report!.quotes, ["q1", "q2", "q3"]);
    assert.ok(!("extra" in kept!.report!));
    assert.equal(kept!.report!.pricing, "$49 one-time");
    assert.equal(dropped!.report, undefined);
  });
});
