/**
 * Background jobs: started, polled, stopped, ended with their whole process tree, and ended when time runs out. The processes here are plain node scripts; nothing is installed or fetched.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BackgroundJobs } from "../src/backgroundJobs.js";
import { processAlive } from "../src/commandPolicy.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-jobs-"));
const node = process.execPath;
const mk = (dir: string, maxRuntimeMs = 60_000, maxConcurrent?: number): BackgroundJobs => new BackgroundJobs({ dir, maxRuntimeMs, ...(maxConcurrent ? { maxConcurrent } : {}) });
const start = (jobs: BackgroundJobs, code: string, label = "test job"): string => {
  const r = jobs.start({ bin: node, args: ["-e", code], cwd: os.tmpdir(), env: process.env, label });
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.ok ? r.id : "";
};

describe("background jobs", () => {
  test("a job that finishes reports its exit code and the end of its log", async () => {
    const jobs = mk(tmp());
    const id = start(jobs, "console.log('line one'); console.log('line two'); process.exit(3)");
    const s = await jobs.poll(id, { waitMs: 10_000 });
    assert.equal(s?.running, false);
    assert.equal(s?.exitCode, 3);
    assert.match(s?.tail ?? "", /line one\s+line two/);
    jobs.stopAll();
  });

  test("polling a running job returns at once with its state and what it has printed so far", async () => {
    const jobs = mk(tmp());
    const id = start(jobs, "console.log('started'); setInterval(() => {}, 1000)");
    await sleep(600);
    const s = await jobs.poll(id);
    assert.equal(s?.running, true);
    assert.match(s?.tail ?? "", /started/);
    jobs.stopAll();
  });

  test("an unknown job id is reported as unknown", async () => {
    const jobs = mk(tmp());
    assert.equal(await jobs.poll("nope"), undefined);
    assert.equal(jobs.stop("nope"), undefined);
  });

  test("only so many run at once, and a finished one makes room", async () => {
    const jobs = mk(tmp(), 60_000, 1);
    const a = start(jobs, "setInterval(() => {}, 1000)");
    const second = jobs.start({ bin: node, args: ["-e", "1"], cwd: os.tmpdir(), env: process.env, label: "second" });
    assert.equal(second.ok, false);
    jobs.stop(a);
    const third = jobs.start({ bin: node, args: ["-e", "1"], cwd: os.tmpdir(), env: process.env, label: "third" });
    assert.equal(third.ok, true);
    jobs.stopAll();
  });

  test("stopping a job ends its whole process tree, the child it started included, and leaves no orphan", async () => {
    const dir = tmp();
    const jobs = mk(dir);
    // the job starts a child of its own, prints the child's id, and both run until ended
    const id = start(
      jobs,
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });" +
        "console.log('CHILD ' + c.pid); setInterval(() => {}, 1000)"
    );
    let childPid = 0;
    for (let i = 0; i < 40 && !childPid; i++) {
      await sleep(250);
      const m = /CHILD (\d+)/.exec((await jobs.poll(id))?.tail ?? "");
      if (m) childPid = Number(m[1]);
    }
    assert.ok(childPid > 0, "the job reported its child");
    const parentPid = (await jobs.poll(id))?.pid;
    assert.equal(processAlive(parentPid), true);
    assert.equal(processAlive(childPid), true);
    const stopped = jobs.stop(id);
    assert.equal(stopped?.running, false);
    assert.equal(stopped?.endedBy, "stopped");
    assert.notEqual(stopped?.maybeOrphaned, true);
    await sleep(1200);
    assert.equal(processAlive(parentPid), false, "the job's own process is gone");
    assert.equal(processAlive(childPid), false, "the process the job started is gone too");
  });

  test("a job that runs past its longest allowed time is ended", async () => {
    const jobs = mk(tmp(), 700);
    const id = start(jobs, "setInterval(() => {}, 1000)");
    await sleep(1800);
    const s = await jobs.poll(id);
    assert.equal(s?.running, false);
    assert.equal(s?.endedBy, "time");
    jobs.stopAll();
  });

  test("a program that cannot start is a failed job with the reason in its log, not a crash", async () => {
    const jobs = mk(tmp());
    const r = jobs.start({ bin: path.join(os.tmpdir(), "definitely-not-a-program-xyz"), args: [], cwd: os.tmpdir(), env: process.env, label: "missing" });
    if (r.ok) {
      const s = await jobs.poll(r.id, { waitMs: 5000 });
      assert.equal(s?.running, false);
      assert.match(s?.tail ?? "", /could not run/);
    }
    jobs.stopAll();
  });
});
