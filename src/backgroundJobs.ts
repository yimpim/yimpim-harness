/**
 * Background jobs: a command that takes longer than one call can wait (a heavy build, a render, a local model run, a server the next steps talk to) is started, left running, and
 * looked at from time to time, so one slow command never blocks the agent or is mistaken for a stuck watcher.
 *
 * The job's output goes straight to a log file (the child is given the file, not a pipe), so nothing is buffered here, a long log costs no memory, and the log is still there if the
 * harness stops. A poll returns the state and the end of the log. Every job is ended with its whole process tree when it is stopped, when it passes its longest allowed time, and
 * when the harness exits, so nothing is left running after the run that started it.
 *
 * Nothing here knows what a job is for. Whether a command may run at all is decided before it gets here (commandPolicy.ts and the approval prompt).
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { killProcessTree, processAlive } from "./commandPolicy.js";

/** How many bytes of the end of a log a poll reads: enough for many lines, bounded however long the log is. */
const TAIL_BYTES = 64 * 1024;
/** The longest a single poll may wait for the job to finish. */
export const MAX_POLL_WAIT_MS = 60_000;

export interface JobStart {
  bin: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** A short description for the job list and the poll result. */
  label: string;
}

export interface JobState {
  id: string;
  label: string;
  pid: number | undefined;
  running: boolean;
  /** The exit code once it has ended (undefined while running, or when it was ended by a signal). */
  exitCode?: number | string;
  /** Why it ended other than by itself: stopped by the agent, passed its longest time, or the harness exiting. */
  endedBy?: "stopped" | "time" | "exit";
  elapsedMs: number;
  logPath: string;
  logBytes: number;
  /** The last lines of the log. */
  tail: string;
  /** True when a process of the job could not be confirmed gone after it was stopped (the one orphan case on Windows). */
  maybeOrphaned?: boolean;
}

interface Job {
  id: string;
  label: string;
  child: ChildProcess;
  startedAt: number;
  endedAt?: number;
  exitCode?: number | string;
  endedBy?: JobState["endedBy"];
  logPath: string;
  timer?: NodeJS.Timeout;
  maybeOrphaned?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Every manager that has jobs, so the one 'exit' handler can end them all. */
const managers = new Set<BackgroundJobs>();
let exitHookInstalled = false;
function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on("exit", () => {
    for (const m of managers) m.stopAll("exit");
  });
}

export class BackgroundJobs {
  private readonly jobs = new Map<string, Job>();
  private counter = 0;

  constructor(
    private readonly opts: {
      /** Where logs are kept (created on first use). */
      dir: string;
      /** How many may run at once. */
      maxConcurrent?: number;
      /** The longest any job may run before it is ended, in milliseconds. */
      maxRuntimeMs: number;
    }
  ) {
    managers.add(this);
    installExitHook();
  }

  private running(): Job[] {
    return [...this.jobs.values()].filter((j) => j.endedAt === undefined);
  }

  /** Starts a job. Refused (with the reason) when too many are already running or it cannot be started. */
  start(req: JobStart): { ok: true; id: string } | { ok: false; reason: string } {
    const max = this.opts.maxConcurrent ?? 3;
    if (this.running().length >= max) {
      return { ok: false, reason: `${max} background jobs are already running. Wait for one to finish (poll_job) or stop one (stop_job) first.` };
    }
    fs.mkdirSync(this.opts.dir, { recursive: true });
    const id = `job_${Date.now().toString(36)}_${++this.counter}`;
    const logPath = path.join(this.opts.dir, `${id}.log`);
    let fd: number;
    try {
      fd = fs.openSync(logPath, "a");
    } catch (e) {
      return { ok: false, reason: `could not create the job's log file: ${(e as Error).message}` };
    }
    const win = process.platform === "win32";
    let child: ChildProcess;
    try {
      child = spawn(req.bin, req.args, {
        cwd: req.cwd,
        env: req.env,
        windowsHide: true,
        // Own process group on POSIX so the whole tree can be signalled; Windows walks the tree by parent instead (killProcessTree).
        detached: !win,
        stdio: ["ignore", fd, fd],
      });
    } catch (e) {
      fs.closeSync(fd);
      return { ok: false, reason: `could not start: ${(e as Error).message}` };
    }
    fs.closeSync(fd);
    const job: Job = { id, label: req.label, child, startedAt: Date.now(), logPath };
    this.jobs.set(id, job);
    child.on("error", (e: NodeJS.ErrnoException) => {
      try {
        fs.appendFileSync(logPath, `\n[could not run: ${e.message}]\n`);
      } catch {
        /* the log is a courtesy */
      }
      this.markEnded(job, e.code ?? "ERROR");
    });
    child.on("exit", (code, signal) => this.markEnded(job, code ?? signal ?? "KILLED"));
    job.timer = setTimeout(() => this.end(job, "time"), this.opts.maxRuntimeMs);
    job.timer.unref?.();
    return { ok: true, id };
  }

