/**
 * The JOB: the level above a task. One user prompt is one job, and everything it sets going belongs to it — the intake personas
 * (the router, Existence, the Designer's intake, an Advisor answer), the single task's phases, a whole roadmap and every unit of
 * it, and the follow-up tasks a plan queues. See protocol.ts's JobState for the wire contract.
 *
 * This tracker decides only the job's lifecycle and returns the events that say so; the caller pushes them. It keeps one
 * CURRENT job (the one work is happening for, or the one that just finished). A roadmap job that is waiting between units is
 * not forgotten when another prompt arrives: its id lives in roadmap.json, and `resume` brings it back when its next unit runs.
 *
 *   begin            a prompt arrives: a new job, or the Advisor answer's job when the prompt directly follows one
 *   resume           a roadmap unit (or a joined follow-up) continues an existing job: job.state running
 *   settle           the desktop is back at its idle prompt: a roadmap job with units left waits, anything else ends
 *   end              a job ends explicitly (its roadmap was finished or thrown away)
 */
import type { JobState } from "./remote/protocol.js";

export type TaskEndState = "done" | "failed" | "aborted";

export interface JobTotals {
  tokensUsed?: number;
  costUsd?: number;
  taskCount?: number;
}

export interface JobEvent {
  kind: "job.start" | "job.state" | "job.end";
  payload: Record<string, unknown>;
}

interface JobRecord {
  jobId: string;
  prompt: string;
  state: JobState;
  startedAt: string;
  roadmapId: string | null;
  /** How the job's most recent task ended; the job ends the same way unless a roadmap decides it. */
  lastTaskState: TaskEndState | null;
}

/** First line, trimmed and capped: a job's short title. */
export function jobTitle(prompt: string): string {
  const line = prompt.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? prompt.trim();
  return line.slice(0, 200);
}

export class JobTracker {
  private job: JobRecord | null = null;
  /** The job whose last turn was an Advisor answer: the very next prompt joins it. */
  private followUpJobId: string | null = null;

  constructor(
    private readonly mintId: () => string = () => `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    private readonly now: () => string = () => new Date().toISOString(),
    /** A job's totals across all of its tasks (the History store), carried on job.end. */
    private readonly totalsOf: (jobId: string) => JobTotals | undefined = () => undefined
  ) {}

  /**
   * Before another job becomes current: one still running ends now, the way its last task did (a prompt that only handed off to
   * a roadmap, say). Never leaves a job open with nothing left to close it.
   */
  private endRunningOtherThan(nextJobId: string | null): JobEvent[] {
    const job = this.job;
    if (!job || job.state !== "running" || job.jobId === nextJobId) return [];
    return this.end(job.lastTaskState ?? "done");
  }

  /** The current job's id (running, waiting, or just ended), or null before the first one. */
  get jobId(): string | null {
    return this.job?.jobId ?? null;
  }

  get state(): JobState | null {
    return this.job?.state ?? null;
  }

  get roadmapId(): string | null {
    return this.job?.roadmapId ?? null;
  }

  /** True while work for the current job is going on (not waiting, not ended). */
  get running(): boolean {
    return this.job?.state === "running";
  }

  /**
   * A user prompt arrived. It joins the Advisor answer's job when it directly follows one (the job resumes); otherwise it is a
   * new job. Any job still marked running is settled by the caller first (see `settle`) — this never ends one silently.
   */
  begin(prompt: string): JobEvent[] {
    const followUp = this.followUpJobId;
    this.followUpJobId = null;
    if (followUp && this.job?.jobId === followUp) {
      return this.resume(followUp, prompt, "follow-up to the Advisor's answer");
    }
    const closed = this.endRunningOtherThan(null);
    const job: JobRecord = { jobId: this.mintId(), prompt: jobTitle(prompt), state: "running", startedAt: this.now(), roadmapId: null, lastTaskState: null };
    this.job = job;
    return [...closed, { kind: "job.start", payload: { jobId: job.jobId, prompt: job.prompt, startedAt: job.startedAt } }];
  }

  /** Start a job only when none is running (a command such as /design typed at the idle prompt is its own job). */
  ensure(prompt: string): JobEvent[] {
    return this.running ? [] : this.begin(prompt);
  }

  /**
   * Continue an existing job: a roadmap's next unit, or a follow-up prompt. It becomes the current job and is running again.
   * A job this process never saw (a roadmap planned before a restart) is taken up under its own id.
   */
  resume(jobId: string, prompt: string, reason?: string): JobEvent[] {
    const closed = this.endRunningOtherThan(jobId);
    if (this.job?.jobId === jobId) {
      if (this.job.state === "running") return closed;
      this.job.state = "running";
    } else {
      this.job = { jobId, prompt: jobTitle(prompt), state: "running", startedAt: this.now(), roadmapId: null, lastTaskState: null };
    }
    return [...closed, { kind: "job.state", payload: { jobId, state: "running", resumed: true, ...(reason ? { reason } : {}) } }];
  }

  /** The current job planned (or runs a unit of) this roadmap: it is not finished until the roadmap is. */
  attachRoadmap(roadmapId: string | null): void {
    if (this.job) this.job.roadmapId = roadmapId;
  }

  /** A task of the current job ended. */
  noteTaskEnded(state: TaskEndState): void {
    if (this.job) this.job.lastTaskState = state;
  }

  /** This turn ended on an Advisor answer: the next prompt continues this job. */
  markAdvisorAnswered(): void {
    if (this.job) this.followUpJobId = this.job.jobId;
  }

  /**
   * Back at the idle prompt with nothing queued. A roadmap job with units still to build waits (it is not done); every other
   * running job ends the way its last task did. Returns nothing when there is no running job.
   */
  settle(opts: { roadmapPending: boolean }, totals?: JobTotals): JobEvent[] {
    const job = this.job;
    if (!job || job.state !== "running") return [];
    if (opts.roadmapPending && job.roadmapId) {
      job.state = "waiting";
      return [{ kind: "job.state", payload: { jobId: job.jobId, state: "waiting", reason: "roadmap has units left" } }];
    }
    return this.end(job.lastTaskState ?? "done", totals);
  }

  /** End the current job (or the named one, e.g. a waiting roadmap job whose roadmap was thrown away). */
  end(state: TaskEndState, totals?: JobTotals, jobId?: string): JobEvent[] {
    const id = jobId ?? this.job?.jobId;
    if (!id) return [];
    totals ??= this.totalsOf(id);
    if (this.job?.jobId === id) {
      if (this.job.state === "done" || this.job.state === "failed" || this.job.state === "aborted") return [];
      this.job.state = state;
    }
    if (this.followUpJobId === id && state !== "done") this.followUpJobId = null;
    const payload: Record<string, unknown> = { jobId: id, state };
    if (typeof totals?.tokensUsed === "number") payload.tokensUsed = totals.tokensUsed;
    if (typeof totals?.costUsd === "number") payload.costUsd = totals.costUsd;
    if (typeof totals?.taskCount === "number") payload.taskCount = totals.taskCount;
    return [{ kind: "job.end", payload }];
  }
}
