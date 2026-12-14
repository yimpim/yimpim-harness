/**
 * Unified Task / Roadmap / Phase scope controller (`src/taskScope.ts`).
 *
 * Centralizes the 4-field coordinate envelope `{ taskId, roadmapId, roadmapUnitId, phaseId }`
 * so every execution unit (roadmap planning, roadmap modification, standalone
 * jobs like /design and /pentest, and main build / roadmap-unit tasks) shares
 * one lifecycle contract:
 *  - one `taskId` per execution unit (never colliding `phase-1` across units),
 *  - atomic `task.start` + `updateStatus(running)` on open,
 *  - clean `task.end` on close,
 *  - zero `taskId: ""` leaks during intake, planning, cleanup, or post-build polish.
 */

export type WorkerStage =
  | "intake"
  | "pre_plan"
  | "planning"
  | "execution"
  | "replan"
  | "polish"
  | "cleanup"
  | "background_helper";

export interface TaskCoordinates {
  jobId: string | null;
  taskId: string | null;
  roadmapId: string | null;
  roadmapUnitId: string | null;
  phaseId: string | null;
}

export interface OpenTaskScopeOptions {
  taskId?: string;
  roadmapId?: string | null;
  roadmapUnitId?: string | null;
  /** The job this task belongs to (see jobScope.ts). */
  jobId?: string | null;
}

export class TaskScopeController {
  private _taskId: string | null = null;
  private _lastTaskId = "";
  private _running = false;
  private _roadmapId: string | null = null;
  private _roadmapUnitId: string | null = null;
  private _phaseId: string | null = null;
  private _jobId: string | null = null;

  get running(): boolean {
    return this._running;
  }

  /** Active taskId while running, or the just-finished taskId while idle (wire back-compat). */
  get currentTaskId(): string {
    return this._taskId ?? this._lastTaskId;
  }

  get activeTaskId(): string | null {
    return this._running ? this._taskId : null;
  }

  get roadmapId(): string | null {
    return this._roadmapId;
  }

  get roadmapUnitId(): string | null {
    return this._roadmapUnitId;
  }

  get phaseId(): string | null {
    return this._phaseId;
  }

  /** The job the open (or last) task belongs to. Kept after close, like currentTaskId, for the idle-time wire. */
  get jobId(): string | null {
    return this._jobId;
  }

  coordinates(): TaskCoordinates {
    return {
      jobId: this._jobId,
      taskId: this._running ? this._taskId : null,
      roadmapId: this._roadmapId,
      roadmapUnitId: this._roadmapUnitId,
      phaseId: this._phaseId,
    };
  }

  open(opts: OpenTaskScopeOptions = {}): string {
    const id = opts.taskId ?? `task-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._taskId = id;
    this._lastTaskId = id;
    this._running = true;
    this._roadmapId = opts.roadmapId ?? null;
    this._roadmapUnitId = opts.roadmapUnitId ?? null;
    this._phaseId = null;
    this._jobId = opts.jobId ?? null;
    return id;
  }

  setRoadmap(roadmapId: string | null, roadmapUnitId?: string | null): void {
    this._roadmapId = roadmapId;
    if (roadmapUnitId !== undefined) {
      this._roadmapUnitId = roadmapUnitId;
    }
  }

  setPhase(phaseId: string | null): void {
    this._phaseId = phaseId;
  }

  close(): string | null {
    const closedId = this._taskId;
    this._running = false;
    this._phaseId = null;
    this._roadmapId = null;
    this._roadmapUnitId = null;
    return closedId;
  }
}

/**
 * How a task that holds a prompt's work ends. Work nested inside it (roadmap planning, /design, ...) reports success or failure
 * to the task that holds it, and a Stop outranks both: a stopped or failed request must never be recorded as done.
 */
export function taskEndState(
  requested: "done" | "failed" | "aborted",
  outcome: { stopped: boolean; workFailed: boolean }
): "done" | "failed" | "aborted" {
  if (requested === "aborted" || outcome.stopped) return "aborted";
  return requested === "failed" || outcome.workFailed ? "failed" : "done";
}

export function isPrePlanStage(stage: unknown): boolean {
  return stage === "planning" || stage === "intake" || stage === "pre_plan";
}
