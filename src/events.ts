/**
 * Structured event stream (NDJSON).
 *
 * With `--json`, one JSON object per line goes to stdout and all human-readable
 * logging is redirected to stderr, so stdout stays machine-parseable. This is
 * the integration surface: an IDE plugin, CI job or dashboard consumes these
 * events instead of re-implementing orchestration.
 *
 * Contract for consumers:
 *  - Every event has `v`, `seq`, `ts`, `type`.
 *  - `seq` increases by 1, so a consumer can detect dropped lines.
 *  - Unknown event types must be ignored, not treated as errors — new types
 *    will be added without a version bump.
 */

import { mergeModelSpend, ownModelSpend, type ModelSpend } from "./modelSpend.js";
import process from "node:process";

export const EVENT_SCHEMA_VERSION = 1;

export interface TokenUsage {
  prompt: number;
  completion: number;
  total: number;
  /** Actual billed USD for this one call, from OpenRouter itself (real
   *  per-provider pricing, not a hardcoded table) — undefined when a
   *  provider/route didn't report it, distinct from a genuinely free $0 call. */
  cost?: number;
  /** Of the prompt tokens, how many the provider served from its prompt cache (OpenRouter's prompt_tokens_details.cached_tokens). Undefined when the route did not report it. */
  cached?: number;
}

