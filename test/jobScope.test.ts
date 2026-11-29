/**
 * The job tree (job → roadmap → unit → phase → worker) and the live snapshot stream:
 *   - JobTracker: one job per prompt, the Advisor follow-up rule, roadmap jobs waiting between units, and that no job is left
 *     running with nothing to close it;
 *   - historyDb: the jobs table, job ids on tasks and History rows, job totals, snapshot revisions, startup reconciliation;
 *   - RemoteSession: a structural event is followed by the task's snapshot (coalesced, revision-ordered).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JobTracker, jobTitle, type JobEvent } from "../src/jobScope.js";
import {
  appendHistoryEntryDb,
  listTasksDb,
  readTaskSnapshotDb,
  readJobTotalsDb,
  reconcileInterruptedJobsDb,
  getHistoryDb,
  normalizeRepoRoot,
  _resetHistoryDbForTesting,
} from "../src/remote/historyDb.js";
import { RemoteSession } from "../src/remote/client.js";
import { decodePairing, open, type Envelope } from "../src/remote/protocol.js";

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

before(async () => {
  const dbDir = await makeTempDir("yimpim-jobscope-db-");
  _resetHistoryDbForTesting(path.join(dbDir, "jobs.db"));
});

after(async () => {
  _resetHistoryDbForTesting(undefined);
  await Promise.all(tempDirs.map((d) => fs.rm(d, { recursive: true, force: true })));
});

function ids(): () => string {
  let n = 0;
  return () => `job-${++n}`;
}
const kinds = (evts: JobEvent[]) => evts.map((e) => `${e.kind}:${e.payload.state ?? ""}`);

describe("JobTracker — one job per prompt", () => {
  test("a prompt starts a job; back at the idle prompt it ends the way its last task did", () => {
    const jobs = new JobTracker(ids(), () => "t");
    assert.deepEqual(kinds(jobs.begin("Build the portfolio\nwith details")), ["job.start:"]);
    assert.equal(jobs.jobId, "job-1");
    assert.equal(jobs.running, true);
    jobs.noteTaskEnded("failed");
    const end = jobs.settle({ roadmapPending: false }, { tokensUsed: 10 });
    assert.deepEqual(kinds(end), ["job.end:failed"]);
    assert.equal(end[0].payload.tokensUsed, 10);
    assert.deepEqual(jobs.settle({ roadmapPending: false }), [], "settling twice ends nothing twice");
  });

  test("the prompt right after an Advisor answer joins that answer's job (it resumes)", () => {
    const jobs = new JobTracker(ids(), () => "t");
    jobs.begin("How does auth work?");
    jobs.markAdvisorAnswered();
    jobs.noteTaskEnded("done");
    assert.deepEqual(kinds(jobs.settle({ roadmapPending: false })), ["job.end:done"]);
    const next = jobs.begin("Do what you suggested");
    assert.deepEqual(kinds(next), ["job.state:running"]);
    assert.equal(next[0].payload.resumed, true);
    assert.equal(jobs.jobId, "job-1", "same job");
    // ...but only the very next prompt: the one after that is a new job.
    jobs.settle({ roadmapPending: false });
    assert.deepEqual(kinds(jobs.begin("Something else")), ["job.start:"]);
    assert.equal(jobs.jobId, "job-2");
  });

  test("a roadmap job waits between units, resumes for the next one, and is not ended by settling", () => {
    const jobs = new JobTracker(ids(), () => "t");
    jobs.begin("Build a whole app");
    jobs.attachRoadmap("rm-1");
    jobs.noteTaskEnded("done");
    assert.deepEqual(kinds(jobs.settle({ roadmapPending: true })), ["job.state:waiting"]);
    assert.equal(jobs.state, "waiting");
    assert.deepEqual(kinds(jobs.resume("job-1", "Build a whole app", "next roadmap unit")), ["job.state:running"]);
    assert.deepEqual(kinds(jobs.resume("job-1", "Build a whole app")), [], "already running: nothing to say");
    // The last unit is done: the roadmap is no longer pending, so the job ends.
    assert.deepEqual(kinds(jobs.settle({ roadmapPending: false })), ["job.end:done"]);
  });

  test("a job still running when another becomes current is ended first, never left open", () => {
    const totals = { tokensUsed: 5, costUsd: 0.01, taskCount: 1 };
    const jobs = new JobTracker(ids(), () => "t", () => totals);
    jobs.begin("continue");
    // The prompt only handed off to the roadmap's job (a unit runs under it).
    const evts = jobs.resume("job-roadmap", "Build a whole app", "next roadmap unit");
    assert.deepEqual(kinds(evts), ["job.end:done", "job.state:running"]);
    assert.equal(evts[0].payload.jobId, "job-1");
    assert.equal(evts[0].payload.tokensUsed, 5, "totals come from the History store");
    assert.equal(jobs.jobId, "job-roadmap");
  });

  test("ensure starts a job only when none is running; end can name a waiting job that is not current", () => {
    const jobs = new JobTracker(ids(), () => "t");
    assert.deepEqual(kinds(jobs.ensure("/design a logo")), ["job.start:"]);
    assert.deepEqual(jobs.ensure("again"), []);
    const evts = jobs.end("aborted", undefined, "job-old-roadmap");
    assert.deepEqual(kinds(evts), ["job.end:aborted"]);
    assert.equal(evts[0].payload.jobId, "job-old-roadmap");
    assert.equal(jobs.running, true, "the current job is untouched");
  });

  test("jobTitle is the first non-empty line, capped", () => {
    assert.equal(jobTitle("\n  Build it  \nmore"), "Build it");
    assert.equal(jobTitle("x".repeat(500)).length, 200);
  });
});

describe("historyDb — jobs, job ids, totals and snapshot revisions", () => {
  test("job events keep the jobs table; tasks carry their job into History rows and snapshots", async () => {
    const repo = await makeTempDir("yimpim-jobscope-repo-");
    const at = (s: number) => new Date(Date.UTC(2026, 10, 28, 12, 0, s)).toISOString();
    appendHistoryEntryDb(repo, "job.start", { jobId: "job-A", prompt: "Build the portfolio\nwith details", startedAt: at(0) }, at(0), "demo", 1000);
    appendHistoryEntryDb(repo, "task.start", { taskId: "t1", prompt: "Plan roadmap: x", jobId: "job-A" }, at(1), "demo", 1000);
    const first = appendHistoryEntryDb(repo, "worker.start", { taskId: "t1", workerId: "w1", agent: "ROADMAP_PLANNER", stage: "intake" }, at(2), "demo", 1000);
    const mid = readTaskSnapshotDb(repo, "t1");
    assert.equal(mid?.jobId, "job-A");
    assert.equal(mid?.rev, first, "rev is the newest event folded in");
    const last = appendHistoryEntryDb(repo, "worker.end", { taskId: "t1", workerId: "w1", agent: "ROADMAP_PLANNER", outcome: "completed", tokensUsed: 700 }, at(3), "demo", 1000);
    appendHistoryEntryDb(repo, "task.end", { taskId: "t1", state: "done", tokensUsed: 700, costUsd: 0.02, jobId: "job-A" }, at(4), "demo", 1000);
    appendHistoryEntryDb(repo, "task.start", { taskId: "t2", prompt: "Unit 1", jobId: "job-A", roadmapId: "rm", roadmapUnitId: "u1" }, at(5), "demo", 1000);
    appendHistoryEntryDb(repo, "task.end", { taskId: "t2", state: "done", tokensUsed: 300, costUsd: 0.01, jobId: "job-A" }, at(6), "demo", 1000);

    const snap = readTaskSnapshotDb(repo, "t1");
    assert.ok((snap?.rev ?? 0) > last, "the snapshot's revision only grows");

    const totals = readJobTotalsDb(repo, "job-A");
    assert.equal(totals.tokensUsed, 1000);
    assert.equal(totals.taskCount, 2);
    assert.ok(Math.abs((totals.costUsd ?? 0) - 0.03) < 1e-9);

    appendHistoryEntryDb(repo, "job.state", { jobId: "job-A", state: "waiting" }, at(7), "demo", 1000);
    let rows = listTasksDb(repo, 10).entries;
    assert.ok(rows.every((r) => r.jobId === "job-A"));
    assert.equal(rows[0].jobPrompt, "Build the portfolio", "the job's first line");
    assert.equal(rows[0].jobState, "waiting");

    appendHistoryEntryDb(repo, "job.end", { jobId: "job-A", state: "done", tokensUsed: 1000 }, at(8), "demo", 1000);
    rows = listTasksDb(repo, 10).entries;
    assert.equal(rows[0].jobState, "done");
  });

  test("a task recorded before jobs existed has no job (History treats it as its own job)", async () => {
    const repo = await makeTempDir("yimpim-jobscope-legacy-");
    appendHistoryEntryDb(repo, "task.start", { taskId: "old", prompt: "Old task" }, "2026-01-01T00:00:00.000Z", "demo", 1000);
    const [row] = listTasksDb(repo, 10).entries;
    assert.equal(row.jobId, undefined);
    assert.equal(readTaskSnapshotDb(repo, "old")?.jobId, undefined);
  });

  test("at startup a job a previous process left running waits (its roadmap has units left) or is aborted", async () => {
    const repo = await makeTempDir("yimpim-jobscope-reconcile-");
    const at = "2026-01-01T00:00:00.000Z";
    appendHistoryEntryDb(repo, "job.start", { jobId: "job-roadmap", prompt: "Big", startedAt: at }, at, "demo", 1000);
    appendHistoryEntryDb(repo, "job.start", { jobId: "job-other", prompt: "Small", startedAt: at }, at, "demo", 1000);
    assert.equal(reconcileInterruptedJobsDb(repo, "job-roadmap"), 2);
    const norm = normalizeRepoRoot(repo);
    const states = getHistoryDb()
      .prepare("SELECT job_id, state FROM jobs WHERE repo_root = ? ORDER BY job_id")
      .all(norm) as Array<{ job_id: string; state: string }>;
    assert.deepEqual(states.map((s) => ({ job_id: s.job_id, state: s.state })), [
      { job_id: "job-other", state: "aborted" },
      { job_id: "job-roadmap", state: "waiting" },
    ]);
  });
});

describe("RemoteSession — the task's snapshot follows its structural events", () => {
  test("worker.start is followed by a task.snapshot carrying the new worker and a revision", async () => {
    const repoRoot = await makeTempDir("yimpim-jobscope-live-");
    const originalFetch = globalThis.fetch;
    let envelopes: Envelope[] = [];
    (globalThis as any).fetch = (async (url: string, init: any) => {
      const u = String(url);
      if (u.endsWith("/v1/register")) return new Response(JSON.stringify({ sessionId: "s_job", agentToken: "at_job" }), { status: 200 });
      if (u.endsWith("/v1/events") && init?.body) {
        const parsed = JSON.parse(init.body);
        if (Array.isArray(parsed.events)) envelopes = envelopes.concat(parsed.events);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    try {
      const session = new RemoteSession({ brokerUrl: "https://broker.example.invalid", allowAnswer: true, redactLogs: false, repoRoot });
      const pairingUrl = await session.start("run1", "repo", {
        onAbort: () => {}, onAnswer: () => {}, onAttach: () => {}, onMessage: () => {}, onFetchDiff: () => {},
        onGetModelConfig: () => {}, onListModels: () => {}, onSetModel: () => {},
      } as any);
      const key = Buffer.from(decodePairing(pairingUrl.split("#")[1]).key, "base64url");
      session.push("task.start", { taskId: "live-1", runId: "run1", prompt: "Plan roadmap: x", attachments: [], jobId: "job-L" });
      session.push("worker.start", { taskId: "live-1", workerId: "w-r", agent: "ROADMAP_PLANNER", stage: "intake" });
      session.push("worker.start", { taskId: "live-1", workerId: "w-s", agent: "SECURITY", stage: "planning" });
      await new Promise((r) => setTimeout(r, 400));
      await session.stop("test done");
      const decoded = envelopes.map((env) => open<any>(key, env));
      const order = decoded.map((e) => e.kind).filter((k) => k === "task.start" || k === "worker.start" || k === "task.snapshot");
      // task.start goes out with its snapshot at once; the two worker starts are coalesced into ONE later snapshot.
      assert.deepEqual(order, ["task.start", "task.snapshot", "worker.start", "worker.start", "task.snapshot"]);
      const snaps = decoded.filter((e) => e.kind === "task.snapshot").map((e) => e.snapshot);
      assert.equal(snaps[1].jobId, "job-L");
      assert.ok(snaps[1].rev > snaps[0].rev, "revisions grow");
      const runs = snaps[1].phases.flatMap((p: any) => p.runs.map((r: any) => r.agent));
      assert.deepEqual(runs.sort(), ["ROADMAP_PLANNER", "SECURITY"], "the snapshot names every worker that started");
    } finally {
      (globalThis as any).fetch = originalFetch;
    }
  });
});
