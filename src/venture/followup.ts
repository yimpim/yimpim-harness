/**
 * A task on one idea's floor, after its first build: "add the pricing page", "write the marketing dossier", "build a proof of the dashboard".
 * It runs as an ordinary harness task in that idea's own folder, starting from the idea's dossier, and spends only the allowance the person
 * gave when they sent it. Its cost goes on that idea's own line in the run's ledger, and the floor shows it building like any other build.
 */
import path from "node:path";
import { Feed, type FeedEvent } from "./feed.js";
import { readRollup, RunLedger } from "./ledger.js";
import { readCandidates } from "./candidates.js";
import { followUpTask, ideaDir } from "./phone.js";
import { buildPrototype, childEnv, sweepWorkspace } from "./sandbox.js";
import { redactOutbound } from "../outputRedaction.js";
import { writeBuildToLedger } from "./runner.js";
import { writeBoard, type Shots } from "./board.js";

export interface FollowUpOptions {
  outDir: string;
  runId: string;
  idea: string;
  text: string;
  /** Dollars this task may spend, as the person set them. */
  allowance: number;
  log: (line: string) => void;
  stopReason?: () => string | undefined;
  onFeed?: (e: FeedEvent & { at: string }) => void;
  /** Test seam: the build runner. */
  build?: typeof buildPrototype;
  /** When set, a task that changed the site writes its hand-off board again (with new pictures when true), so a phone sees what it did. */
  board?: { screenshot: boolean; capture?: (dir: string) => Promise<Shots> };
}

export type FollowUpResult = { ok: boolean; spent: number; reason?: string };

export async function runFollowUp(o: FollowUpOptions): Promise<FollowUpResult> {
  const dir = ideaDir(o.outDir, o.runId, o.idea);
  if (!dir) return { ok: false, spent: 0, reason: "That idea has no folder here." };
  const runDir = path.join(path.resolve(o.outDir), o.runId);
  const saved = readCandidates(runDir);
  const cand = saved?.candidates.find((c) => c.slug === o.idea);
  if (!saved || !cand) return { ok: false, spent: 0, reason: "That idea is not in this venture's saved candidates." };
  if (!(o.allowance >= 0.5 && o.allowance <= 500)) return { ok: false, spent: 0, reason: "The allowance must be from $0.50 to $500." };
  const floor = Math.max(1, saved.candidates.filter((c) => c.clearedBar || c.built).findIndex((c) => c.slug === o.idea) + 1);
  const feed = new Feed(runDir, o.onFeed);
  const ledger = RunLedger.forRun(runDir);
  const emitCost = (): void => {
    const roll = readRollup(runDir);
    if (roll) feed.emit({ type: "cost", discovery: roll.discovery, build: roll.build });
  };
  try {
    o.log(`[VENTURE] Working on ${cand.name} (floor ${floor}) with up to $${o.allowance.toFixed(2)}.`);
    feed.emit({ type: "build_started", idea: o.idea, floor, allowance: o.allowance });
    feed.emit({ type: "role", role: "builder", state: "start", idea: o.idea });
    const lines: string[] = [];
    const built = await (o.build ?? buildPrototype)({
      dir,
      task: followUpTask(cand, o.text),
      limitUsd: o.allowance,
      shouldStop: () => o.stopReason?.(),
      onLine: (line) => {
        lines.push(line);
        if (lines.length > 4000) lines.splice(0, 1000);
      },
      env: childEnv(dir),
    });
    writeBuildToLedger(ledger, o.idea, built);
    feed.emit({ type: "role", role: "builder", state: "end", idea: o.idea });
    feed.emit({ type: "build_finished", idea: o.idea, floor, ok: built.ok, cost: built.spent });
    emitCost();
    try {
      const fs = await import("node:fs");
      const logFile = path.join(dir, ".venture", `followup-${Date.now()}.log`);
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.writeFileSync(logFile, redactOutbound(lines.join("\n")));
    } catch {
      // the log is a convenience
    }
    sweepWorkspace(dir);
    if (built.ok && o.board) {
      try {
        const made = await writeBoard({ candidate: cand, dir, rollup: readRollup(runDir), runId: o.runId, screenshot: o.board.screenshot, ...(o.board.capture ? { capture: o.board.capture } : {}) });
        feed.emit({ type: "handoff_ready", idea: o.idea, file: made.file, bytes: made.bytes });
      } catch {
        // the board is a convenience: the task itself is done
      }
    }
    o.log(`[VENTURE] ${cand.name}: ${built.ok ? "done" : `stopped (${built.stopped ?? `exit ${built.exitCode}`})`} for $${built.spent.toFixed(2)}.`);
    return built.ok ? { ok: true, spent: built.spent } : { ok: false, spent: built.spent, reason: built.stopped ?? `exit ${built.exitCode}` };
  } finally {
    ledger.close();
  }
}