export type YimpimEvent =
  | { type: "question.timedOut"; id: string; answer: string; kind: string; /** A model read the question and chose the answer (not the question's own default). */ byModel?: boolean }
  | { type: "run.start"; runId: string; repoRoot: string; command: string; task?: string }
  | { type: "run.end"; ok: boolean; phasesCompleted: number; phasesTotal: number; durationMs: number; usage: UsageReport }
  | { type: "plan.ready"; runId: string; goal: string; degraded: boolean; phases: { id: string; name: string; goal: string; executor?: string }[] }
  | { type: "phase.start"; phaseId: string; name: string; goal: string; index: number; total: number; executor?: string }
  | { type: "phase.end"; phaseId: string; name: string; passed: boolean; confidence?: string; attempts: number }
  | {
      type: "agent.start";
      agent: string;
      models: string[];
      /** Set when this run is a corrective/retry pass of an earlier worker,
       *  not REPAIR (which is its own distinct step) — e.g. the Planner
       *  being asked to fix a plan that failed validation, or to re-plan
       *  after the user answered clarifying questions. `retryOf` names the
       *  earlier worker's `workerId` (minted at translation time, so it is
       *  threaded in from the caller rather than known here). */
      retryOf?: string;
      attempt?: number;
      reason?: string;
      /** What the console calls this worker's lines when that is not its persona name: the venture's Inventor is the Planner persona underneath, and says so as the Inventor. */
      label?: string;
      /** Set only for agent === "ADVISOR" — links this worker.start/end pair
       *  to the same /ask exchange's advisor.start/advisor.answer events, so
       *  an old phone build (which only ever knew worker.start/end for
       *  ADVISOR) still gets a correlation id without needing the new kinds. */
      exchangeId?: string;
      /** A background check with no visible result (the "does this need a design system" decision): counted, but never shown as a
       *  worker card on a phone, which would otherwise open an empty top-level "Run" card for it. */
      background?: boolean;
      /** Optional concise summary/verdict metadata (e.g. aggregated SECURITY panel verdict: "3/3 safe · npm run build"). */
      summary?: string;
      command?: string;
      action?: string;
      allowed?: boolean;
      safeCount?: number;
      totalJudges?: number;
      /** Orthogonal lifecycle stage tag so phones know where/why a persona ran. */
      stage?: import("./taskScope.js").WorkerStage;
    }
  | {
      type: "agent.end";
      agent: string;
      rounds: number;
      outcome: string;
      exchangeId?: string;
      /** A background check with no visible result (the "does this need a design system" decision): counted, but never shown as a
       *  worker card on a phone, which would otherwise open an empty top-level "Run" card for it. */
      background?: boolean;
      /** Optional concise summary/verdict metadata (e.g. aggregated SECURITY panel verdict: "3/3 safe · npm run build"). */
      summary?: string;
      command?: string;
      action?: string;
      allowed?: boolean;
      safeCount?: number;
      totalJudges?: number;

      /**
       * This worker's OWN usage — every model.call recorded between the
       * matching agent.start and this agent.end, regardless of what "agent"
       * label individual calls inside it used. Computed and injected by
       * EventBus.emit() itself (see its own comment), never set by the
       * caller — a caller that emits "agent.end" with these fields already
       * present would have them overwritten. This is what fixes QA's cost
       * reading as $0 on a paired phone: QA's own worker.start/worker.end
       * both say agent "QA", but its three internal calls are individually
       * labeled "VERIFIER"/"verifier-nav"/"verifier-visual" (for usage-
       * tiering and test-routing purposes — see askJson/decideNextNavStep/
       * auditScreenshots in verifierTools.ts) and a phone matching cost to
       * worker cards by agent-label string never found any of them. Summing
       * by WORKER LIFETIME instead of by label match needs no such match at
       * all, and covers every future case the same way, not just this one.
       */
      tokensUsed?: number;
      costUsd?: number;
      /** How long this worker ran, from its agent.start to this agent.end. Set by EventBus.emit(), like the usage above. */
      elapsedMs?: number;
      /** The same usage split by the model that was called. Set by EventBus.emit(). */
      models?: ModelSpend[];
      /** Why a check came out as it did, one line per objection (or the one reviewer's reason). */
      reasons?: string[];
      /** The files this worker read or outlined (at most 40). Set by EventBus.emit(). */
      filesRead?: string[];
    }
  | { type: "model.call"; agent: string; model: string; ok: boolean; elapsedMs: number; usage?: TokenUsage; error?: string }
  | { type: "tool.call"; agent: string; tool: string; target?: string; paths?: string[] }
  | { type: "tool.result"; agent: string; tool: string; ok: boolean; bytes: number }
  | { type: "gate.result"; tier: string; gate: string; status: string; blocking: boolean; detail: string; artifacts?: string[] }
  | { type: "verdict"; passed: boolean; confidence: string; blockingFailures: string[]; advisories: string[] }
  | { type: "question"; kind: "blocking" | "deferred"; question: string; answered: string }
  | { type: "log"; level: "info" | "warn" | "error"; message: string }
  | { type: "error"; message: string; fatal: boolean }
  | {
      type: "file.write";
      agent: string;
      path: string;
      created: boolean;
      added: number;
      removed: number;
      /** Keys the full diff text in diffStore.ts, so a paired phone can fetch
       *  it on demand later without every write shipping its diff eagerly. */
      changeId: string;
    }
  /** An /ask exchange began — emitted right before the ADVISOR agent runs,
   *  so a client can open an "Advisor" card immediately instead of only
   *  learning about the exchange once the answer is already in hand.
   *  `exchangeId` links this to the matching advisor.answer and to the
   *  ADVISOR worker.start/end pair (see agent.start's own `exchangeId`). */
  | { type: "advisor.start"; exchangeId: string; question: string }
  /** The read-only advisor's final answer to an /ask — its own event so a
   *  paired phone gets the exact text instead of guessing which untagged
   *  `log` line (among the advisor's tool-call activity) was actually it. */
  | { type: "advisor.answer"; question: string; answer: string; exchangeId?: string }
  /** Manual steps flagged this task (agentTools.ts's ManualStep, inlined here
   *  rather than imported so events.ts stays dependency-light) — the "before
   *  this is actually live, you need to..." list, as its own event for the
   *  same reason advisor.answer is: it was only ever an untagged `log` block,
   *  indistinguishable from everything else printed around it. Only emitted
   *  when non-empty. */
  | { type: "manual.steps"; steps: { step: string; reason: string; phase?: string }[] }
  /** Security panel/reviewer verdict summary for a command or action (e.g. "2/3 safe · npm run build"). */
  | {
      type: "security.review";
      kind: string;
      command?: string;
      action: string;
      allowed: boolean;
      safeCount: number;
      totalJudges: number;
      totalCount: number;
      summary: string;
    };

