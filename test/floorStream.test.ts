/**
 * A venture build floor is drawn from the build's own events: they are turned into the events a phone already understands for a normal task, one stream for each build.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FloorStream, MAX_FLOOR_EVENT_BYTES } from "../src/venture/floorStream.js";
import { buildPrototype, prepareWorkspace } from "../src/venture/sandbox.js";
import { consoleLine } from "../src/venture/runner.js";
import { toWire } from "../src/venture/wire.js";

const roots: string[] = [];
const tmp = (): string => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "floorstream-"));
  roots.push(r);
  return r;
};
after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

const start = (agent: string, extra: Record<string, unknown> = {}) => ({ type: "agent.start", agent, models: ["m/x"], ...extra }) as never;
const end = (agent: string, extra: Record<string, unknown> = {}) => ({ type: "agent.end", agent, rounds: 1, outcome: "completed", tokensUsed: 1000, costUsd: 0.01, elapsedMs: 4000, ...extra }) as never;
const write = (agent: string, p: string, added: number, removed: number, created = false) => ({ type: "file.write", agent, path: p, created, added, removed, changeId: `c-${p}` }) as never;

describe("a build's events become the ones a phone already knows", () => {
  test("every worker hand-over, file, check and phase comes through, tagged with one task and each worker's own id", () => {
    const s = new FloorStream("alpha");
    const out = [
      ...s.feed({ type: "plan.ready", runId: "r", goal: "Build it", degraded: false, phases: [{ id: "p1", name: "Tokens", goal: "g" }] } as never),
      ...s.feed({ type: "phase.start", phaseId: "p1", name: "Tokens", goal: "g", index: 1, total: 1 } as never),
      ...s.feed(start("EDITOR")),
      ...s.feed(write("EDITOR", "css/tokens.css", 4, 0, true)),
      ...s.feed(end("EDITOR")),
      ...s.feed(start("QA")),
      ...s.feed({ type: "gate.result", tier: "static", gate: "compile", status: "pass", blocking: true, detail: "ok" } as never),
      ...s.feed(end("QA")),
      ...s.feed({ type: "verdict", passed: true, confidence: "high", blockingFailures: [], advisories: [] } as never),
      ...s.feed({ type: "phase.end", phaseId: "p1", name: "Tokens", passed: true, attempts: 1 } as never),
    ];
    assert.deepEqual(out.map((e) => e.kind), ["plan.ready", "phase.start", "worker.start", "file.changed", "worker.end", "worker.start", "gate.result", "worker.end", "verdict", "phase.end"]);
    assert.ok(out.every((e) => e.payload.taskId === "floor-alpha"), "one task for the floor");
    const [editorStart, , editorEnd, qaStart] = [out[2]!, out[3]!, out[4]!, out[5]!];
    assert.equal(editorStart.payload.workerId, "alpha-w1");
    assert.equal(out[3]!.payload.workerId, "alpha-w1", "the file belongs to the worker that wrote it");
    assert.equal(editorEnd.payload.workerId, "alpha-w1");
    assert.equal(qaStart.payload.workerId, "alpha-w2");
    assert.equal(out[3]!.payload.added, 4);
    assert.equal(out[3]!.payload.action, "created");
    assert.equal(out[2]!.payload.phaseId, "p1");
  });

  test("workers that overlap each end with their own id, and background checks are not workers", () => {
    const s = new FloorStream("alpha");
    const a = s.feed(start("REPAIR"));
    const b = s.feed(start("SECURITY"));
    const bg = s.feed(start("QA", { background: true }));
    const endSecurity = s.feed(end("SECURITY"));
    const endRepair = s.feed(end("REPAIR"));
    assert.deepEqual(bg, []);
    assert.equal(a[0]!.payload.workerId, "alpha-w1");
    assert.equal(b[0]!.payload.workerId, "alpha-w2");
    assert.equal(endSecurity[0]!.payload.workerId, "alpha-w2");
    assert.equal(endRepair[0]!.payload.workerId, "alpha-w1");
  });

  test("two builds at once keep their own streams: ids and tasks never mix", () => {
    const x = new FloorStream("alpha");
    const y = new FloorStream("beta");
    const outs = [x.feed(start("EDITOR")), y.feed(start("EDITOR")), x.feed(write("EDITOR", "a.js", 1, 0)), y.feed(write("EDITOR", "b.js", 2, 0)), x.feed(end("EDITOR")), y.feed(end("EDITOR"))].map((e) => e[0]!.payload);
    assert.deepEqual(outs.map((p) => p.taskId), ["floor-alpha", "floor-beta", "floor-alpha", "floor-beta", "floor-alpha", "floor-beta"]);
    assert.deepEqual(outs.map((p) => p.workerId), ["alpha-w1", "beta-w1", "alpha-w1", "beta-w1", "alpha-w1", "beta-w1"]);
  });

  test("the build's other events (model calls, tool calls, text) stay on the computer", () => {
    const s = new FloorStream("alpha");
    for (const e of [{ type: "log", level: "info", message: "hi" }, { type: "model.call", agent: "EDITOR", model: "m", usage: {} }, { type: "tool.call", agent: "EDITOR", tool: "x" }, { type: "run.start", runId: "r", repoRoot: "/x", command: "run" }]) {
      assert.deepEqual(s.feed(e as never), []);
    }
  });

  test("long text is cut and the event stays plain JSON", () => {
    const s = new FloorStream("alpha");
    const [e] = s.feed({ type: "gate.result", tier: "t", gate: "g", status: "fail", blocking: false, detail: "x".repeat(5000) } as never);
    assert.equal((e!.payload.detail as string).length, 1200);
    assert.ok(JSON.stringify(e!.payload).length < MAX_FLOOR_EVENT_BYTES);
  });
});

describe("what leaves the machine", () => {
  test("a floor event carries only a known kind, a real idea and a payload of sensible size", () => {
    const ok = toWire("run-1", { type: "floor_event", idea: "alpha", kind: "worker.start", payload: { workerId: "alpha-w1", agent: "EDITOR" } } as never)!;
    assert.deepEqual(ok, { kind: "venture.floor_event", payload: { runId: "run-1", idea: "alpha", event: { kind: "worker.start", payload: { workerId: "alpha-w1", agent: "EDITOR" } } } });
    assert.equal(toWire("run-1", { type: "floor_event", idea: "../a", kind: "worker.start", payload: {} } as never), null);
    assert.equal(toWire("run-1", { type: "floor_event", idea: "alpha", kind: "security.review", payload: {} } as never), null, "a kind the floors do not use");
    assert.equal(toWire("run-1", { type: "floor_event", idea: "alpha", kind: "gate.result", payload: { detail: "x".repeat(MAX_FLOOR_EVENT_BYTES + 10) } } as never), null);
    assert.equal(toWire("run-1", { type: "floor_event", idea: "alpha", kind: "gate.result", payload: [] } as never), null);
  });
});

describe("the build is run so that its events can be read", () => {
  const fakeChild = (dir: string, body: string): string => {
    const script = path.join(dir, "fake-harness.mjs");
    fs.writeFileSync(script, body);
    return script;
  };

  test("with a listener the build is run with --json, its event lines go to the listener, and its text still goes to the log", async () => {
    const dir = tmp();
    prepareWorkspace(dir, "# brief");
    const script = fakeChild(
      dir,
      `console.error("[EDITOR] ✎ patched a.css  +1 -0");
       console.log(JSON.stringify({ v: 1, seq: 1, ts: "x", type: "agent.start", agent: "EDITOR", models: ["m/x"] }));
       console.log("not an event: plain text");
       console.log('{"v":1 this is broken');
       console.log(JSON.stringify({ v: 1, seq: 2, ts: "x", type: "agent.end", agent: "EDITOR", rounds: 1, outcome: "completed" }));
       console.log("ARGS " + process.argv.slice(2).join(" "));`
    );
    const events: Record<string, unknown>[] = [];
    const lines: string[] = [];
    const r = await buildPrototype({ dir, task: "t", limitUsd: 2, shouldStop: () => undefined, onLine: (l) => lines.push(l), onEvent: (e) => events.push(e), entry: { args: [script] }, pollMs: 200 });
    assert.equal(r.ok, true);
    assert.deepEqual(events.map((e) => e.type), ["agent.start", "agent.end"]);
    assert.ok(lines.includes("[EDITOR] ✎ patched a.css  +1 -0"));
    assert.ok(lines.includes("not an event: plain text"));
    assert.ok(lines.some((l) => l.startsWith('{"v":1 this is broken')), "a broken line is text, not lost");
    assert.ok(lines.some((l) => l.startsWith("ARGS ") && l.includes("--json")));
    assert.ok(!lines.some((l) => l.includes('"type":"agent.start"')), "an event is not also text");
  });

  test("without a listener the build is run as before, without --json", async () => {
    const dir = tmp();
    prepareWorkspace(dir, "# brief");
    const script = fakeChild(dir, `console.log("ARGS " + process.argv.slice(2).join(" "));`);
    const lines: string[] = [];
    await buildPrototype({ dir, task: "t", limitUsd: 2, shouldStop: () => undefined, onLine: (l) => lines.push(l), entry: { args: [script] }, pollMs: 200 });
    assert.ok(lines.some((l) => l.startsWith("ARGS ") && !l.includes("--json")));
  });
});

describe("the desktop console", () => {
  test("shows a worker's edits, results and checks, and nothing of the progress frames or its narration", () => {
    const real = [
      "[EDITOR] ✎ patched css/tokens.css  +4 -0",
      "\u001b[32m[EDITOR] ✓ 11s · 102.9k tokens · $0.0075\u001b[0m",
      "[VERIFIER] Running verification for 1/6 Tokens (Attempt 1/11)...",
      "[QA ADVISORY] ? QA concern — The pinned look is not followed",
      "[PLANNER] Produced 6 phase(s).",
    ];
    assert.deepEqual(real.map(consoleLine), [
      "[EDITOR] ✎ patched css/tokens.css +4 -0",
      "[EDITOR] ✓ 11s · 102.9k tokens · $0.0075",
      "[VERIFIER] Running verification for 1/6 Tokens (Attempt 1/11)...",
      "[QA ADVISORY] ? QA concern — The pinned look is not followed",
      "[PLANNER] Produced 6 phase(s).",
    ]);
    for (const quiet of ["\u001b[K[API] Calling deepseek/x (EDITOR) — 3s elapsed", "[EDITOR] Scanned directory: . → 7 entries", "[EDITOR] Read 3 file(s): a, b, c", "### PHASE 1/6: Tokens", ""]) assert.equal(consoleLine(quiet), undefined, quiet);
    assert.equal(consoleLine("[EDITOR] ✎ patched " + "x".repeat(300))!.length, 150);
  });
});
