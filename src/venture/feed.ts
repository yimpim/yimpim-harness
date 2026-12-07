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
  | { type: "build_judged"; idea: string; ok: boolean; issues: number; /** The first few things the Build Judge found, worded as short plain lines. */ found?: string[]; /** A finding the builder answered as fixed fails the same check again: a person decides it. */ needsEyes?: boolean }
  /** One thing the build itself did, in the events a phone already understands for a normal task: a worker starting or ending, a file changed, a check, a phase. */
  | { type: "floor_event"; idea: string; kind: string; payload: Record<string, unknown> }
  /** The funnel of one round, said as soon as the judges have finished: what was found, proposed, scored and kept or dropped, and why. */
  | { type: "funnel"; round: number; bar: number; posts: number; proposed: number; ideas: FunnelIdea[] }
  | { type: "cost"; discovery: number; build: Record<string, number>; roles?: Record<string, number>; /** Tokens each running or finished build has used, by slug. */ buildTokens?: Record<string, number>; /** What each build has spent on checking (QA), by slug: the rest of its cost is the writing. */ buildQa?: Record<string, number>; /** What the Planner has spent writing each build's spec, by slug: counted inside the build's cost. */ buildPlan?: Record<string, number> }
  /** A build moved between writing code and checking it. */
  | { type: "build_phase"; idea: string; phase: "plan" | "code" | "qa" | "repair" | "recheck"; /** Which repair pass, counted from 1, while the phase is `repair`. */ pass?: number }
  /** A file of a build's story appeared or grew: only its name and size, never its content. */
  | { type: "artifact"; idea: string; role: "planner" | "builder" | "qa" | "launch"; path: string; bytes: number }
  /** One line of what a role did, for the phone to show when its folder is opened. */
  | { type: "activity"; role: "scout" | "inventor" | "judge" | "builder" | "launch_writer"; text: string; idea?: string }
  | { type: "investment"; amount: number; cap: number }
  | { type: "role"; role: "scout" | "inventor" | "judge" | "builder" | "launch_writer"; state: "start" | "end"; idea?: string }
  | { type: "handoff_ready"; idea: string; file: string; bytes: number };

/** One idea of a round, as the judges left it. */
/** The Inventor's report on an idea that cleared the bar, for reading on the phone while it is built. Every field is plain text; lists are short. */
export interface IdeaReport {
  pricing: string;
  mvp: string;
  demo: string;
  /** How it earns and what a copy cannot replicate (the value moat or the license gate). */
  moat: string;
  buyer: string;
  adjacent: string;
  scenario: string;
  reach: string;
  economics: string;
  risks: string;
  firstTest: string;
  /** How well the Scout's posts back it: direct, partial or reasoned, with the number of verified quotes. */
  grounding: string;
  quotes: string[];
  alternatives: string[];
  /** What it costs to run, one line per service. */
  costs: string[];
  /** What each judge said was its weakest point. */
  notes: string[];
  /** Which domains were free for its name. */
  domains: string[];
}

export interface FunnelIdea {
  idea: string;
  name: string;
  oneLiner: string;
  audience: string;
  pain: string;
  model: "saas" | "licensed_tool";
  feasibility: number;
  willingnessToPay: number;
  differentiation: number;
  mean: number;
  survived: boolean;
  /** Why it was kept (what the judges liked) or why it was dropped. */
  reason: string;
  /** The Inventor's full report, only for an idea that cleared the bar. */
  report?: IdeaReport;
}

export class Feed {
  /** What the Planner has spent on each build's spec, by slug. */
  readonly plan = new Map<string, number>();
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