export interface UsageBucket {
  calls: number;
  prompt: number;
  completion: number;
  total: number;
  /** Prompt tokens served from provider prompt cache (when reported). */
  cached?: number;
  /** Sum of every call's cost that actually reported one. */
  cost: number;
  /** True once at least one call in this bucket reported a cost — lets a
   *  summary tell "$0.0000 known" apart from "cost never reported here". */
  costKnown: boolean;
}

export interface UsageReport {
  /** Totals per agent role, which is what reveals whether model tiering pays off. */
  byAgent: Record<string, UsageBucket>;
  byModel: Record<string, UsageBucket>;
  totals: UsageBucket;
}

/** One running worker: when it started, the usage then, and what the workers nested inside it used (subtracted from its own). */
interface WorkerFrame {
  agent: string;
  usageStart: UsageReport;
  startedAt: number;
  childMs: number;
  childTokens: number;
  childCost: number;
  childModels: ModelSpend[];
  filesRead: Set<string>;
}

class EventBus {
  private seq = 0;
  private enabled = false;
  private startedAt = Date.now();
  private subscribers = new Set<(event: YimpimEvent) => void>();

  private usage: UsageReport = {
    byAgent: {},
    byModel: {},
    totals: { calls: 0, prompt: 0, completion: 0, total: 0, cost: 0, costKnown: false },
  };

  // The workers running now, innermost last. Workers DO overlap: a worker that asks to run a command waits while the security judges
  // (workers of their own, often three at once) decide, so a single slot was overwritten by the judges' start and cleared by their end,
  // and the outer worker (REPAIR, QA) then reported 0s and no cost. Each frame keeps what its nested workers used, so a worker reports
  // its OWN time and usage and the per-worker breakdown still adds up to the phase's total, with nothing counted twice.
  private workerStack: WorkerFrame[] = [];

