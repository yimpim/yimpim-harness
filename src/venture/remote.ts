/**
 * Puts a venture run on the phone link: the run registers as its own terminal session, its feed goes out as `venture.*` events, and a
 * phone may ask for a finished build's hand-off page. It can watch and fetch; it cannot start, stop or change anything.
 */
import os from "node:os";
import path from "node:path";
import { provisionRelay, RelayUnavailable } from "../remote/autoRelay.js";
import { getValidProToken } from "../remote/auth.js";
import { RemoteSession, type RemoteHandlers } from "../remote/client.js";
import type { FeedEvent } from "./feed.js";
import { readHandoff, toWire, type WireEvent } from "./wire.js";

export interface VentureLink {
  /** Give each feed line to the phone. Safe to call whether or not a phone has paired. */
  onFeed(e: FeedEvent & { at: string }): void;
  pairingUrl: string;
  close(): Promise<void>;
}

export interface LinkOptions {
  runId: string;
  outDir: string;
  log: (line: string) => void;
  shareHostname?: boolean;
  /** Offered only when this machine has no Pro link yet. */
  confirmLink?: () => Promise<boolean>;
  /** Draws the pairing code. */
  showPairing?: (url: string) => Promise<void>;
  /** How long to wait for a phone to pair before the run goes on without one (0: do not wait). */
  waitForPairMs?: number;
}

/** The feed lines worth sending again to a phone that pairs part-way through: each one only restates something, so a repeat changes nothing. */
const RESTATES = new Set(["venture.stage", "venture.cost", "venture.idea_cleared_bar", "venture.build_started", "venture.build_finished", "venture.handoff_ready", "venture.run_started", "venture.build_phase", "venture.artifact", "venture.build_judged", "venture.funnel"]);

/** How many of a build's events are kept to tell a phone that pairs late. */
const FLOOR_REPLAY = 300;

export class VentureWire {
  private readonly known = new Set<string>();
  /** The latest of each restating event, by kind and the idea it is about. */
  private readonly latest = new Map<string, WireEvent>();
  /** What the roles did, in order and bounded: a phone that pairs part-way through is told it, so its folders are not empty. */
  private readonly activity: WireEvent[] = [];
  /** What each build did, in order and bounded, so a phone that pairs part-way through can draw the floors as they stand. */
  private readonly floors = new Map<string, WireEvent[]>();

  constructor(private readonly push: (kind: string, payload: Record<string, unknown>) => void, readonly runId: string) {
    this.known.add(runId);
  }

  get runs(): ReadonlySet<string> {
    return this.known;
  }

  send(e: FeedEvent): void {
    const wire = toWire(this.runId, e);
    if (!wire) return;
    if (RESTATES.has(wire.kind)) this.latest.set(`${wire.kind}:${String(wire.payload.idea ?? "")}:${String(wire.payload.path ?? "")}:${String(wire.payload.round ?? "")}`, wire);
    if (wire.kind === "venture.activity") this.activity.push(wire), this.activity.length > 60 && this.activity.shift();
    if (wire.kind === "venture.floor_event") {
      const list = this.floors.get(String(wire.payload.idea)) ?? [];
      list.push(wire);
      if (list.length > FLOOR_REPLAY) list.shift();
      this.floors.set(String(wire.payload.idea), list);
    }
    this.push(wire.kind, wire.payload);
  }

  /** What a newly paired phone needs to catch up. Roles are not repeated: they are only ever a moment in time. */
  catchUp(): void {
    for (const w of this.latest.values()) this.push(w.kind, w.payload);
    for (const w of this.activity) this.push(w.kind, w.payload);
    for (const list of this.floors.values()) for (const w of list) this.push(w.kind, w.payload);
  }
}

export async function connectVentureLink(o: LinkOptions): Promise<VentureLink | null> {
  let relay;
  try {
    relay = await provisionRelay({ log: o.log, ...(o.confirmLink ? { confirmLinkFlow: o.confirmLink } : {}) });
  } catch (err) {
    o.log(`[VENTURE] The phone link is not available: ${(err as Error).message}`);
    if (err instanceof RelayUnavailable) for (const g of err.guidance) o.log(`          ${g}`);
    return null;
  }
  const session = new RemoteSession({ brokerUrl: relay.url, allowAnswer: false, redactLogs: true, leaseToken: getValidProToken() ?? undefined });
  const wire = new VentureWire((kind, payload) => session.push(kind, payload), o.runId);
  const refuse = (verb: string, reason: string): void => session.push("command.refused", { verb, reason });
  let paired: () => void = () => undefined;
  const pairedOnce = new Promise<void>((resolve) => (paired = resolve));
  const handlers: RemoteHandlers = {
    onAbort: () => refuse("abort", "A venture run cannot be stopped from the phone yet."),
    onAnswer: () => refuse("answer", "A venture run asks no questions."),
    onAttach: () => undefined,
    onMessage: () => refuse("message", "A venture run takes no messages."),
    onFetchDiff: () => undefined,
    onFetchHistory: () => undefined,
    onHistoryList: () => undefined,
    onFetchScreenshot: () => undefined,
    onGetModelConfig: () => undefined,
    onGetUsage: () => undefined,
    onListModels: () => undefined,
    onSetModel: () => refuse("set_model", "Models cannot be changed during a venture run."),
    onFetchHandoff: (runId, idea) => {
      const got = readHandoff(o.outDir, wire.runs, runId, idea);
      if ("board" in got) session.pushHandoff(runId, idea, got.board);
      else session.pushHandoffUnavailable(runId, idea, got.reason);
    },
    onPhonePaired: () => {
      wire.catchUp();
      paired();
    },
  };
  let pairingUrl: string;
  try {
    pairingUrl = await session.start(o.runId, "venture", handlers, {
      repoName: "Venture run",
      projectName: path.basename(path.resolve(o.outDir, "..")).slice(0, 120),
      platform: process.platform,
      ...(o.shareHostname === false ? {} : { hostname: os.hostname().slice(0, 120) }),
      purpose: "venture",
    });
  } catch (err) {
    o.log(`[VENTURE] The phone link could not be started: ${(err as Error).message}`);
    await relay.stop().catch(() => undefined);
    return null;
  }
  await o.showPairing?.(pairingUrl);
  if ((o.waitForPairMs ?? 0) > 0) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([pairedOnce, new Promise<void>((resolve) => (timer = setTimeout(resolve, o.waitForPairMs)))]);
    if (timer) clearTimeout(timer);
  }
  return {
    onFeed: (e) => wire.send(e),
    pairingUrl,
    close: async () => {
      await session.flush().catch(() => undefined);
      await session.stop("run finished").catch(() => undefined);
      await relay.stop().catch(() => undefined);
    },
  };
}