  private markEnded(job: Job, code: number | string): void {
    if (job.endedAt !== undefined) return;
    job.endedAt = Date.now();
    job.exitCode = code;
    if (job.timer) clearTimeout(job.timer);
  }

  /** Ends the job and its whole process tree, and checks that the process is gone. */
  private end(job: Job, by: NonNullable<Job["endedBy"]>): void {
    if (job.endedAt !== undefined) return;
    job.endedBy = by;
    killProcessTree(job.child);
    // The 'exit' event arrives later (and never from inside a process 'exit' handler), so the job is marked ended here.
    this.markEnded(job, "KILLED");
    // A process that is still there after the tree was ended is reported, not hidden. Checked on Windows only: there taskkill has finished by now, whereas a POSIX
    // process that was just signalled is still listed until it has been reaped, which would be a false alarm.
    if (process.platform === "win32" && processAlive(job.child.pid)) job.maybeOrphaned = true;
  }

  private tailOf(logPath: string, lines: number): { tail: string; bytes: number } {
    try {
      const size = fs.statSync(logPath).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const fd = fs.openSync(logPath, "r");
      try {
        const buf = Buffer.alloc(size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        const all = buf.toString("utf8").split(/\r?\n/);
        if (start > 0) all.shift(); // the first line is cut off
        return { tail: all.slice(-Math.max(1, lines)).join("\n").trim(), bytes: size };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return { tail: "", bytes: 0 };
    }
  }

  private stateOf(job: Job, tailLines: number): JobState {
    const { tail, bytes } = this.tailOf(job.logPath, tailLines);
    const running = job.endedAt === undefined;
    return {
      id: job.id,
      label: job.label,
      pid: job.child.pid,
      running,
      ...(running ? {} : { exitCode: job.exitCode }),
      ...(job.endedBy ? { endedBy: job.endedBy } : {}),
      elapsedMs: (job.endedAt ?? Date.now()) - job.startedAt,
      logPath: job.logPath,
      logBytes: bytes,
      tail,
      ...(job.maybeOrphaned ? { maybeOrphaned: true } : {}),
    };
  }

  /** The state of a job and the end of its log, waiting up to `waitMs` (at most a minute) for it to finish first. */
  async poll(id: string, opts: { waitMs?: number; tailLines?: number } = {}): Promise<JobState | undefined> {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    const deadline = Date.now() + Math.min(Math.max(0, opts.waitMs ?? 0), MAX_POLL_WAIT_MS);
    while (job.endedAt === undefined && Date.now() < deadline) await sleep(Math.min(500, Math.max(0, deadline - Date.now())));
    return this.stateOf(job, opts.tailLines ?? 40);
  }

  /** Stops a job (its whole process tree). Stopping one that has already ended just reports it. */
  stop(id: string): JobState | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    this.end(job, "stopped");
    return this.stateOf(job, 20);
  }

  /** Ends every running job; synchronous, so it works from a process 'exit' handler. */
  stopAll(by: NonNullable<Job["endedBy"]> = "stopped"): void {
    for (const job of this.running()) this.end(job, by);
  }

  list(): JobState[] {
    return [...this.jobs.values()].map((j) => this.stateOf(j, 0));
  }
}
