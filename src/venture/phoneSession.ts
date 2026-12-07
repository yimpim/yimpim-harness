/**
 * The venture side of a live session that has a phone paired: it takes what the phone asks for (a run, a task on an idea, a rename, a cancel),
 * keeps what has to wait in a queue of its own while a task is running, runs it when the session is idle again, and tells the phone where each
 * thing stands. The session's own prompt stays blocked while any of it runs, exactly as for any other task.
 */
import fs from "node:fs";
import path from "node:path";
import type { RemoteHandlers } from "../remote/client.js";
import type { PushKind } from "../remote/protocol.js";
import { runFollowUp } from "./followup.js";
import { renameIdea } from "./identity.js";
import { candidateIn, checkStart, extendQuestion, ideaDir, investAnswer, investQuestion, PhoneQueue, startArgv, type TaskParams } from "./phone.js";
import { ventureEnabled } from "./setup.js";
import { scanShelf } from "./shelf.js";
import { addTopic, readTopics } from "./topics.js";
import { readHandoff, toWire } from "./wire.js";
import { RunHistory, type RunRecord } from "./historyEntry.js";

export interface PhoneCtx {
  push(kind: string, payload: Record<string, unknown>): void;
  /** The session is at its idle prompt, waiting for something to do. */
  idle(): boolean;
  /** Wakes the idle prompt with a line, so the loop comes round and runs what is waiting. */
  wake(text: string): void;
  /** Sends a build's hand-off page in pieces, or says why it cannot be had. */
  handoff(runId: string, idea: string, got: { board: string } | { reason: string }): void;
  /** Asks for a push notification on the phone (it carries only the kind; the phone writes the words). */
  notify?(kind: PushKind): void;
  /** Where runs are kept. */
  outDir(): string;
  /** A reason to stop now (a person pressed Stop), or nothing. */
  stopReason(): string | undefined;
  /** Asks a person, on every surface at once. It is never answered for them. */
  ask(q: { prompt: string; choices: string[]; fallback: string; /** Taken as the fallback after this long without an answer; without it the question waits for as long as it takes. */ timeoutMs?: number }): Promise<string>;
  log(line: string): void;
  /** Leaves one entry for a finished run in the History list. */
  record?(r: RunRecord): void;
  /** Test seam: runs the venture command. */
  runMain?: (argv: string[], hooks: import("./cli.js").MainHooks) => Promise<number>;
}

/** The line that wakes the idle prompt to run what is queued. */
export const WAKE_LINE = "/venture phone-start";

export class PhoneVentureSession {
  readonly queue = new PhoneQueue();
  /** The idea a task is running on, or "" while a venture run is going. */
  private running: string | undefined;

  constructor(private readonly ctx: PhoneCtx) {}

