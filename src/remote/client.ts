/**
 * Agent-side remote control.
 *
 * This process NEVER listens. It only makes outbound HTTPS requests:
 *   register -> push events -> long-poll for commands
 *
 * That is the whole security story for the host machine: there is no socket to
 * scan, no port to forward, no firewall rule to add. An attacker cannot reach
 * this process; it can only reach out.
 */

import { forRemote } from "./remoteView.js";
import { phoneQuestionView } from "../promptStyle.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPidAlive } from "../runLock.js";
import {
  Envelope, ModelCatalogEntry, PendingQuestion, RemoteCommand, RemoteStatus, RemoteVerb, TaskIndexEntry, TaskSnapshotWire,
  ALWAYS_ALLOWED, PROTOCOL_VERSION, REDACTED_EVENT_KINDS, PushKind,
  encodePairing, generatePairingSecret, generateSessionKey, hashToken, open, seal,
} from "./protocol.js";
import { RemoteTelemetry } from "./telemetry.js";
import { logLocal } from "../localLog.js";
import { UploadCollector } from "./uploads.js";
import { Persona, type RoleInfoWire } from "../models.js";
import { appendHistoryEntry, HistoryEntry, readTaskSnapshot } from "./historyLog.js";
import type { UsageTotalsWire } from "../usageLedger.js";
import { roadmapStateWire, type RoadmapWire } from "../roadmap.js";
import { redactDeep } from "../outputRedaction.js";

/** Why the relay ended a session. */
export type SessionEndReason = "unpaired" | "evicted" | "phone_replaced" | "account_deleted";

/** The relay would not open another terminal for this account: all of its allowance is in use by running desktops. */
export class SessionLimitError extends Error {
  constructor(public readonly limit?: number) {
    super(sessionLimitMessage(limit));
    this.name = "SessionLimitError";
  }
}

export function sessionLimitMessage(limit?: number): string {
  const n = typeof limit === "number" ? `${limit} terminal${limit === 1 ? "" : "s"}` : "the most terminals your account allows";
  return `You already have ${n} connected to your phone. Close one, or unpair it in the app, then run /remote-control again.`;
}

/** What to tell the person when the relay ends this session, and what to do next. */
export function endedMessage(reason: string, limit?: number): string {
  switch (reason) {
    case "unpaired":
      return "Your phone unpaired this terminal. Run /remote-control to show a fresh QR and pair again.";
    case "phone_replaced":
      return "Another phone took over your account, so the phone paired to this terminal was disconnected. Run /remote-control to pair a phone again.";
    case "evicted":
      return `This terminal was disconnected to make room for another (your account allows ${typeof limit === "number" ? limit : "a few"} at once). Run /remote-control to reconnect.`;
    case "account_deleted":
      return "This YIMPIM Pro account was deleted, so remote control has ended.";
    default:
      return "The relay ended this session. Run /remote-control to pair again.";
  }
}

/** One terminal's identity, sent sealed so a phone with several can tell them apart. */
export interface SessionHello {
  repoName: string;
  /** The folder this terminal was started in (path.basename of process.cwd()), so a phone can label the session. */
  projectName?: string;
  /** The working directory of this terminal. Sealed like the rest of the hello: the relay never sees it. */
  cwd?: string;
  branch?: string;
  hostname?: string;
  platform: string;
  cliVersion?: string;
  startedAt: string;
  /** Set when this terminal is running the venture runner rather than a coding task. */
  purpose?: "venture";
}

export interface RemoteOptions {
  brokerUrl: string;
  /** Verbs beyond the always-allowed set. */
  allowAnswer: boolean;
  /** Drop log events (which can quote source) before they leave the machine. */
  redactLogs: boolean;
  /** Where phone uploads are staged; enables the attach verb when set. */
  repoRoot?: string;
  /**
   * The Pro lease, sent to the broker at /v1/register so the session is bound
   * to its account. Set ONLY when the relay is the YIMPIM cloud broker: a
   * lease is a bearer credential and must never go to a self-hosted or
   * configured relay.
   */
  leaseToken?: string;
  /** Called once when the relay ends this session (the person has already been told why). */
  onEnded?: (reason: string) => void;
}

export interface RemoteHandlers {
  onAbort(reason?: string): void;
  onAnswer(questionId: string, answer: string): void;
  onAttach(filePath: string, name: string): void;
  /** Free text with no questionId — the phone composing without a specific
   *  question pending (e.g. starting the very first task). */
  onMessage(text: string): void;
  /** The phone tapped a patch row and wants the full diff behind its +N/-M summary. */
  onFetchDiff(changeId: string): void;
  /** The phone detected a gap (the broker dropped events past its 500-event
   *  cap, e.g. overnight through a busy task) and wants the desktop to
   *  re-serve its own durable log from this point — `afterEventId` when the
   *  phone sent the new (preferred) cursor, `after` for the legacy one.
   *  `taskId`, when present, scopes this to one task's own events only
   *  (opening a task from the History list), ignoring `after`/`afterEventId`
   *  as a repo-wide cursor entirely. */
  onFetchHistory(cursor: { after?: string; afterEventId?: number; taskId?: string }): void;
  /** The phone opened (or paged) the History list. */
  onHistoryList(limit: number, beforeTaskId: string | undefined): void;
  /** The phone has a gate.result's screenshot filename but no pixels for it
   *  (never received the live chunks, or they only ever lived in memory and
   *  are gone after a restart) and wants the desktop to re-serve that exact
   *  file from disk. */
  onFetchScreenshot(path: string): void;
  onHoldQuestion?(questionId: string): void;
  onStepDone?(step: string, done: boolean): void;
  /** The phone opened the model-settings wizard, or just wants a refresh. */
  onGetModelConfig(): void;
  /** The phone wants the current roadmap. */
  onGetRoadmap?(): void;
  /** The phone wants a fresh copy of this desktop's lifetime usage totals. */
  onGetUsage(): void;
  /** The phone is browsing candidates for one role's primary/backup picker. */
  onListModels(role: Persona, exclude: string[] | undefined): void;
  /** The phone submitted a new chain for one role. */
  onSetModel(role: Persona, chain: string[]): void;
  /** A phone asked a venture run for one build's hand-off page. */
  onFetchHandoff?(runId: string, idea: string): void;
  /** A phone has just paired (once per pairing, not on every poll). */
  onPhonePaired?(): void;
  /** A phone asked for a venture run, a task on an idea, a cancel of what is waiting, or a rename. */
  onVentureStart?(p: { budget: number; buildBudget?: number; maxBuilds?: number; ideasOnly?: boolean; topic?: string; topicId?: string; buildFrom?: { runId: string; slug: string } }): void;
  onVentureCancelStart?(): void;
  onVentureTask?(p: { runId: string; idea: string; text: string; allowance: number }): void;
  onVentureRename?(p: { runId: string; idea: string; name: string }): void;
  /** A phone asked for the shelf: the ideas that cleared the judges. */
  onVentureShelf?(): void;
  /** A phone asked for the saved topics, or to save one. */
  onVentureTopics?(): void;
  onVentureTopicAdd?(p: { text: string; tags: string[] }): void;
}

/** Event kinds push() never durably persists — see its own doc comment for why each one. */
const NOT_PERSISTED_KINDS = new Set([
  "screenshot.chunk",
  "diff.chunk",
  "venture.handoff.chunk",
  "venture.handoff.unavailable",
  "model.config",
  // Current state, replaced whole on every change: an old copy replayed into a new session would be stale.
  "roadmap.state",
  // The saved lists (ideas on the shelf, with their Inventor reports; topics) are whole snapshots of files on the computer, asked for when needed: logging each one would grow the log
  // by tens of kilobytes every time they are sent, and an old copy replayed would be stale.
  "venture.shelf",
  "venture.topics",
  // A snapshot of a moving total: replaying an old one into a new session
  // would show stale numbers. The ledger file is the durable copy.
  "usage.totals",
  "pong",
  "history.fetched",
  "history.index",
  "task.snapshot",
  "command.refused",
  "session.end",
  // Identity of THIS session, sent again at every pairing: an old copy replayed into a new session would name the wrong terminal.
  "session.hello",
]);

