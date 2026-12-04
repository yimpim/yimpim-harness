/**
 * `events.jsonl` in the run folder: one JSON object a line, appended as the run goes, so anything that wants to follow a run (a viewer,
 * a script) can read it while it is happening. Plain facts only: what stage the run is in, what each judge scored, what each part cost.
 * It carries no secrets: every line goes through the same redaction as the run's other files.
 */
import fs from "node:fs";
import path from "node:path";
import { redactDeep } from "../outputRedaction.js";

import type { BuildUsage } from "./buildProgress.js";

export type FeedEvent =
  | { type: "run_started"; budget: number; buildBudget?: number; mode: "discovery" | "build" }
  | { type: "stage"; stage: "discovery" | "build" | "launch" | "done" }
  | { type: "judge_scored"; round: number; judge: string; idea: string; feasibility: number; willingnessToPay: number; differentiation: number }
  | { type: "idea_cleared_bar"; idea: string; name: string; round: number }
  | { type: "build_started"; idea: string; floor: number; allowance: number }
  | { type: "build_finished"; idea: string; floor: number; ok: boolean; cost: number }
  | { type: "build_judged"; idea: string; ok: boolean; issues: number }
  | { type: "cost"; discovery: number; build: Record<string, number>; roles?: Record<string, number>; /** Tokens each running or finished build has used, by slug. */ buildTokens?: Record<string, number>; /** What each build has spent on checking (QA), by slug: the rest of its cost is the writing. */ buildQa?: Record<string, number> }
  /** A build moved between writing code and checking it. */
  | { type: "build_phase"; idea: string; phase: "code" | "qa" }
  /** A file of a build's story appeared or grew: only its name and size, never its content. */
  | { type: "artifact"; idea: string; role: "builder" | "qa"; path: string; bytes: number }
  /** One line of what a role did, for the phone to show when its folder is opened. */
  | { type: "activity"; role: "scout" | "inventor" | "judge" | "builder" | "launch_writer"; text: string; idea?: string }
  | { type: "investment"; amount: number; cap: number }
  | { type: "role"; role: "scout" | "inventor" | "judge" | "builder" | "launch_writer"; state: "start" | "end"; idea?: string }
  | { type: "handoff_ready"; idea: string; file: string; bytes: number };

export class Feed {
  /** What each build that is running (or has run) has used so far, by slug: every cost line the feed reports includes it, so a build's cost does not drop back to zero between reports. */
  readonly live = new Map<string, BuildUsage>();
  private readonly file: string;

  constructor(runDir: string, private readonly onEvent?: (e: FeedEvent & { at: string }) => void) {
    this.file = path.join(runDir, "events.jsonl");
  }

  emit(e: FeedEvent): void {
    const line = { at: new Date().toISOString(), ...e };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, `${JSON.stringify(redactDeep(line))}\n`);
    } catch {
      // a viewer missing a line is no reason to stop a run
    }
    try {
      this.onEvent?.(line as FeedEvent & { at: string });
    } catch {
      // a listener that throws is ignored
    }
  }
}