  /** Handlers to add to the session's phone handlers. */
  handlers(): Pick<RemoteHandlers, "onVentureShelf" | "onVentureTopics" | "onVentureTopicAdd" | "onVentureStart" | "onVentureCancelStart" | "onVentureTask" | "onVentureRename" | "onFetchHandoff"> {
    return {
      onVentureShelf: () => this.pushShelf(),
      onVentureTopics: () => this.pushTopics(),
      onVentureTopicAdd: (p) => {
        try {
          addTopic(p.text, p.tags);
        } catch (err) {
          return this.ctx.push("command.refused", { verb: "venture.topic_add", reason: (err as Error).message.slice(0, 200) });
        }
        this.pushTopics();
      },
      onVentureStart: (raw) => {
        const checked = checkStart(raw);
        if (!checked.ok) return this.ctx.push("venture.start_state", { state: "refused", reason: checked.reason });
        if (!ventureEnabled()) return this.ctx.push("venture.start_state", { state: "refused", reason: "Venture Studio is off. Turn it on at the computer with /venture on." });
        const wanted = checked.params.buildFrom;
        if (wanted) {
          const item = scanShelf(this.ctx.outDir()).find((i) => i.runId === wanted.runId && i.slug === wanted.slug);
          if (!item) return this.ctx.push("venture.start_state", { state: "refused", reason: "That idea is not on the shelf on your computer." });
          if (item.status === "built") return this.ctx.push("venture.start_state", { state: "refused", reason: "That idea is already built." });
        }
        const r = this.queue.offer({ kind: "venture", params: checked.params }, !this.ctx.idle());
        this.ctx.push("venture.start_state", r.state === "refused" ? { state: "refused", reason: r.reason } : { state: r.state });
        if (r.state === "starting") this.ctx.wake(WAKE_LINE);
      },
      onVentureTask: (raw) => {
        const t: TaskParams = { runId: raw.runId, idea: raw.idea, text: String(raw.text ?? "").slice(0, 2000).trim(), allowance: Number(raw.allowance) };
        const refuse = (reason: string): void => this.ctx.push("venture.task_state", { runId: t.runId, idea: t.idea, state: "refused", reason });
        if (!ventureEnabled()) return refuse("Venture Studio is off. Turn it on at the computer with /venture on.");
        if (!t.text) return refuse("Say what to do.");
        if (!(t.allowance >= 0.5 && t.allowance <= 500)) return refuse("The allowance must be from $0.50 to $500.");
        if (!ideaDir(this.ctx.outDir(), t.runId, t.idea)) return refuse("That idea has no folder here.");
        const r = this.queue.offer({ kind: "task", params: t }, !this.ctx.idle());
        this.ctx.push("venture.task_state", { runId: t.runId, idea: t.idea, ...(r.state === "refused" ? { state: "refused", reason: r.reason } : { state: r.state }) });
        if (r.state === "starting") this.ctx.wake(WAKE_LINE);
      },
      onVentureCancelStart: () => {
        const job = this.queue.peek();
        if (!this.queue.cancel() || !job) return;
        if (job.kind === "venture") this.ctx.push("venture.start_state", { state: "cancelled" });
        else this.ctx.push("venture.task_state", { runId: job.params.runId, idea: job.params.idea, state: "cancelled" });
      },
      onVentureRename: (p) => {
        const dir = ideaDir(this.ctx.outDir(), p.runId, p.idea);
        if (!dir) return this.ctx.push("command.refused", { verb: "venture.rename", reason: "That idea has no folder here." });
        if (this.running === p.idea) return this.ctx.push("command.refused", { verb: "venture.rename", reason: "That idea is being worked on. Rename it when the floor is quiet." });
        const r = renameIdea(path.join(path.resolve(this.ctx.outDir()), p.runId), p.idea, p.name);
        if (!r.ok) return this.ctx.push("command.refused", { verb: "venture.rename", reason: r.reason });
        this.ctx.push("venture.renamed", { runId: p.runId, idea: p.idea, name: r.name, previous: r.previous, files: r.files, mentions: r.mentions });
      },
      onFetchHandoff: (runId, idea) => {
        const root = path.resolve(this.ctx.outDir());
        let known = new Set<string>();
        try {
          known = new Set(fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
        } catch {
          // no runs yet
        }
        const got = readHandoff(root, known, runId, idea);
        this.ctx.handoff(runId, idea, got);
      },
    };
  }

  /** The shelf: ideas that cleared the judges, newest first, those not built with their Inventor report. */
  pushShelf(): void {
    try {
      this.ctx.push("venture.shelf", { items: scanShelf(this.ctx.outDir()) });
    } catch (err) {
      this.ctx.push("command.refused", { verb: "venture.shelf", reason: (err as Error).message.slice(0, 200) });
    }
  }

  /** The saved topics, as the phone's start sheet lists them. A broken file is reported, not sent as an empty list. */
  pushTopics(): void {
    try {
      const topics = readTopics().topics.slice(-100).map((t) => ({ id: t.id, text: t.text.slice(0, 600), tags: t.tags.slice(0, 6), status: t.status, createdAt: t.createdAt, runs: t.runs.length }));
      this.ctx.push("venture.topics", { topics });
    } catch (err) {
      this.ctx.push("command.refused", { verb: "venture.topics", reason: (err as Error).message.slice(0, 200) });
    }
  }

  /** Stop, or the end of the session: nothing waiting is run later. */
  clear(reason: string): void {
    const job = this.queue.peek();
    if (!this.queue.cancel() || !job) return;
    if (job.kind === "venture") this.ctx.push("venture.start_state", { state: "cancelled", reason });
    else this.ctx.push("venture.task_state", { runId: job.params.runId, idea: job.params.idea, state: "cancelled", reason });
  }

  /** Runs what is waiting. Returns whether there was anything. The caller holds the prompt for as long as this takes. */
  /** The run's entry in the History list. A failure to write it never touches the run. */
  private leave(history: RunHistory, code: number): void {
    try {
      this.ctx.record?.(history.result({ code, stopped: this.ctx.stopReason() !== undefined }));
    } catch {
      // History is best-effort
    }
  }

/**
   * A run typed at the computer (/venture run ...) while this session is linked to the app: the same run as one started from the phone, so the app shows its progress, can
   * stop it and is asked the same money questions (on the terminal and the phone at once). Returns the run's exit code, or 1 when another run is already going.
   */
  async runTyped(argv: string[]): Promise<number> {
    if (this.running !== undefined) {
      this.ctx.log?.("[VENTURE] A venture run or task is already going from this session; wait for it to finish.");
      return 1;
    }
    return this.execute(argv, undefined, false);
  }

  private async execute(argv: string[], topic: string | undefined, unattended: boolean): Promise<number> {
    this.running = "";
    this.ctx.push("venture.start_state", { state: "starting" });
    const history = new RunHistory(topic);
    let code = 1;
    // What the phone is told by notification: when the search for ideas ends (once), and how the run ends. A run that only builds (from the shelf) has no search to report.
    let sawBuild = false;
    let ideasTold = false;
    const tellIdeas = (): void => {
      if (ideasTold) return;
      ideasTold = true;
      this.ctx.notify?.("venture_ideas");
    };
    try {
      const run = this.ctx.runMain ?? (async (a: string[], hooks: import("./cli.js").MainHooks) => (await import("./cli.js")).main(a, hooks));
      code = await run(argv, {
        ...(unattended ? { unattended: true } : {}),
        stopReason: () => this.ctx.stopReason(),
        onFeed: (e, runId) => {
          history.feed(e, runId);
          if (e.type === "run_started" && e.mode === "build") {
            sawBuild = true;
            ideasTold = true;
          } else if (e.type === "stage" && e.stage === "build") {
            sawBuild = true;
            tellIdeas();
          }
          const w = toWire(runId, e);
          if (w) this.ctx.push(w.kind, w.payload);
        },
        extend: async (o) => investAnswer(await this.ctx.ask(extendQuestion({ name: o.idea.name, spent: o.spent, limit: o.limit, phase: o.phase }))),
        invest: async (o) => {
          const q = investQuestion({ next: o.next, waiting: o.waiting, remaining: o.remaining, suggested: o.suggested });
          return investAnswer(await this.ctx.ask(q));
        },
      });
      this.leave(history, code);
      // how it ended: a run stopped by the person or that failed is "stopped"; a build that did not finish is "stopped" too; otherwise the ideas, or the build, are ready
      const finished = this.ctx.stopReason() === undefined && (sawBuild ? code === 0 : code === 0 || code === 2);
      if (!finished) this.ctx.notify?.("stopped");
      else if (sawBuild) this.ctx.notify?.("venture_built");
      else tellIdeas();
      this.pushTopics();
      this.pushShelf();
      this.ctx.push("venture.start_state", code === 0 || code === 2 ? { state: "done" } : { state: "refused", reason: "The run could not start. See the computer's terminal." });
    } catch (err) {
      this.ctx.push("venture.start_state", { state: "refused", reason: String((err as Error).message ?? err).slice(0, 200) });
    } finally {
      this.running = undefined;
    }
    return code;
  }

  async runWaiting(): Promise<boolean> {
    const job = this.queue.take();
    if (!job) return false;
    if (job.kind === "venture") {
      await this.execute(startArgv(job.params), job.params.topic, true);
      return true;
    }
    const t = job.params;
    this.running = t.idea;
    this.ctx.push("venture.task_state", { runId: t.runId, idea: t.idea, state: "starting" });
    try {
      const r = await runFollowUp({
        outDir: this.ctx.outDir(),
        runId: t.runId,
        idea: t.idea,
        text: t.text,
        allowance: t.allowance,
        board: { screenshot: true },
        log: (l) => this.ctx.log(l),
        stopReason: () => this.ctx.stopReason(),
        onFeed: (e) => {
          const w = toWire(t.runId, e);
          if (w) this.ctx.push(w.kind, w.payload);
        },
      });
      this.ctx.push("venture.task_state", { runId: t.runId, idea: t.idea, ...(r.ok ? { state: "done" } : { state: "failed", reason: r.reason ?? "It did not finish." }) });
    } catch (err) {
      this.ctx.push("venture.task_state", { runId: t.runId, idea: t.idea, state: "failed", reason: String((err as Error).message ?? err).slice(0, 200) });
    } finally {
      this.running = undefined;
    }
    return true;
  }
}

/** The named candidate, for callers that need its name. */
export const nameOf = (outDir: string, runId: string, idea: string): string => candidateIn(outDir, runId, idea)?.name ?? idea;