/** Event kinds that are bootstrap/protocol/snapshot traffic rather than task activity. */
const NON_TASK_EVENT_KINDS = new Set([
  "status",
  "session.hello",
  "session.end",
  "pong",
  "command.accepted",
  "command.refused",
  "history.fetched",
  "history.index",
  "task.snapshot",
  "model.config",
  "usage.totals",
  "roadmap.state",
  "screenshot.chunk",
  "diff.chunk",
]);

const MAX_RECENT_EVENTS = 500;

/**
 * Events that change a task's structure. After each one the task's authoritative snapshot is pushed.
 */
const LIVE_SNAPSHOT_KINDS = new Set(["task.start", "task.end", "plan.ready", "phase.start", "phase.end", "worker.start", "worker.end"]);
const LIVE_SNAPSHOT_DELAY_MS = 250;
/** While a task runs, its snapshot is re-sent this often even with nothing new. */
const SNAPSHOT_HEARTBEAT_MS = 15_000;

const POLL_BACKOFF_MS = [1000, 2000, 5000, 10_000, 20_000];
/** ~1 minute of backoff: well past any restart, so a warning means it is real. */
const UNAUTHORIZED_POLLS_BEFORE_WARNING = 6;
/** Stop polling after repeated unknown 401s so a dead session doesn't spam the relay forever. */
const UNAUTHORIZED_POLLS_BEFORE_STOP = 10;
// Same raw chunk size the phone itself uses for uploads,
// so both directions behave the same way under the broker's body-size limit.
const SCREENSHOT_CHUNK_BYTES = 48 * 1024;
// Leaves headroom under the broker's 1MB per-request body cap for JSON
// framing, the base64 ~33% blow-up, and the other events riding along in the
// same flush — a batch built purely by event COUNT (the old behavior) could
// bundle 100 screenshot-chunk events into a multi-megabyte body that the
// broker rejects outright, and since the failed batch just gets put back and
// retried unchanged, that was a silent, permanent stall, not a transient one.
const MAX_BATCH_BYTES = 700_000;

/** The actual content of a phone command, for the terminal audit line. */
function describePhoneCommand(p: RemoteVerb): string {
  switch (p.verb) {
    case "answer":
      return `answered: "${p.answer}"`;
    case "approve":
      return `approved (${p.questionId})`;
    case "reject":
      return `rejected${p.reason ? `: "${p.reason}"` : ""}`;
    case "message":
      return `message: "${p.text}"`;
    case "hold_question":
      return `is still on ${p.questionId}`;
    case "step_done":
      return `marked a to-do ${p.done ? "done" : "not done"}`;
    case "abort":
      return `STOP${p.reason ? ` — "${p.reason}"` : ""}`;
    case "attach":
      return `sending ${p.name} (chunk ${p.seq + 1}/${p.total})`;
    case "ping":
      return "ping";
    case "fetch_diff":
      return `requested the diff for change ${p.changeId}`;
    case "fetch_history":
    case "history_replay":
      return p.taskId !== undefined
        ? `requested task ${p.taskId}'s history after eventId ${p.afterEventId ?? 0}`
        : `requested history after ${p.afterEventId !== undefined ? `eventId ${p.afterEventId}` : p.after} (gap recovery)`;
    case "history.list":
      return `browsing the History list${p.beforeTaskId ? ` (older than ${p.beforeTaskId})` : ""}`;
    case "fetch_screenshot":
      return `requested screenshot data for ${p.path}`;
    case "venture.fetch_handoff":
      return `requested the hand-off page for ${p.idea} in run ${p.runId}`;
    case "venture.start":
      return `started a venture: $${p.budget}${p.ideasOnly ? ", ideas only" : ""}${p.maxBuilds ? `, up to ${p.maxBuilds} builds` : ""}`;
    case "venture.cancel_start":
      return "cancelled a venture that was waiting";
    case "venture.task":
      return `asked for work on ${p.idea} (up to $${p.allowance})`;
    case "venture.rename":
      return `renamed ${p.idea} to "${p.name}"`;
    case "venture.shelf":
      return "asked for the shelf of ideas that cleared the judges";
    case "venture.topics":
      return "asked for the saved topics";
    case "venture.topic_add":
      return "saved a topic";
    case "get_model_config":
      return "requested current model config";
    case "get_roadmap":
      return "requested the roadmap";
    case "get_usage":
      return "requested lifetime usage totals";
    case "list_models":
      return `browsing models for "${p.role}"`;
    case "set_model":
      return `set "${p.role}" to [${p.chain.join(", ") || "unset"}]`;
    default:
      return (p as RemoteVerb).verb;
  }
}

/**
 * The `command.accepted` payload actually durably persisted/echoed back —
 * see protocol.ts's `command.accepted` doc comment for why this exists at
 * all (previously just `{verb}`, so a phone's own typed text was never
 * captured anywhere durable). `redactLogs` strips the free-text field only,
 * same policy as `log`, never the `questionId` correlation id (never
 * content, always safe).
 */
/**
 * `currentTaskId` is only attached for answer/reject/approve — see
 * protocol.ts's `command.accepted` doc comment for why `message` never gets
 * one here (the task it might start doesn't exist yet at this point).
 */
export function phoneCommandEcho(
  p: RemoteVerb,
  redactLogs: boolean,
  currentTaskId?: string
): { verb: string; questionId?: string; text?: string; taskId?: string } {
  const taskId = currentTaskId || undefined;
  switch (p.verb) {
    case "message":
      return redactLogs ? { verb: p.verb } : { verb: p.verb, text: p.text };
    case "answer":
      return redactLogs
        ? { verb: p.verb, questionId: p.questionId, taskId }
        : { verb: p.verb, questionId: p.questionId, text: p.answer, taskId };
    case "reject":
      return redactLogs
        ? { verb: p.verb, questionId: p.questionId, taskId }
        : { verb: p.verb, questionId: p.questionId, text: p.reason, taskId };
    case "approve":
      return { verb: p.verb, questionId: p.questionId, taskId };
    default:
      return { verb: p.verb };
  }
}

export interface ActiveSessionRecord {
  sessionId: string;
  brokerUrl: string;
  agentToken: string;
  pid: number;
  startedAt: string;
}

export function defaultActiveSessionsPath(): string {
  return path.join(os.homedir(), ".yimpim", "active-sessions.json");
}

function readActiveSessions(filePath: string): ActiveSessionRecord[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeActiveSessions(filePath: string, records: ActiveSessionRecord[]): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filePath, JSON.stringify(records, null, 2), { encoding: "utf-8", mode: 0o600 });
  } catch {
    // Best-effort persistence: never block remote pairing on home-dir I/O.
  }
}

export function recordActiveSession(record: ActiveSessionRecord, filePath = defaultActiveSessionsPath()): void {
  const existing = readActiveSessions(filePath).filter((r) => r.sessionId !== record.sessionId);
  existing.push(record);
  writeActiveSessions(filePath, existing);
}

export function removeActiveSession(sessionId: string, filePath = defaultActiveSessionsPath()): void {
  if (!sessionId) return;
  const existing = readActiveSessions(filePath);
  const next = existing.filter((r) => r.sessionId !== sessionId);
  if (next.length !== existing.length) writeActiveSessions(filePath, next);
}

/**
 * Best-effort startup reaper for sessions orphaned by SIGKILL / power loss / crashes.
 * Checks each persisted record's PID with RunLock's Windows-safe isPidAlive(); any dead-PID
 * entry gets a best-effort POST /v1/unregister and is pruned from active-sessions.json.
 */