  /**
   * Notified on every emit() regardless of `enabled` — unlike the gated
   * NDJSON stdout write below, this is the hook a same-process consumer
   * (the remote phone bridge) uses to observe events during a normal
   * interactive session, where `enabled` is never turned on (that's reserved
   * for `--json` batch mode, which rebinds console.log itself and would
   * conflict with the phone's own console.log mirroring). Returns an
   * unsubscribe function.
   */
  onEmit(cb: (event: YimpimEvent) => void): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }

  /**
   * Turn on NDJSON output. Human logs move to stderr so stdout carries only
   * events — console.log is rebound rather than audited call-by-call.
   */
  enable(): void {
    if (this.enabled) return;
    this.enabled = true;
    this.startedAt = Date.now();

    const toStderr =
      (level: "info" | "warn" | "error") =>
      (...args: unknown[]) => {
        const message = args
          .map((a) => (typeof a === "string" ? a : safeStringify(a)))
          .join(" ");
        process.stderr.write(message + "\n");
        // Mirror into the stream so a consumer sees progress text too.
        this.emit({ type: "log", level, message });
      };

    console.log = toStderr("info");
    console.info = toStderr("info");
    console.warn = toStderr("warn");
    console.error = toStderr("error");
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  emit(event: YimpimEvent): void {
    // Scopes usage to this worker's own lifetime, regardless of what "agent"
    // label its individual model.call()s used internally (see agent.end's
    // own doc comment on tokensUsed/costUsd for why that matters) — computed
    // here, once, rather than leaving every subscriber to reconstruct it.
    if (event.type === "agent.start") {
      this.workerStack.push({ agent: event.agent, usageStart: this.usageReport(), startedAt: Date.now(), childMs: 0, childTokens: 0, childCost: 0, childModels: [], filesRead: new Set() });
    } else if (event.type === "agent.end" && this.workerStack.length > 0) {
      // The innermost running worker of this name (workers of one name can overlap, e.g. three security judges); a start that never
      // ended above it is dropped with it.
      let i = this.workerStack.length - 1;
      while (i >= 0 && this.workerStack[i].agent !== event.agent) i--;
      if (i < 0) i = this.workerStack.length - 1;
      const frame = this.workerStack[i];
      this.workerStack.length = i;
      const elapsed = Math.max(0, Date.now() - frame.startedAt);
      const ran = this.usageDelta(frame.usageStart);
      const delta = ran.totals;
      const models = ownModelSpend(ran.byModel, frame.childModels);
      if (models.length > 0) event.models = models;
      if (frame.filesRead.size > 0) event.filesRead = [...frame.filesRead].slice(0, 40);
      event.elapsedMs = Math.max(0, elapsed - frame.childMs);
      event.tokensUsed = Math.max(0, delta.total - frame.childTokens);
      if (delta.costKnown) event.costUsd = Math.max(0, delta.cost - frame.childCost);
      const parent = this.workerStack[this.workerStack.length - 1];
      // A background worker is never shown on its own, so what it used stays part of the worker that asked for it.
      if (parent && !event.background) {
        parent.childMs += elapsed;
        parent.childTokens += delta.total;
        parent.childCost += delta.cost;
        mergeModelSpend(parent.childModels, ownModelSpend(ran.byModel));
      }
    }

    if (event.type === "tool.call" && (event.tool === "read_file" || event.tool === "get_file_outline")) {
      const reading = [...this.workerStack].reverse().find((f) => f.agent === event.agent) ?? this.workerStack[this.workerStack.length - 1];
      for (const file of event.paths ?? (event.target ? [event.target] : [])) reading?.filesRead.add(file);
    }

    for (const cb of this.subscribers) cb(event);
    if (!this.enabled) return;
    const line = safeStringify({
      v: EVENT_SCHEMA_VERSION,
      seq: ++this.seq,
      ts: new Date().toISOString(),
      ...event,
    });
    process.stdout.write(line + "\n");
  }

  /** Record token usage even when the stream is off, so totals are always available. */
  recordUsage(agent: string, model: string, usage?: TokenUsage): void {
    if (!usage) return;
    const bump = (bucket: Record<string, UsageBucket>, key: string) => {
      const e = (bucket[key] ??= { calls: 0, prompt: 0, completion: 0, total: 0, cost: 0, costKnown: false });
      e.calls++;
      e.prompt += usage.prompt;
      e.completion += usage.completion;
      e.total += usage.total;
      if (usage.cached !== undefined && usage.cached > 0) {
        e.cached = (e.cached ?? 0) + usage.cached;
      }
      if (usage.cost !== undefined) {
        e.cost += usage.cost;
        e.costKnown = true;
      }
    };
    bump(this.usage.byAgent, agent || "unknown");
    bump(this.usage.byModel, model);
    this.usage.totals.calls++;
    this.usage.totals.prompt += usage.prompt;
    this.usage.totals.completion += usage.completion;
    this.usage.totals.total += usage.total;
    if (usage.cached !== undefined && usage.cached > 0) {
      this.usage.totals.cached = (this.usage.totals.cached ?? 0) + usage.cached;
    }
    if (usage.cost !== undefined) {
      this.usage.totals.cost += usage.cost;
      this.usage.totals.costKnown = true;
    }
    for (const cb of this.usageSubscribers) {
      try {
        cb(agent || "unknown", model, usage);
      } catch {
        // A subscriber (the lifetime ledger) must never break a model call.
      }
    }
  }

  private usageSubscribers = new Set<(agent: string, model: string, usage: TokenUsage) => void>();

  /**
   * Notified once per recorded model call, whether or not the NDJSON stream is
   * on. The lifetime usage ledger hangs off this: recordUsage is the single
   * choke point every call goes through, so nothing (including /ask and
   * Discovery, which run outside any phase) can be missed. Returns an
   * unsubscribe function.
   */
  onUsage(cb: (agent: string, model: string, usage: TokenUsage) => void): () => void {
    this.usageSubscribers.add(cb);
    return () => this.usageSubscribers.delete(cb);
  }

  usageReport(): UsageReport {
    return JSON.parse(JSON.stringify(this.usage));
  }

  /**
   * Usage recorded since an earlier snapshot (from usageReport()). A session
   * that loops back to the prompt after a successful run can run several
   * unrelated tasks in one process, all sharing this same cumulative
   * tracker — without this, a task's own "done" summary would silently
   * include every earlier task's spend too.
   */
  usageDelta(since: UsageReport): UsageReport {
    type Bucket = Record<string, UsageBucket>;
    const emptyEntry: UsageBucket = { calls: 0, prompt: 0, completion: 0, total: 0, cost: 0, costKnown: false };
    const diffEntry = (cur: UsageBucket, prev: UsageBucket): UsageBucket => {
      const cachedDiff = (cur.cached ?? 0) - (prev.cached ?? 0);
      return {
        calls: cur.calls - prev.calls,
        prompt: cur.prompt - prev.prompt,
        completion: cur.completion - prev.completion,
        total: cur.total - prev.total,
        ...(cachedDiff > 0 ? { cached: cachedDiff } : {}),
        cost: cur.cost - prev.cost,
        // Known if EITHER side ever saw a cost — a bucket that only existed
        // before the snapshot (prev.costKnown) still means cost is/was known
        // for this key, and one that only appeared after still counts too.
        costKnown: cur.costKnown || prev.costKnown,
      };
    };
    const diffBucket = (current: Bucket, before: Bucket): Bucket => {
      const out: Bucket = {};
      for (const [key, cur] of Object.entries(current)) {
        const d = diffEntry(cur, before[key] ?? emptyEntry);
        if (d.calls > 0) out[key] = d;
      }
      return out;
    };

    return {
      byAgent: diffBucket(this.usage.byAgent, since.byAgent),
      byModel: diffBucket(this.usage.byModel, since.byModel),
      totals: diffEntry(this.usage.totals, since.totals),
    };
  }

  elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  /**
   * Human-readable usage summary for the normal (non-JSON) terminal output.
   * Defaults to this whole process's cumulative usage (right for an abort,
   * which cuts across whatever tasks ran); pass a delta from usageDelta()
   * plus a matching label to scope it to just one task instead.
   */
  renderUsage(report?: UsageReport, label = "Token usage this session"): string {
    const { byAgent, totals } = report ?? this.usage;
    if (totals.calls === 0) return "";

    // Cost is opt-in per request (see openrouter.ts) and not every provider
    // reports it — only append the column when this report actually has it,
    // rather than printing a misleading "$0.0000" next to real spend on rows
    // where it's simply unknown.
    const costSuffix = (u: UsageBucket) => (u.costKnown ? `  ${formatCost(u.cost)}` : "");
    const cacheSuffix = (u: UsageBucket) =>
      u.cached && u.cached > 0 && u.prompt > 0
        ? `  (${Math.min(100, Math.round((u.cached / u.prompt) * 100))}% cached)`
        : "";

    const rows = Object.entries(byAgent)
      .sort((a, b) => b[1].total - a[1].total)
      .map(([agent, u]) => `  ${agent.toUpperCase().padEnd(10)} ${String(u.calls).padStart(4)} calls  ${formatTokens(u.total).padStart(10)} tokens${costSuffix(u)}${cacheSuffix(u)}`);

    return [
      "",
      `${label} (use this to check whether model tiering is paying off):`,
      ...rows,
      `  ${"TOTAL".padEnd(10)} ${String(totals.calls).padStart(4)} calls  ${formatTokens(totals.total).padStart(10)} tokens${costSuffix(totals)}${cacheSuffix(totals)}`,
      "",
    ].join("\n");
  }
}

/** Shared by the end-of-run summary and any live, per-phase cost readout. */
export function formatTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** 4 decimal places below a dime, since most individual calls cost fractions
 *  of a cent and 2 decimals would just print "$0.00" for nearly all of them. */
export function formatCost(n: number): string {
  return n < 0.1 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

/** Never let a circular or exotic value break the stream. */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    try {
      const seen = new WeakSet();
      return JSON.stringify(value, (_k, v) => {
        if (typeof v === "object" && v !== null) {
          if (seen.has(v)) return "[circular]";
          seen.add(v);
        }
        return v;
      });
    } catch {
      return JSON.stringify(String(value));
    }
  }
}

export const events = new EventBus();