export async function reapOrphanRemoteSessions(opts?: {
  filePath?: string;
  isAlive?: (pid: number) => boolean;
  fetchFn?: typeof fetch;
}): Promise<number> {
  const filePath = opts?.filePath ?? defaultActiveSessionsPath();
  const isAlive = opts?.isAlive ?? isPidAlive;
  const fetchFn = opts?.fetchFn ?? fetch;
  const records = readActiveSessions(filePath);
  if (records.length === 0) return 0;

  const alive: ActiveSessionRecord[] = [];
  const dead: ActiveSessionRecord[] = [];
  for (const r of records) {
    if (r.pid === process.pid || isAlive(r.pid)) alive.push(r);
    else dead.push(r);
  }
  if (dead.length === 0) return 0;

  await Promise.allSettled(
    dead.map(async (r) => {
      const base = r.brokerUrl.replace(/\/+$/, "");
      try {
        await fetchFn(`${base}/v1/unregister`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${r.agentToken}` },
          body: JSON.stringify({ sessionId: r.sessionId }),
          signal: AbortSignal.timeout(4_000),
        });
      } catch {
        // Best effort: broker may be unreachable or session already expired.
      }
    })
  );
  writeActiveSessions(filePath, alive);
  return dead.length;
}

export class RemoteSession {
  private key = generateSessionKey();
  private sessionId = "";
  private agentToken = "";
  private seq = 0;
  private outbox: Envelope[] = [];
  private stopped = false;
  private failures = 0;
  /** Consecutive 401s on the command poll - the relay no longer knows this session. */
  private unauthorizedPolls = 0;
  /** Whether the relay last said a phone is paired, to notice the moment one pairs. */
  private wasPaired = false;
  private ending = false;
  /** How many terminals the account may have, as the relay last said. */
  private limit?: number;
  private hello?: SessionHello;
  private pollTimer?: NodeJS.Timeout;
  private flushTimer?: NodeJS.Timeout;
  private pollAbort?: AbortController;
  private flushFailures = 0;
  /** Live snapshot coalescing (see LIVE_SNAPSHOT_KINDS). */
  private snapshotTimer?: NodeJS.Timeout;
  private snapshotTimerTaskId?: string;
  private snapshotHeartbeat?: NodeJS.Timeout;
  private lastSnapshotRev = new Map<string, number>();
  private lastSnapshotSentAt = 0;
  private handlers?: RemoteHandlers;
  private seenCommands = new Set<string>();
  /** In-memory session-scoped event ring buffer, reset cleanly on every start(). */
  private recentEvents: Array<{ eventId: number; kind: string; at: string; payload: Record<string, unknown> }> = [];
  private nextEventId = 1;
  private hasEmittedTaskEvents = false;
  private lastCompletedTaskId: string | null = null;

  private status: RemoteStatus = {
    runId: "",
    taskId: "",
    repoName: "",
    state: "idle",
    phases: [],
    pendingQuestions: [],
    tokensUsed: 0,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  private uploads?: UploadCollector;

  constructor(private opts: RemoteOptions) {
    if (opts.repoRoot) this.uploads = new UploadCollector(opts.repoRoot);
  }

  get connected(): boolean {
    return Boolean(this.sessionId) && !this.stopped;
  }

  /** The current run state, for a handler (set_model's gating, notably) that
   *  needs to know whether a task is actively running without keeping its
   *  own separate copy of state this class already tracks. */
  get runState(): RemoteStatus["state"] {
    return this.status.state;
  }

  /**
   * Register with the broker and return the pairing URL to render as a QR.
   * The session key is embedded in the URL fragment and never sent anywhere.
   */
  async start(runId: string, repoName: string, handlers: RemoteHandlers, hello?: Partial<SessionHello>): Promise<string> {
    // Initialize completely clean session-scoped state with zero carryover across /remote-control re-pairs.
    const now = new Date().toISOString();
    this.handlers = handlers;
    this.stopped = false;
    this.ending = false;
    this.seq = 0;
    this.outbox = [];
    this.seenCommands.clear();
    this.recentEvents = [];
    this.nextEventId = 1;
    this.hasEmittedTaskEvents = false;
    this.lastCompletedTaskId = null;
    this.failures = 0;
    this.flushFailures = 0;
    this.unauthorizedPolls = 0;
    this.wasPaired = false;

    const cleanRepoName = repoName.trim() || "(no project)";
    this.status = {
      runId,
      taskId: "",
      repoName: cleanRepoName,
      ...(hello?.projectName ? { projectName: hello.projectName } : {}),
      ...(hello?.cwd ? { cwd: hello.cwd } : {}),
      state: "idle",
      taskRunning: false,
      taskStatus: "idle",
      activeTaskId: null,
      lastCompletedTaskId: null,
      phases: [],
      pendingQuestions: [],
      tokensUsed: 0,
      startedAt: now,
      updatedAt: now,
    };

    const pairingSecret = generatePairingSecret();

    // Best-effort cleanup of any sessions orphaned by prior SIGKILL/crashes before registering a new one.
    await reapOrphanRemoteSessions().catch(() => {});

    const res = await fetch(`${this.base()}/v1/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pairingHash: hashToken(pairingSecret),
        ...(this.opts.leaseToken ? { proToken: this.opts.leaseToken } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const text = await res.text();
      let refusal: any;
      try {
        refusal = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      if (res.status === 409 && refusal?.code === "session_limit") {
        throw new SessionLimitError(typeof refusal.limit === "number" ? refusal.limit : undefined);
      }
      throw new Error(`broker register failed: HTTP ${res.status} ${text}`);
    }

    const body: any = await res.json();
    this.sessionId = body.sessionId;
    this.agentToken = body.agentToken;
    recordActiveSession({
      sessionId: this.sessionId,
      brokerUrl: this.opts.brokerUrl,
      agentToken: this.agentToken,
      pid: process.pid,
      startedAt: this.status.startedAt,
    });
    if (typeof body.limit === "number") this.limit = body.limit;
    this.hello = { repoName, platform: process.platform, startedAt: this.status.startedAt, ...(hello ?? {}) };

    // Without this, a phone pairing while yimpim is sitting idle at the prompt
    // (no phase running yet to trigger the next natural updateStatus() call)
    // never received ANY status event at all — it sat on the page's static
    // "Connecting…" placeholder indefinitely, even though the connection
    // itself was healthy (a Stop command still round-tripped fine, since
    // that path doesn't depend on a status event ever having arrived).
    this.updateStatus({});
    this.pushHello();

    this.beginPolling();
    this.beginFlushing();
    this.beginSnapshotHeartbeat();

    return encodePairing({
      v: PROTOCOL_VERSION,
      broker: this.opts.brokerUrl,
      sessionId: this.sessionId,
      pairing: pairingSecret,
      key: this.key.toString("base64url"),
    });
  }

  /** Sealed like everything else: the relay learns no project or host name. Sent at the start and again when a phone pairs. */
  private pushHello(): void {
    if (this.hello) this.push("session.hello", { ...this.hello });
  }

  /** The relay ended this session: say why, stop for good, and let the owner know. A repeat does nothing. */
  private async handleEnded(reason: string): Promise<void> {
    if (this.ending || this.stopped) return;
    this.ending = true;
    console.warn(`[REMOTE] ${endedMessage(reason, this.limit)}`);
    await this.stop(`ended: ${reason}`);
    this.opts.onEnded?.(reason);
  }

  /** The reason in a relay answer that says this session has ended, if it does. */
  private async endedReasonOf(res: Response): Promise<string | undefined> {
    if (!res.ok && res.status !== 401) return undefined;
    const body: any = await res.json().catch(() => undefined);
    if (body?.code === "session_ended") return String(body.ended ?? "");
    return res.ok && body?.ended ? String(body.ended) : undefined;
  }

  private base(): string {
    return this.opts.brokerUrl.replace(/\/+$/, "");
  }

  // ------------------------------------------------------------- outbound

  /**
   * Counters-only usage metrics (see telemetry.ts). Fed from push() and from
   * accepted commands, drained into a plaintext `metrics` block on each
   * /v1/events post — the only telemetry the broker can see, since the events
   * themselves are sealed.
   */
  private readonly telemetry = new RemoteTelemetry();

  /** Queue an event. Encrypted here; the broker only ever holds ciphertext. */
  push(kind: string, payload: Record<string, unknown>, opts?: { persist?: boolean }): void {
    if (!this.connected) return;
    // Before the redactLogs filter below on purpose: counters are not log
    // content, so redacting the phone-visible log must not blind usage counts.
    this.telemetry.observeEvent(kind, payload);
    if (this.opts.redactLogs && REDACTED_EVENT_KINDS.has(kind)) return;
    // Secrets are taken out here, on this machine, before the saved history and before anything is sealed for the relay.
    payload = redactDeep(payload);

    const at = new Date().toISOString();

    // Guarantee every SECURITY worker.end carries command, safeCount, totalJudges, and a concise summary
    // rather than bare "completed"/"escalated" status text.
    if (kind === "worker.end" && payload.agent === "SECURITY") {
      const cmd = String(payload.command ?? payload.action ?? "security check").trim() || "security check";
      const totalJudges = typeof payload.totalJudges === "number" ? payload.totalJudges : 1;
      const allowed = typeof payload.allowed === "boolean" ? payload.allowed : payload.outcome === "completed";
      const safeCount = typeof payload.safeCount === "number" ? payload.safeCount : allowed ? totalJudges : 0;
      const summary =
        typeof payload.summary === "string" && payload.summary.trim()
          ? payload.summary.trim()
          : `${safeCount}/${totalJudges} ${allowed ? "safe" : "escalated"} · ${cmd}`;
      payload = { ...payload, command: cmd, action: cmd, safeCount, totalJudges, summary };
    }

    // This is the single choke point every outbound event goes through —
    // translated agent events (worker.start, file.changed, ...), status
    // pushes, model-config pushes, all of it. Durable persistence lives HERE,
    // not in a narrower per-caller hook, specifically because `status` (built
    // by updateStatus() below) is what the Android app's own history
    // mechanism is entirely keyed on — a hook that only saw translateForRemote
    // events would silently never capture the one event kind that actually
    // matters most for replay to be useful.
    //
    // NOT_PERSISTED_KINDS: screenshot/diff chunks are large, on-demand,
    // reconstructable-on-request payloads, not part of what a task summary
    // needs. model.config/pong/history.fetched/command.refused are protocol-
    // level acks with no task content, cheaply re-askable, not history.
    // session.end describes an EPHEMERAL BROKER SESSION's teardown, not
    // anything about the actual task — critically, replaying it into a
    // freshly (re-)paired session would tell that brand-new, very-much-alive
    // session to discard its own credentials and stop polling (see
    // the session.end contract: "stop polling and discard
    // cached session credentials"), which is actively harmful, not just
    // noise, if it's ever replayed rather than only ever delivered live.
    let eventId: number | undefined;
    if (this.opts.repoRoot && !NOT_PERSISTED_KINDS.has(kind) && opts?.persist !== false) {
      eventId = appendHistoryEntry(this.opts.repoRoot, kind, payload, at, this.opts.redactLogs, this.status.repoName);
    }

    // Stored above in full; a client is sent a short form, or nothing (see remoteView.ts).
    const shown = forRemote(kind, payload);
    if (shown === null) return;
    payload = shown;

    if (!NON_TASK_EVENT_KINDS.has(kind) && !kind.startsWith("venture.")) {
      this.hasEmittedTaskEvents = true;
      const ringEventId = eventId !== undefined ? eventId : this.nextEventId;
      this.nextEventId = Math.max(this.nextEventId + 1, ringEventId + 1);
      this.recentEvents.push({ eventId: ringEventId, kind, at, payload });
      if (this.recentEvents.length > MAX_RECENT_EVENTS) {
        this.recentEvents.splice(0, this.recentEvents.length - MAX_RECENT_EVENTS);
      }
    }

    this.outbox.push(
      seal(this.key, this.sessionId, this.seq++, {
        kind,
        at,
        ...(eventId !== undefined ? { eventId } : {}),
        ...payload,
      })
    );
    if (this.outbox.length > 400) {
      const dropped = this.outbox.length - 400;
      this.outbox.splice(0, dropped);
      // Told explicitly rather than left as a silent gap — a phone
      // reconnecting after a long disconnect otherwise just sees history
      // resume mid-stream with no sign anything came before it. Appended as
      // a normal next-seq event, not spliced back into the trimmed range, so
      // this never disturbs the strictly increasing seq order downstream
      // relies on.
      if (kind !== "log" || !this.opts.redactLogs) {
        this.outbox.push(
          seal(this.key, this.sessionId, this.seq++, {
            kind: "log",
            at: new Date().toISOString(),
            line: `[REMOTE] ⚠️ ${dropped} queued event(s) were dropped (outbox cap reached during a disconnect).`,
          })
        );
      }
    }

    // Queued after the event itself, so the snapshot that reflects it always arrives after it.
    if (LIVE_SNAPSHOT_KINDS.has(kind) && this.opts.repoRoot && eventId !== undefined) {
      const taskId = typeof payload.taskId === "string" && payload.taskId ? payload.taskId : this.status.activeTaskId;
      if (taskId) this.scheduleLiveSnapshot(taskId, kind === "task.start" || kind === "task.end");
    }
  }

  /**
   * Seeds a freshly-paired session's outbox with the durable backlog
   * (historyLog.ts) — every entry that was ever pushed through push() above,
   * for every task this repo has ever run, not just the current process.
   *
   * Deliberately NOT routed through push(): these entries are already sitting
   * in the durable log (that's where they came from), so re-appending them
   * here would duplicate the log a little more on every single re-pair. Also
   * preserves each entry's ORIGINAL `at` timestamp AND `eventId` rather than
   * stamping "now"/a fresh id on history that may be days old — push()
   * always mints both fresh, which is correct for a live event but wrong for
   * a replay: the whole point of a permanent eventId is that it's the SAME
   * number live, replayed, and via fetch_history (see historyLog.ts).
   */
  replayHistory(entries: HistoryEntry[]): void {
    if (!this.connected) return;
    for (const { eventId, kind, payload: stored, at } of entries) {
      if (this.opts.redactLogs && REDACTED_EVENT_KINDS.has(kind)) continue;
      const payload = forRemote(kind, redactDeep(stored as Record<string, unknown>));
      if (payload === null) continue;
      this.outbox.push(
        seal(this.key, this.sessionId, this.seq++, {
          kind,
          at,
          ...(eventId !== undefined ? { eventId } : {}),
          ...payload,
        })
      );
    }
  }

  /**
   * Streams one screenshot to the paired phone as base64 chunks — the same
   * shape as the phone's own upload direction, just reversed. A full-size PNG
   * routinely exceeds the broker's per-request body cap, so it can never go
   * as a single event; the phone reassembles it once every chunk with a
   * matching `id` has arrived.
   *
   * Returns whether it actually sent anything. The original (live-capture)
   * caller doesn't check this — a screenshot that vanished (a probe cleaning
   * up after itself) before this could read it is not worth failing a QA run
   * over — but `fetch_screenshot`'s on-demand caller needs to know, to push
   * `screenshot.unavailable` instead of leaving the phone waiting forever for
   * chunks that are never coming.
   */
  pushScreenshot(id: string, label: string, filePath: string): boolean {
    if (!this.connected) return false;
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(filePath);
    } catch {
      return false;
    }
    const total = Math.max(1, Math.ceil(bytes.length / SCREENSHOT_CHUNK_BYTES));
    for (let seq = 0; seq < total; seq++) {
      const slice = bytes.subarray(seq * SCREENSHOT_CHUNK_BYTES, (seq + 1) * SCREENSHOT_CHUNK_BYTES);
      this.push("screenshot.chunk", { id, label, mime: "image/png", seq, total, data: slice.toString("base64") });
    }
    return true;
  }

  pushScreenshotUnavailable(path: string, reason: string): void {
    if (!this.connected) return;
    this.push("screenshot.unavailable", { path, reason });
  }

  /**
   * Streams a diff to the phone in response to `fetch_diff`, chunked exactly
   * like pushScreenshot — a full-file rewrite's diff can just as easily
   * exceed the broker's per-request body cap as a screenshot can.
   */
  pushDiff(changeId: string, path: string, diffText: string): void {
    if (!this.connected) return;
    const bytes = Buffer.from(diffText, "utf-8");
    const total = Math.max(1, Math.ceil(bytes.length / SCREENSHOT_CHUNK_BYTES));
    for (let seq = 0; seq < total; seq++) {
      const slice = bytes.subarray(seq * SCREENSHOT_CHUNK_BYTES, (seq + 1) * SCREENSHOT_CHUNK_BYTES);
      this.push("diff.chunk", { changeId, path, seq, total, data: slice.toString("base64") });
    }
  }

  /** Streams one build's hand-off page in answer to `venture.fetch_handoff`, chunked like a diff. */
  /** A finished build's hand-off board (JSON), in chunks. */
  pushHandoff(runId: string, idea: string, board: string): void {
    if (!this.connected) return;
    const bytes = Buffer.from(board, "utf-8");
    const total = Math.max(1, Math.ceil(bytes.length / SCREENSHOT_CHUNK_BYTES));
    for (let seq = 0; seq < total; seq++) {
      const slice = bytes.subarray(seq * SCREENSHOT_CHUNK_BYTES, (seq + 1) * SCREENSHOT_CHUNK_BYTES);
      this.push("venture.handoff.chunk", { runId, idea, seq, total, data: slice.toString("base64") });
    }
  }

  pushHandoffUnavailable(runId: string, idea: string, reason: string): void {
    if (!this.connected) return;
    this.push("venture.handoff.unavailable", { runId, idea, reason });
  }

  pushDiffUnavailable(changeId: string, reason: string): void {
    if (!this.connected) return;
    this.push("diff.unavailable", { changeId, reason });
  }

  /**
   * Answers a `fetch_history` request. The caller re-serves the recovered
   * entries themselves via replayHistory() BEFORE calling this — each one
   * goes out as its own ordinary event, exactly like the connect-time replay
   * backlog, so a client needs no special handling for them beyond this
   * completion marker telling it the batch is done and whether to page for
   * more. `lastEventId` is omitted when the request used the legacy `after`
   * form, or when nothing was found to return. `taskId`/`missing` are only
   * ever set for a task-scoped request (`fetch_history{taskId}`).
   */
  pushHistoryFetched(
    requestedAfter: string,
    lastEventId: number | undefined,
    count: number,
    truncated: boolean,
    taskId?: string,
    missing?: boolean
  ): void {
    if (!this.connected) return;
    this.push("history.fetched", {
      requestedAfter,
      ...(lastEventId !== undefined ? { lastEventId } : {}),
      count,
      truncated,
      ...(taskId !== undefined ? { taskId } : {}),
      ...(missing ? { missing: true } : {}),
    });
  }

  /** Answers a `history.list` request — one page of the History list, newest first. */
  pushHistoryIndex(entries: TaskIndexEntry[], hasMore: boolean): void {
    if (!this.connected) return;
    this.push("history.index", { entries, hasMore });
  }

  /** Pushes an authoritative pre-reduced task snapshot for instant History hydration. */
  pushTaskSnapshot(snapshot: TaskSnapshotWire): void {
    if (!this.connected) return;
    this.lastSnapshotRev.set(snapshot.taskId, Math.max(this.lastSnapshotRev.get(snapshot.taskId) ?? 0, snapshot.rev ?? 0));
    this.lastSnapshotSentAt = Date.now();
    this.push("task.snapshot", { snapshot });
  }

  /** After a structural event: the task's snapshot goes out now (start/end) or within LIVE_SNAPSHOT_DELAY_MS, coalesced. */
  private scheduleLiveSnapshot(taskId: string, immediate: boolean): void {
    if (this.snapshotTimer && this.snapshotTimerTaskId !== taskId) {
      // A different task's snapshot is waiting: it goes first, so neither is lost.
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = undefined;
      this.sendLiveSnapshot(this.snapshotTimerTaskId!, false);
    }
    if (immediate) {
      if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
      this.snapshotTimer = undefined;
      this.sendLiveSnapshot(taskId, false);
      return;
    }
    if (this.snapshotTimer) return;
    this.snapshotTimerTaskId = taskId;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined;
      this.sendLiveSnapshot(taskId, false);
    }, LIVE_SNAPSHOT_DELAY_MS);
    this.snapshotTimer.unref?.();
  }

  /** Reads the task's snapshot from SQLite and sends it when it is newer than the last one sent (or always, when forced). */
  private sendLiveSnapshot(taskId: string, force: boolean): void {
    if (!this.connected || !this.opts.repoRoot) return;
    const snapshot = readTaskSnapshot(this.opts.repoRoot, taskId);
    if (!snapshot) return;
    if (!force && (snapshot.rev ?? 0) <= (this.lastSnapshotRev.get(taskId) ?? -1)) return;
    this.pushTaskSnapshot(snapshot);
  }

  private beginSnapshotHeartbeat(): void {
    if (this.snapshotHeartbeat) clearInterval(this.snapshotHeartbeat);
    this.snapshotHeartbeat = setInterval(() => {
      const taskId = this.status.activeTaskId;
      if (!taskId || Date.now() - this.lastSnapshotSentAt < SNAPSHOT_HEARTBEAT_MS - 1_000) return;
      this.sendLiveSnapshot(taskId, true);
    }, SNAPSHOT_HEARTBEAT_MS);
    this.snapshotHeartbeat.unref?.();
  }

  /** The full current model config — sent in response to `get_model_config`,
   *  and again after any `set_model` that was actually accepted, so the
   *  phone never has to trust its own optimistic guess about what changed. */
  pushModelConfig(roles: { role: Persona; chain: string[] }[], scope: "project" | "global", roleInfo?: RoleInfoWire[], modelFacts?: Record<string, { sees: boolean; cost: string }>): void {
    if (!this.connected) return;
    this.push("model.config", { roles, scope, ...(roleInfo ? { roleInfo } : {}), ...(modelFacts ? { modelFacts } : {}) });
  }

  /** The whole current roadmap, or null when there is none. */
  private lastRoadmapId?: string;
  pushRoadmapState(roadmap: RoadmapWire | null): void {
    if (!this.connected) return;
    const flat = roadmapStateWire(roadmap, this.lastRoadmapId);
    if (roadmap) this.lastRoadmapId = roadmap.roadmapId;
    else this.lastRoadmapId = undefined;
    // `roadmap` is the original payload and is unchanged; the flat fields beside it are what the phone's roadmap card reads.
    this.push("roadmap.state", { roadmap, ...(flat ?? {}), at: new Date().toISOString() } as unknown as Record<string, unknown>);
  }

  /** This desktop's lifetime usage — the complete current snapshot (see the
   *  `usage.totals` event's own doc comment in protocol.ts). */
  pushUsageTotals(totals: UsageTotalsWire): void {
    if (!this.connected) return;
    this.push("usage.totals", totals as unknown as Record<string, unknown>);
  }

  /** One role's candidate list, in response to `list_models`. Never chunked:
   *  even the OpenRouter catalog's full filtered set for one role (a few
   *  hundred entries at most) lands well under the broker's 1MB per-request
   *  cap as plain JSON — nowhere near what actually needs pushDiff/
   *  pushScreenshot's chunking. */
  pushModelCatalog(role: Persona, models: ModelCatalogEntry[]): void {
    if (!this.connected) return;
    this.push("model.catalog", { role, models });
  }

  pushModelCatalogUnavailable(role: Persona, reason: string): void {
    if (!this.connected) return;
    this.push("model.catalog_unavailable", { role, reason });
  }

  private deriveTaskStatusFields(
    state: RemoteStatus["state"]
  ): { taskRunning: boolean; taskStatus: "idle" | "running" | "completed" | "failed" } {
    switch (state) {
      case "planning":
      case "running":
      case "awaiting-input":
        return { taskRunning: true, taskStatus: "running" };
      case "done":
        return { taskRunning: false, taskStatus: "completed" };
      case "failed":
      case "aborted":
        return { taskRunning: false, taskStatus: "failed" };
      case "idle":
      default:
        return { taskRunning: false, taskStatus: "idle" };
    }
  }

  /** `persist: false` for a heartbeat that only refreshes a moving number (the live token count): sent, never written to history. */
  updateStatus(patch: Partial<RemoteStatus>, opts?: { persist?: boolean }): void {
    const nextState = patch.state ?? this.status.state;
    const derived = this.deriveTaskStatusFields(nextState);
    const nextRunning = patch.taskRunning ?? derived.taskRunning;
    const nextTaskId = patch.taskId ?? this.status.taskId;
    if (!nextRunning && (nextState === "done" || nextState === "failed" || nextState === "aborted") && nextTaskId) {
      this.lastCompletedTaskId = nextTaskId;
    }
    const activeTaskId =
      patch.activeTaskId !== undefined
        ? patch.activeTaskId
        : nextRunning && nextTaskId
          ? nextTaskId
          : null;
    this.status = {
      ...this.status,
      ...patch,
      taskRunning: nextRunning,
      taskStatus: patch.taskStatus ?? derived.taskStatus,
      activeTaskId,
      lastCompletedTaskId: patch.lastCompletedTaskId !== undefined ? patch.lastCompletedTaskId : this.lastCompletedTaskId,
      updatedAt: new Date().toISOString(),
    };
    this.push("status", { status: this.status }, opts);
  }

  /**
   * Emit an explicit terminal task-completion event (`task.end` with `type: "task_end"`,
   * `status: "completed" | "failed" | "stopped"`, final phase counts, tokens, and cost),
   * reconcile status heartbeat fields (`taskRunning: false`, `taskStatus`), and immediately
   * flush to the broker without waiting for the periodic timer tick.
   */
  async emitTaskEnd(opts: {
    taskId: string;
    state: "done" | "failed" | "aborted";
    phasesCompleted: number;
    totalPhases: number;
    tokens: number;
    cost?: number;
  }): Promise<void> {
    if (!this.connected) return;
    const status: "completed" | "failed" | "stopped" =
      opts.state === "done" ? "completed" : opts.state === "aborted" ? "stopped" : "failed";
    this.push("task.end", {
      type: "task_end",
      status,
      taskId: opts.taskId,
      state: opts.state,
      phasesCompleted: opts.phasesCompleted,
      totalPhases: opts.totalPhases,
      tokens: opts.tokens,
      tokensUsed: opts.tokens,
      ...(opts.cost !== undefined ? { cost: opts.cost, costUsd: opts.cost } : {}),
    });
    if (opts.taskId) {
      this.lastCompletedTaskId = opts.taskId;
    }
    this.updateStatus({
      taskId: opts.taskId,
      state: opts.state,
      taskRunning: false,
      taskStatus: opts.state === "done" ? "completed" : "failed",
      activeTaskId: null,
      lastCompletedTaskId: this.lastCompletedTaskId,
      tokensUsed: opts.tokens,
      ...(opts.cost !== undefined ? { costUsd: opts.cost } : {}),
    });
    await this.flush();
  }

  askQuestion(q: PendingQuestion): void {
    this.status.pendingQuestions = [...this.status.pendingQuestions.filter((p) => p.id !== q.id), phoneQuestionView(q)];
    this.updateStatus({ state: "awaiting-input" });
  }

  resolveQuestion(id: string): void {
    this.status.pendingQuestions = this.status.pendingQuestions.filter((p) => p.id !== id);
    this.updateStatus({ state: this.status.pendingQuestions.length ? "awaiting-input" : "running" });
  }

  /**
   * Fire-and-forget: ask the broker to push a "question"/"done" FCM
   * notification to the paired phone (the kinds are in PushKind), for whenever it isn't actively
   * watching the live event stream. Never awaited by the caller — a push
   * failing or timing out must never block or fail the run itself.
   */
  notify(kind: PushKind): void {
    if (!this.connected || !this.agentToken) return;
    void fetch(`${this.base()}/v1/push/notify`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.agentToken}` },
      body: JSON.stringify({ sessionId: this.sessionId, kind }),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {});
  }

  private drainOutboxBatch(): Envelope[] {
    const batch: Envelope[] = [];
    let bytes = 0;
    while (this.outbox.length > 0 && batch.length < 100) {
      const nextSize = this.outbox[0].data.length;
      // Always take at least one event even if it alone busts the budget
      // (shouldn't happen at this chunk size, but must never stall).
      if (batch.length > 0 && bytes + nextSize > MAX_BATCH_BYTES) break;
      batch.push(this.outbox.shift()!);
      bytes += nextSize;
    }
    return batch;
  }

  private inFlightFlush?: Promise<void>;

  private async flushOneBatch(timeoutMs = 15_000): Promise<boolean> {
    if (this.stopped) return false;
    if (this.outbox.length === 0 && !this.telemetry.pending) return true;
    const batch = this.drainOutboxBatch();
    const metrics = this.telemetry.drain();
    try {
      const res = await fetch(`${this.base()}/v1/events`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.agentToken}` },
        body: JSON.stringify({ sessionId: this.sessionId, events: batch, ...(metrics ? { metrics } : {}) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const endedBy = await this.endedReasonOf(res);
      if (endedBy !== undefined) {
        await this.handleEnded(endedBy);
        return false;
      }
      if (!res.ok) {
        // Non-2xx (500/502/503/429/413): re-queue so events and metrics are not silently dropped.
        // Exception: a single event rejected with 413 Payload Too Large would wedge the queue forever.
        if (res.status === 413 && batch.length <= 1) {
          console.warn(`[REMOTE] ⚠️ Dropping oversized event rejected with HTTP 413 (${batch[0]?.data.length ?? 0} bytes).`);
          this.telemetry.restore(metrics);
        } else {
          this.outbox.unshift(...batch);
          this.telemetry.restore(metrics);
        }
        this.flushFailures++;
        return false;
      }
      this.flushFailures = 0;
      return true;
    } catch {
      // Put them back; a dropped network must not lose events.
      this.outbox.unshift(...batch);
      this.telemetry.restore(metrics);
      this.flushFailures++;
      return false;
    }
  }

  /**
   * Immediately flush all currently queued events/metrics to the broker without waiting
   * for the periodic 900ms flush timer. Coalesces with any in-flight flush and never throws.
   */
  async flush(): Promise<void> {
    if (!this.connected || this.stopped) return;
    if (this.inFlightFlush) {
      await this.inFlightFlush.catch(() => {});
    }
    if (this.stopped || (this.outbox.length === 0 && !this.telemetry.pending)) return;
    const run = (async () => {
      const deadline = Date.now() + 5_000;
      while (!this.stopped && (this.outbox.length > 0 || this.telemetry.pending) && Date.now() < deadline) {
        const ok = await this.flushOneBatch(Math.max(1_000, deadline - Date.now()));
        if (!ok) break;
      }
    })();
    this.inFlightFlush = run;
    try {
      await run;
    } finally {
      if (this.inFlightFlush === run) this.inFlightFlush = undefined;
    }
  }

  private beginFlushing(): void {
    const tick = async () => {
      if (this.stopped) return;
      if (this.outbox.length > 0 || this.telemetry.pending) {
        if (!this.inFlightFlush) {
          const run = this.flushOneBatch(15_000).then(() => {});
          this.inFlightFlush = run;
          try {
            await run;
          } finally {
            if (this.inFlightFlush === run) this.inFlightFlush = undefined;
          }
        }
      }
      if (this.stopped) return;
      const nextDelay =
        this.flushFailures === 0
          ? 900
          : Math.min(15_000, 900 * Math.pow(2, Math.min(this.flushFailures, 5)));
      this.flushTimer = setTimeout(tick, nextDelay);
      this.flushTimer.unref?.();
    };
    void tick();
  }

  // -------------------------------------------------------------- inbound

  private beginPolling(): void {
    const tick = async () => {
      if (this.stopped) return;
      const pollAbort = new AbortController();
      this.pollAbort = pollAbort;
      try {
        const signal =
          typeof AbortSignal.any === "function"
            ? AbortSignal.any([pollAbort.signal, AbortSignal.timeout(40_000)])
            : pollAbort.signal;
        const res = await fetch(
          `${this.base()}/v1/commands?sessionId=${encodeURIComponent(this.sessionId)}`,
          {
            headers: { authorization: `Bearer ${this.agentToken}` },
            signal,
          }
        );
        if (this.stopped) return;
        if (res.ok) {
          const body: any = await res.json();
          if (body.ended) {
            await this.handleEnded(String(body.ended));
            return;
          }
          for (const env of body.commands ?? []) this.handleEnvelope(env);
          // A phone just paired: send this terminal's identity again, in case the first copy aged out of the relay's queue.
          const paired = Boolean(body.paired);
          if (paired && !this.wasPaired) {
            this.pushHello();
            this.handlers?.onPhonePaired?.();
          }
          this.wasPaired = paired;
          this.failures = 0;
          this.unauthorizedPolls = 0;
        } else {
          this.failures++;
          // The broker answers 401 for both a bad token and a session it
          // does not have. A restart is covered by its persisted state, so a
          // long unbroken run of them means the relay lost this session
          // (wiped disk, rebuilt VM): say so instead of retrying silently.
          if (res.status === 401) {
            const endedBy = await this.endedReasonOf(res);
            if (endedBy !== undefined) {
              await this.handleEnded(endedBy);
              return;
            }
            this.unauthorizedPolls++;
            if (this.unauthorizedPolls === UNAUTHORIZED_POLLS_BEFORE_WARNING) {
              console.warn(
                `[REMOTE] ⚠️ The relay no longer recognises this session. Run /remote-control to pair your phone again.`
              );
            }
            if (this.unauthorizedPolls >= UNAUTHORIZED_POLLS_BEFORE_STOP) {
              this.stopped = true;
              if (this.flushTimer) clearTimeout(this.flushTimer);
              return;
            }
          } else {
            this.unauthorizedPolls = 0;
          }
        }
      } catch {
        if (this.stopped) return;
        this.failures++;
      } finally {
        if (this.pollAbort === pollAbort) this.pollAbort = undefined;
      }

      if (this.stopped) return;
      const delay = this.failures === 0 ? 0 : POLL_BACKOFF_MS[Math.min(this.failures - 1, POLL_BACKOFF_MS.length - 1)];
      this.pollTimer = setTimeout(tick, delay);
      this.pollTimer.unref?.();
    };
    void tick();
  }

  /**
   * Decrypt and dispatch one command. Anything that fails to decrypt is
   * discarded silently: only a holder of the session key can issue commands,
   * so a compromised broker cannot forge one.
   */
  private handleEnvelope(env: Envelope): void {
    let cmd: RemoteCommand;
    try {
      cmd = open<RemoteCommand>(this.key, env);
    } catch {
      console.warn(`[REMOTE] ⚠️ Discarded a command that failed authentication.`);
      return;
    }

    if (!cmd?.id || this.seenCommands.has(cmd.id)) return; // replay guard
    this.seenCommands.add(cmd.id);
    // Evict the OLDEST entries once over the cap (a Set preserves insertion
    // order in JS) rather than clearing everything at once — a full clear
    // left every command from before the reset replayable again the instant
    // the cap was hit, defeating the guard for the next 1000 commands.
    while (this.seenCommands.size > 1000) {
      const oldest = this.seenCommands.values().next().value;
      if (oldest === undefined) break;
      this.seenCommands.delete(oldest);
    }

    const verb = cmd.payload?.verb as RemoteVerb["verb"];
    if (!this.isPermitted(verb)) {
      const reason = String(verb).startsWith("venture.")
        ? "A venture can't be started from this link. On the computer, start YIMPIM normally, turn Venture Studio on with /venture on, then try again."
        : `"${verb}" is not enabled for this run`;
      console.warn(`[REMOTE] ⚠️ Refused verb "${verb}" (not enabled for this run).`);
      // Structured, not just the console line above — a phone that sent this
      // needs to detect its OWN message was rejected specifically (to
      // restore the composer text and explain why), not just see one more
      // line in a scrolling log it might not be looking at.
      this.push("command.refused", { verb, reason });
      return;
    }

    const p = cmd.payload;

    // Liveness probe, answered before the audit/echo below on purpose: a ping
    // must leave no trace — no console audit line, and no durable
    // command.accepted (which would get an eventId, show up in fetch_history,
    // and read as activity). The pong itself is already unpersisted
    // (NOT_PERSISTED_KINDS). It stays in seq order with the rest of the outbox:
    // seqs are fixed at push time, and a pong that jumped the queue would make
    // the phone see a gap and then skip the queued events below its cursor.
    if (p.verb === "ping") {
      this.push("pong", {});
      // Snap-to-truth on foreground wake-up / liveness ping: push the
      // authoritative SQLite `task.snapshot` (unpersisted, leaves zero trace)
      // for the active or most recently completed task so a phone waking from
      // Android Doze reconciles in a single message even if events were dropped.
      const snapTaskId = this.status.activeTaskId || this.lastCompletedTaskId;
      if (this.opts.repoRoot && snapTaskId) {
        const snapshot = readTaskSnapshot(this.opts.repoRoot, snapTaskId);
        if (snapshot) {
          this.pushTaskSnapshot(snapshot);
        }
      }
      return;
    }

    // Guard against stale cross-session gap-recovery cursors (e.g., a phone reconnecting
    // with afterEventId from a prior session before this session has emitted any task events,
    // or with an afterEventId past this session's current nextEventId - 1). Ignore the stale
    // cursor without acknowledging/replaying it and emit a clean status snapshot instead.
    if (
      (p.verb === "fetch_history" || p.verb === "history_replay") &&
      p.taskId === undefined
    ) {
      const latestEventId = this.nextEventId - 1;
      const isStaleCursor =
        typeof p.afterEventId === "number" &&
        p.afterEventId > 0 &&
        (!this.hasEmittedTaskEvents || p.afterEventId > latestEventId);
      if (isStaleCursor) {
        logLocal(
          `[REMOTE] Ignoring stale ${p.verb} gap-recovery cursor afterEventId=${p.afterEventId} ` +
            `(session hasEmittedTaskEvents=${this.hasEmittedTaskEvents}, latestEventId=${latestEventId}); emitting fresh session status.`
        );
        this.updateStatus({});
        this.pushHello();
        return;
      }

      // Fresh session (`!this.hasEmittedTaskEvents`, e.g. afterEventId 0 / omitted)
      // or already caught up (`afterEventId >= latestEventId` with zero events to
      // replay): immediately emit a clean status snapshot and an empty
      // `history.fetched` completion marker so the phone clears its sync indicator
      // right away without replaying stale cross-session events.
      const isEmptyReplay =
        !this.hasEmittedTaskEvents ||
        (typeof p.afterEventId === "number" && p.afterEventId >= latestEventId);
      if (isEmptyReplay) {
        logLocal(
          `[REMOTE] Answering empty ${p.verb} request (afterEventId=${p.afterEventId ?? 0}, ` +
            `latestEventId=${latestEventId}) with immediate snapshot and completion marker.`
        );
        this.updateStatus({});
        this.pushHello();
        this.pushHistoryFetched(
          p.after ?? "",
          typeof p.afterEventId === "number" && p.afterEventId > 0 ? p.afterEventId : undefined,
          0,
          false,
        );
        return;
      }
    }

    // Every remote action is echoed locally, so the terminal is always an
    // audit log — with the actual content, not just the verb name, since
    // "received: answer" tells you nothing about what was answered.
    // Attachment chunks are the one exception: a completed upload already
    // gets its own one-line summary in the "attach" case below, so logging
    // this generic line per chunk too would mean 50+ near-duplicate lines
    // for one file instead of one.
    // Same reasoning as the console.log above: a completed attach already
    // gets its own one-line summary ("attach.done"/"attach.rejected") once
    // the whole file lands, so pushing "command.accepted" per chunk too
    // means 50+ near-duplicate lines in the phone's activity feed for one
    // image instead of one.
    // The echo is for the terminal only: the phone knows what it just did (and gets command.accepted). Mirrored, it put the phone's
    // own prompt back into whatever worker was running, and filled worker consoles with passive views (browsing History, a diff).
    // A hold repeats while someone is typing: not worth a line or an echo each time.
    if (p.verb !== "attach" && p.verb !== "hold_question" && p.verb !== "step_done") {
      logLocal(`[REMOTE] 📱 ${describePhoneCommand(p)}`);
      this.push("command.accepted", phoneCommandEcho(p, this.opts.redactLogs, this.status.taskId));
    }

    this.telemetry.observeCommand(p.verb);

    switch (p.verb) {
      case "abort":
        this.handlers?.onAbort(p.reason);
        break;
      case "answer":
        this.handlers?.onAnswer(p.questionId, p.answer);
        break;
      case "approve":
        this.handlers?.onAnswer(p.questionId, "");
        break;
      case "reject":
        this.handlers?.onAnswer(p.questionId, p.reason ?? "rejected");
        break;
      case "hold_question":
        this.handlers?.onHoldQuestion?.(p.questionId);
        break;
      case "step_done":
        this.handlers?.onStepDone?.(p.step, p.done !== false);
        break;
      case "message":
        this.handlers?.onMessage(p.text);
        break;
      case "attach":
        try {
          const done = this.uploads?.accept(p);
          if (done) {
            console.log(`[REMOTE] 📎 Received ${done.name} (${(done.bytes / 1024).toFixed(0)} KB)`);
            this.handlers?.onAttach(done.filePath, done.name);
            this.push("attach.done", { name: done.name, bytes: done.bytes, taskId: this.status.taskId || undefined });
          }
        } catch (err: any) {
          console.log(`[REMOTE] 📎 Upload rejected: ${err.message}`);
          this.push("attach.rejected", { reason: err.message });
        }
        break;
      case "fetch_diff":
        this.handlers?.onFetchDiff(p.changeId);
        break;
      case "fetch_history":
      case "history_replay":
        this.handlers?.onFetchHistory({ after: p.after, afterEventId: p.afterEventId, taskId: p.taskId });
        break;
      case "history.list":
        this.handlers?.onHistoryList(Math.min(p.limit ?? 50, 100), p.beforeTaskId);
        break;
      case "fetch_screenshot":
        this.handlers?.onFetchScreenshot(p.path);
        break;
      case "venture.fetch_handoff":
        this.handlers?.onFetchHandoff?.(String(p.runId ?? ""), String(p.idea ?? ""));
        break;
      case "venture.start":
        this.handlers?.onVentureStart?.({ budget: p.budget, buildBudget: p.buildBudget, maxBuilds: p.maxBuilds, ideasOnly: p.ideasOnly, topic: p.topic, topicId: p.topicId, buildFrom: p.buildFrom });
        break;
      case "venture.cancel_start":
        this.handlers?.onVentureCancelStart?.();
        break;
      case "venture.task":
        this.handlers?.onVentureTask?.({ runId: String(p.runId ?? ""), idea: String(p.idea ?? ""), text: String(p.text ?? ""), allowance: p.allowance });
        break;
      case "venture.shelf":
        this.handlers?.onVentureShelf?.();
        break;
      case "venture.topics":
        this.handlers?.onVentureTopics?.();
        break;
      case "venture.topic_add":
        this.handlers?.onVentureTopicAdd?.({ text: String(p.text ?? ""), tags: Array.isArray(p.tags) ? p.tags.slice(0, 6).map((t: unknown) => String(t)) : [] });
        break;
      case "venture.rename":
        this.handlers?.onVentureRename?.({ runId: String(p.runId ?? ""), idea: String(p.idea ?? ""), name: String(p.name ?? "") });
        break;
      case "get_model_config":
        this.handlers?.onGetModelConfig();
        break;
      case "get_roadmap":
        this.handlers?.onGetRoadmap?.();
        break;
      case "get_usage":
        this.handlers?.onGetUsage();
        break;
      case "list_models":
        this.handlers?.onListModels(p.role, p.exclude);
        break;
      case "set_model":
        this.handlers?.onSetModel(p.role, p.chain);
        break;
    }
  }

  private isPermitted(verb: string): boolean {
    if (ALWAYS_ALLOWED.includes(verb as any)) return true;
    if (["answer", "approve", "reject", "message"].includes(verb)) return this.opts.allowAnswer;
    // Reference material is inert data, gated with the same consent as answering.
    if (verb === "attach") return this.opts.allowAnswer;
    // Actually changing a model chain is a real write, same consent tier as
    // answering a question — get_model_config/list_models (pure reads) are
    // in ALWAYS_ALLOWED above and never reach this check.
    if (verb === "set_model") return this.opts.allowAnswer;
    // Writes to the project's own to-do list: the same consent as answering.
    if (verb === "step_done") return this.opts.allowAnswer;
    // Starting a venture, working on an idea's floor and renaming an idea spend money or change files: the same consent as a message.
    // A venture run's own link (allowAnswer false) is never one a new run can be started from.
    if (verb === "venture.start" || verb === "venture.task" || verb === "venture.rename" || verb === "venture.topic_add") return this.opts.allowAnswer;
    return false;
  }

  // --------------------------------------------------------------- teardown

  async stop(reason: string): Promise<void> {
    if (this.stopped) return;
    // Never durably persisted (session.end is in NOT_PERSISTED_KINDS, push's
    // own single choke point for that) -- it describes THIS ephemeral broker
    // session's teardown, not anything about the actual task, and replaying
    // it into a future, still-very-much-alive session would wrongly tell
    // that brand-new session to discard its own credentials and stop
    // polling. Still delivered live here, in case a phone is watching this
    // exact session right now and can use the signal.
    this.push("session.end", { reason });

    // Cancel timers and any in-flight 40s command long-poll immediately so teardown never hangs.
    this.stopped = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    if (this.snapshotHeartbeat) clearInterval(this.snapshotHeartbeat);
    this.pollAbort?.abort();

    // Best-effort final flush respecting MAX_BATCH_BYTES and the 100-event cap, within a bounded deadline.
    const flushDeadline = Date.now() + 4_000;
    while ((this.outbox.length > 0 || this.telemetry.pending) && Date.now() < flushDeadline) {
      const batch = this.drainOutboxBatch();
      const metrics = this.telemetry.drain();
      const remainingMs = Math.max(500, flushDeadline - Date.now());
      try {
        const res = await fetch(`${this.base()}/v1/events`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.agentToken}` },
          body: JSON.stringify({
            sessionId: this.sessionId,
            events: batch,
            ...(metrics ? { metrics } : {}),
          }),
          signal: AbortSignal.timeout(remainingMs),
        });
        if (!res.ok) break;
      } catch {
        break;
      }
    }

    // Delete the session on the broker right now rather than leaving it for
    // the 12h TTL sweep — otherwise a re-pairing agent's OLD session keeps
    // showing up in /healthz, and a phone still holding its old token can
    // keep polling it, indefinitely.
    try {
      await fetch(`${this.base()}/v1/unregister`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.agentToken}` },
        body: JSON.stringify({ sessionId: this.sessionId }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {}
    removeActiveSession(this.sessionId);
  }
}
