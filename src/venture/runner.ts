/**
 * The venture runner: a budget-capped tournament of small software ideas. It sits beside the harness and shares none of its task
 * state. Ideas are found from real posts and judged here, in rounds that go back to the search when the judges say no; the survivors
 * are built by running the normal harness in their own folders, and launch material is written for a person to review. Nothing is
 * ever posted or sent.
 */
import fs from "node:fs";
import path from "node:path";
import { redactDeep, redactOutbound } from "../outputRedaction.js";
import { Budget, BudgetExceeded, type Scope } from "./budget.js";
import { readRollup, RunLedger, stageOfScope, type Rollup } from "./ledger.js";
import { listArtifacts, phaseOfLine, qaCost, type BuildPhase, type BuildUsage } from "./buildProgress.js";
import { checkSpec, SPEC_FILE, SPEC_SYSTEM, specInput } from "./buildSpec.js";
import { COST_EXAMPLES } from "./setup.js";
import { SHELL_FILES } from "./hostedShell.js";
import { contestedFindings, removeNotes } from "./contested.js";
import { citedPostShowsMoney, filterPainPosts } from "./painEvidence.js";
import { recordTests, testIssues, type TestRun } from "./unitTests.js";
import type { SmokeResult } from "./smoke.js";
import { visionPolish, visionReport, type Capturer } from "./vision.js";
import { entryOf, loadHistory, noveltyOf, pickAngle, recentBuildLines, recordAngle, recordHistory, seedBlacklist, type HistoryFile } from "./history.js";
import { FloorStream } from "./floorStream.js";
import type { YimpimEvent } from "../events.js";
import { chooseNames, domainLine, type DomainLookup } from "./domains.js";
import { writeNameCheck } from "./identity.js";
import { namingPrompt, readNaming, type Conventions } from "./naming.js";
import { candidatesOf, CANDIDATES_FILE, markBuilt, readCandidates, type Candidate, type CandidatesFile } from "./candidates.js";
import { Feed, type FeedEvent, type FunnelIdea, type IdeaReport } from "./feed.js";
import { BuildPool, MIN_FURTHER_BUILD } from "./pool.js";
import { writeHandoff } from "./handoff.js";
import { checkGrounding, keywordQuery, verifyQuotes, type Alternative, type Evidence } from "./evidence.js";
import { DEFAULT_DOMAINS, TURN_RESERVE, estimateToolFees, normalizeWeb, scoutTools, topUp, type WebResult } from "./scout.js";
import { ensureAdjacent, MAX_USERS_FOR_GOAL, UNPROVEN_WTP_CAP, usersForGoal, addToBlacklist, emptyBlacklist, namesIncumbent, parseAngle, firstJson, numberIdeas, parseCaseReply, parseChecks, parseIdeas, parseQueries, parseScores, rankIdeas, stageLimits, type Idea, type Ranked } from "./funnel.js";
import { braveToEvidence, cleanSite } from "./brave.js";
import { fixTask, ANGLES, ANGLE_SYSTEM, angleInput, blacklistText, CASE_SYSTEM, DOSSIER_SYSTEM, GENERATE_SYSTEM, RESEARCH_PLAN_SYSTEM, caseInput, researchPlanInput, JUDGE_SYSTEM, LAUNCH_SYSTEM, QUERY_SYSTEM, WEB_SCOUT_SYSTEM, brief, buildTask, critique, generate, judgeInput, launchInput, queryPlan, webScout } from "./prompts.js";
import type { BuildResult, SweepResult } from "./sandbox.js";
import type { BuildVerdict } from "./buildJudge.js";
import { writeBoard, type Shots } from "./board.js";
import type { LookService } from "./look.js";
import type { Look } from "../uiBank.js";

type Role = "PLANNER" | "ADVISOR" | "JUDGE" | "SPEC_PLANNER";

export interface RunOptions {
  budget: number;
  /** A fixed dollar allowance for building, kept apart from research and judging. Without it the budget is split by proportion. */
  buildBudget?: number;
  /** Most ideas asked for in a round. */
  ideas: number;
  survivors: number;
  topic?: string;
  /** Stop after the ideas are found and judged: nothing is built, and the whole budget may go to this stage. */
  ideasOnly?: boolean;
  /** Builds that may run at once (default 1). */
  maxParallel?: number;
  /**
   * The best idea that cleared the bar is built first with the whole build allowance; if money is left, the next idea is built, and so on.
   * When it runs out with ideas still waiting, a person is asked whether to put in more (never assumed). On unless set to false, which
   * splits the allowance evenly between the ideas asked for instead.
   */
  continueWithinBudget?: boolean;
  /** Ask a person before each build: yes, no, or pick another candidate. Needs `deps.confirm`. */
  confirmBuild?: boolean;
  /** Remember ventures across runs, and keep away from what earlier runs already found (default on). Off for a run that should start from nothing. */
  history?: boolean;
  /** Take a still picture of each built site for its hand-off page (needs a browser; default on). */
  screenshot?: boolean;
  /** How many times the search starts over when the judges reject everything. */
  rounds?: number;
  /** The lowest average (out of 10) an idea may have to be built. */
  bar?: number;
  /** When every round is rejected: stop, or spend what is left of the ideas budget on a research note about the best of them. */
  onFail?: "cancel" | "dossier";
  /** Where the posts come from. Left out, the public sources are used and the web scout is off. */
  research?: ResearchPlan;
  outDir: string;
  runId: string;
  /** Model chains of the harness's own roles. The generator is the Planner's: finding the idea is the part that decides everything. */
  models: { generator: string[]; advisor: string[]; judges: string[]; scout?: string[]; /** The Planner that writes each build's BUILD_SPEC.md. Left out, the generator's models are used. */ specPlanner?: string[] };
  /** How hard the build Planner thinks before it answers. Default high. */
  specReasoning?: "low" | "medium" | "high";
}

export interface ResearchPlan {
  /** Hacker News, Stack Exchange and GitHub, fetched by this program. */
  publicSources: boolean;
  /** The Scout, using OpenRouter's server-side web search and fetch. */
  webScout: boolean;
  /** Most Scout turns in one round: each is a paid search and fetch. */
  scoutTurns: number;
  domains: string[];
  /** Posts from the person's own folder, added to every round. */
  local: Evidence[];
  /** Brave Search, driven by the Planner: for each idea the Planner says where its business case can be checked, and the Scout searches there. */
  brave?: { perIdea: number; maxSearches: number; costPerSearch: number; /** Searches per round that put posts in the pool before any idea is written. */ poolSearches?: number; /** How much of each retrieved page is kept as a post. */ maxText?: number };
}

/** The least left of an idea's allowance worth spending on one repair pass. */
const MIN_REPAIR = 0.25;
/** How many times a build the Build Judge rejects is repaired, each time with the judge's exact findings, before it is stopped. */
export const MAX_REPAIRS = 2;
/** Dollars above its allowance a build may spend on repairs, so a finished build is not stopped at the finish line by a minor fix. The whole run's budget still holds. */
export const REPAIR_GRACE = 0.75;

export interface Deps {
  /** Polled between steps and while a build runs: a reason to stop now (a person pressed Stop), or nothing. Whatever is already built stays. */
  stopReason?(): string | undefined;
  /**
   * The build allowance is spent and ideas that cleared the bar are still waiting: asks a person whether to put in more money. The answer is
   * the dollars to add, or null for none. It is never answered on a person's behalf: with no one to ask, this is left out and the run stops.
   */
  invest?(o: { next: Candidate; waiting: Candidate[]; remaining: number; suggested: number }): Promise<number | null>;
  /**
   * A build that is running has used three quarters of its share: asks a person whether to put more in so it can finish. The build keeps going while it waits. Dollars to add, or
   * null for none. Never answered for them; with no answer the build stops at its limit as before and can be resumed.
   */
  extend?(o: { idea: Idea; spent: number; limit: number; phase: { done: number; total: number } | null }): Promise<number | null>;
  /** Told each line the run adds to events.jsonl, as it is written (a live link to a phone uses this). */
  onFeed?(e: FeedEvent & { at: string }): void;
  /** The gate before a build: what the person answers about this candidate, with the others they could pick instead. */
  confirm?(o: { candidate: Candidate; others: Candidate[] }): Promise<"yes" | "no" | { pick: string }>;
  /** One call to a role's models. The cost reaches the run through `subscribeCost`, as it does for every model call in the harness. */
  ask(o: { role: Role; models: string[]; system: string; user: string; reason: string; /** What the console calls this worker: the venture's Inventor, judges and launch writer, not the personas they borrow. */ label?: string; /** Ask the model to think before it answers, at this effort. */ reasoning?: "low" | "medium" | "high"; /** The reply is JSON (default). False for a reply that is a document. */ json?: boolean }): Promise<string>;
  /** Told the price of each call as it is recorded. Returns a function that stops listening. */
  subscribeCost(cb: (usd: number, who?: { role: string; model: string }) => void): () => void;
  /** Real posts for each search phrase, numbered from `startAt`. */
  research(queries: string[], startAt: number): Promise<Evidence[]>;
  /** One Scout turn: the model runs OpenRouter's search and fetch tools and what they retrieved comes back as results. Optional: without it there is no web scout. */
  scout?(o: { models: string[]; system: string; user: string; tools: Record<string, unknown>[]; reason: string }): Promise<{ text: string; results: WebResult[]; reportedCost: number }>;
  /** Whether a domain is registered (RDAP, through the studio gateway). Without it names are only checked against the naming rules. */
  domainLookup?: DomainLookup;
  /** The naming rules; the person's ~/.yimpim/naming.json (or the defaults) when not given. */
  naming?: Conventions;
  /** One Brave search, optionally limited to a site. The caller paces and caps them. */
  brave?(o: { query: string; site: string | null }): Promise<WebResult[]>;
  /** What already exists for a short description. */
  alternatives(query: string): Promise<Alternative[]>;
  build(o: { dir: string; brief: string; task: string; limitUsd: number; shouldStop: (spentHere: number) => string | undefined; onLine: (line: string) => void; /** What the build has used so far, as it runs. */ onUsage?: (usage: BuildUsage) => void; /** The build's own events, one at a time (it is run with --json). */ onEvent?: (event: Record<string, unknown>) => void; /** Money added to limitUsd while the build runs. */ extra?: () => number; /** Told when the build has used three quarters of its limit. */ onNearLimit?: (u: { spent: number; limit: number }) => void; /** The look pinned for this idea: written into the workspace before the build starts. */ look?: { files: Record<string, string>; brief: string } }): Promise<BuildResult>;
  /** Chooses each idea's look (palette, type and section patterns) from the UI bank. Left out, builds are not given one. */
  looks?: LookService;
  sweep(dir: string): SweepResult;
  /** The Build Judge's hard check of a finished build: does the pricing and copy agree with how it works? Left out, builds are not judged. */
  judge?(idea: Idea, dir: string): BuildVerdict;
  /** Does the build run at all? Asked before a build the judge still has notes on is kept as built with notes. */
  smoke?(dir: string): Promise<SmokeResult>;
  /** Takes full-page pictures of a finished build at a desktop and a phone size and measures its layout (headless browser). Together with `vision`, turns on the vision pass. */
  layout?: Capturer;
  /** One call to a vision model with pictures. With `layout`, a finished build is looked at once and given at most one targeted fix pass before it is marked ready. */
  vision?(o: { system: string; user: string; images: string[]; reason: string }): Promise<string>;
  /** Runs the build's unit tests (node --test) at the end of the build: they must run and pass, and their count is recorded. */
  tests?(dir: string): TestRun;
  /** Takes the pictures for a hand-off board; the real headless browser when left out. */
  capture?(dir: string): Promise<Shots>;
  log(line: string): void;
}

interface Built {
  idea: Idea;
  dir: string;
  build?: BuildResult;
  sweep?: SweepResult;
  launchSpent: number;
  launch: "written" | "skipped" | "budget";
  note?: string;
}

export interface RoundLog {
  n: number;
  area: string;
  queries: string[];
  posts: number;
  /** How the posts divide by where they came from. */
  sources: Record<string, number>;
  /** Brave searches run for this round's ideas. */
  braveSearches: number;
  proposed: number;
  ungrounded: { name: string; reason: string }[];
  ranked: Ranked[];
}

export interface RunResult {
  runDir: string;
  ranked: Ranked[];
  rounds: RoundLog[];
  built: Built[];
  spent: number;
  stoppedBy?: string;
  /** Set when the ideas stage ended without an idea worth building. */
  rejected?: boolean;
  /** Dollars a person put in during the run, on top of the cap it started with. */
  invested?: number;
  /** The run was stopped by a person before it finished. */
  stopped?: boolean;
}

const conventionsOf = (deps: Deps): Conventions => deps.naming ?? readNaming().conventions;

type Ask = (scope: Scope, role: Role, models: string[], system: string, user: string, reason: string) => Promise<string>;

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** What was kept and why, or dropped and why, in the words of the judges: the first thing a person wants to see of a round. */
// eslint-disable-next-line no-control-regex
const ANSI_CODES = /\u001b\[[0-9;?]*[A-Za-z]/g;
const WORKER_LINE = /^\[(EDITOR|REPAIR|REPAIR_PLANNER|DESIGNER|PLANNER|TESTABILITY_PLANNER|SETUP|VERIFIER|QA|QA ADVISORY|SECURITY|DISCOVERY)\]/;
const WORTH_SHOWING = /(✎|✓|✔|✖|✗|Running verification|Starting implementation|ADVISORY\]|Static review|Produced \d+ phase)/;

/** The one line of a build's own output worth printing on the console, or nothing: a worker's file edits, its result, a check starting, QA's findings; never the progress frames of a call. */
export function consoleLine(line: string): string | undefined {
  const text = line.replace(ANSI_CODES, "").replace(/\s+/g, " ").trim();
  if (!WORKER_LINE.test(text) || text.includes("[API]") || !WORTH_SHOWING.test(text)) return undefined;
  return text.length > 150 ? text.slice(0, 147) + "..." : text;
}

export function ideaReport(r: Ranked): IdeaReport {
  const i = r.idea;
  const b = i.businessCase;
  const n = (k: number, one: string): string => (k === 1 ? one : one + "s");
  return {
    pricing: i.pricing,
    mvp: i.mvpScope,
    demo: i.demo,
    moat: i.valueMoat,
    buyer: b.buyer,
    adjacent: b.adjacent,
    scenario: b.scenario,
    reach: b.reach,
    economics: b.economics,
    risks: b.risks,
    firstTest: b.firstTest,
    grounding: `${i.grounding}, ${i.evidence.length} verified ${n(i.evidence.length, "quote")} from ${i.sources.length} ${n(i.sources.length, "post")}`,
    quotes: i.evidence.slice(0, 3).map((q) => q.quote),
    alternatives: i.alternatives.slice(0, 5).map((a) => `${a.name}${a.about ? `: ${a.about}` : ""}`),
    costs: (b.runningCosts ?? []).slice(0, 6).map((c) => `${c.service} (${c.plan}): $${c.at10}/mo at 10 users, $${c.at100}/mo at 100`),
    notes: r.scores.map((s) => s.note.trim()).filter(Boolean).slice(0, 3),
    domains: (i.nameCheck?.domains ?? []).map((d) => `${d.domain} ${d.status === "available" ? "free" : d.status === "registered" ? "taken" : "unknown"}`),
  };
}

export function funnelIdeas(ranked: Ranked[]): FunnelIdea[] {
  return ranked.slice(0, 12).map((r) => {
    const notes = r.scores.map((s) => s.note.trim()).filter(Boolean);
    const reason = r.survived ? notes.slice(0, 2).join(" ") || `Cleared the bar with ${r.average.feasibility.toFixed(1)} feasibility, ${r.average.willingnessToPay.toFixed(1)} willingness to pay and ${r.average.differentiation.toFixed(1)} differentiation.` : r.killReason ?? (notes[0] ?? "Did not reach the bar.");
    return {
      idea: r.idea.id,
      name: r.idea.name,
      oneLiner: r.idea.oneLiner,
      audience: r.idea.audience,
      pain: r.idea.painPoint,
      model: r.idea.monetizationModel,
      feasibility: r.average.feasibility,
      willingnessToPay: r.average.willingnessToPay,
      differentiation: r.average.differentiation,
      mean: r.total,
      survived: r.survived,
      reason,
      ...(r.survived ? { report: ideaReport(r) } : {}),
    };
  });
}

/** The venture's workers as the console names them: the Inventor does the Planner persona's work, the launch writer the Advisor's. */
export const consoleLabel = (role: string): string | undefined => (role === "PLANNER" ? "INVENTOR" : role === "ADVISOR" ? "LAUNCH WRITER" : role === "SPEC_PLANNER" ? "BUILD PLANNER" : undefined);

/** Every file the runner writes goes through here: nothing that looks like a credential reaches the disk. */
export function writeSafe(file: string, content: string | unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? redactOutbound(content) : JSON.stringify(redactDeep(content), null, 2));
}

export async function runVenture(opts: RunOptions, deps: Deps): Promise<RunResult> {
  const budget = new Budget(opts.budget);
  const limits = opts.ideasOnly ? { diverge: opts.budget, build: 0, launch: 0 } : stageLimits(opts.budget, opts.buildBudget);
  const runDir = path.join(opts.outDir, opts.runId);
  fs.mkdirSync(runDir, { recursive: true });
  const result: RunResult = { runDir, ranked: [], rounds: [], built: [], spent: 0 };
  let active: Scope | undefined;
  const ledger = RunLedger.forRun(runDir);
  const feed = new Feed(runDir, deps.onFeed);
  deps = instrument(deps, feed);
  feed.emit({ type: "run_started", budget: opts.budget, ...(opts.buildBudget ? { buildBudget: opts.buildBudget } : {}), mode: "discovery" });
  feed.emit({ type: "stage", stage: "discovery" });
  /** Spend that reaches the run from a model call: counted against the scope in force and written to the ledger under its stage. */
  const stop = deps.subscribeCost((c, who) => {
    active?.add(c);
    if (active) {
      const at = stageOfScope(active.name);
      ledger.record({ stage: at.stage, slug: at.slug, role: who?.role ?? "UNKNOWN", model: who?.model, cost: c });
    }
  });
  /** Spend that does not come through a model call (a search, the extra a tool turn costs): counted and written to the ledger the same way. */
  const charge = (scope: Scope, cost: number, role: string): void => {
    scope.add(cost);
    const at = stageOfScope(scope.name);
    ledger.record({ stage: at.stage, slug: at.slug, role, cost });
  };
  const bar = opts.bar ?? 6;
  const maxRounds = Math.max(1, opts.rounds ?? 3);
  const plan: ResearchPlan = opts.research ?? { publicSources: true, webScout: false, scoutTurns: 2, domains: DEFAULT_DOMAINS, local: [] };

  /** A guarded call: refused before it is made when it could pass the cap. */
  const ask: Ask = async (scope, role, models, system, user, reason) => {
    scope.enter();
    const at = roleOf(role, scope.name);
    feed.emit({ type: "role", ...at, state: "start" });
    try {
      return await deps.ask({ role, models, system, user, reason, label: consoleLabel(role) });
    } finally {
      scope.leave();
      feed.emit({ type: "role", ...at, state: "end" });
      emitCost(feed, runDir);
    }
  };

  try {
    // ------------------------------------------------------------------ stage 1: real problems, ideas that rest on them, judges who can say no
    const find = budget.scope("diverge", limits.diverge);
    active = find;
    deps.log(`[VENTURE] Stage 1: finding ideas from real posts, up to ${maxRounds} rounds, judged against a bar of ${bar}/10 (up to ${usd(limits.diverge)}).`);
    const used = new Set<string>();
    const everyone: Ranked[] = [];
    const allPosts: Evidence[] = [];
    let feedback: string | undefined;
    const blacklist = emptyBlacklist();
    // What earlier runs found goes on the do-not-repeat list from the very start (and never as an example of what to look for).
    const hist: HistoryFile | null = opts.history === false ? null : loadHistory(opts.outDir);
    if (hist) {
      seedBlacklist(blacklist, hist);
      if (blacklist.ideas.length > 0) deps.log("[VENTURE] " + hist.entries.length + " venture" + (hist.entries.length === 1 ? "" : "s") + " from earlier runs are on the do-not-repeat list.");
    }
    // With no topic the first search starts from a way people complain, one not used lately, so what people complain about decides the line of work.
    const firstSignal = opts.topic ? undefined : hist ? pickAngle(ANGLES, hist, opts.runId) : ANGLES[0]!;
    const firstAt = firstSignal === undefined ? 0 : Math.max(0, ANGLES.indexOf(firstSignal));
    let passed: Ranked[] = [];
    let webFailed = false;
    let braveFailed = false;
    let braveUsed = 0;
    try {
      for (let n = 1; n <= maxRounds && passed.length === 0; n++) {
        const halt = deps.stopReason?.();
        if (halt) throw new RunStopped(halt);
        // Round 1 starts from the person's topic or one of the built-in angles. After a rejected round the Planner is made to pick a different corner, away from everything on the blacklist.
        let area = opts.topic ?? "people complaining in the pattern '" + ANGLES[(firstAt + n - 1) % ANGLES.length]! + "'";
        if (n === 1 && hist && firstSignal) recordAngle(opts.outDir, firstSignal, opts.runId);
        if (n > 1 && blacklist.ideas.length > 0) {
          try {
            const next = parseAngle(await ask(find, "PLANNER", opts.models.generator, ANGLE_SYSTEM, angleInput(opts.topic, blacklist), `Round ${n}: a different angle`));
            if (next) area = next.angle;
          } catch (err) {
            if (err instanceof BudgetExceeded) throw err;
          }
        }
        const round: RoundLog = { n, area, queries: [], posts: 0, sources: {}, braveSearches: 0, proposed: 0, ungrounded: [], ranked: [] };
        result.rounds.push(round);
        deps.log(`[VENTURE] Round ${n}/${maxRounds}: ${area.slice(0, 80)}`);

        round.queries = parseQueries(await ask(find, "PLANNER", opts.models.generator, QUERY_SYSTEM, queryPlan(area, [feedback, blacklistText(blacklist)].filter(Boolean).join("\n\n") || undefined), `Round ${n}: what would people search for`));
        // One pool for the round: the public sources, what the Scout retrieved, and the person's own files, numbered together.
        const gathered: Evidence[] = [];
        if (plan.publicSources && round.queries.length) gathered.push(...(await deps.research(round.queries, 1)));
        if (plan.brave && deps.brave && round.queries.length && !braveFailed) {
          for (const q of round.queries.slice(0, plan.brave.poolSearches ?? 4)) {
            if (braveUsed >= plan.brave.maxSearches || !find.canAfford(0.1)) break;
            try {
              braveUsed++;
              round.braveSearches++;
              charge(find, plan.brave.costPerSearch, "BRAVE");
              gathered.push(...braveToEvidence(await deps.brave({ query: q, site: null }), gathered.length + 1, new Set(gathered.map((g) => g.url)), 6, plan.brave.maxText));
            } catch (err) {
              braveFailed = true;
              deps.log(`[VENTURE] The Brave research failed and is off for the rest of the run: ${String((err as Error).message).slice(0, 140)}`);
              break;
            }
          }
        }
        if (plan.webScout && deps.scout && round.queries.length && !webFailed) {
          const seen = new Set(gathered.map((g) => g.url));
          const turns = Math.max(1, Math.min(3, plan.scoutTurns));
          const per = Math.max(1, Math.ceil(round.queries.length / turns));
          for (let t = 0; t < turns; t++) {
            const searches = round.queries.slice(t * per, (t + 1) * per);
            if (searches.length === 0) break;
            if (!find.canAfford(TURN_RESERVE)) {
              deps.log(`[VENTURE] Round ${n}: the web scout is skipped for now, because what is left of the ideas budget could not cover another search.`);
              break;
            }
            find.enter();
            try {
              const got = await deps.scout({ models: opts.models.scout ?? opts.models.generator, system: WEB_SCOUT_SYSTEM, user: webScout(area, searches), tools: scoutTools(plan.domains), reason: `Round ${n}: web scout ${t + 1}/${turns}` });
              // The reported price is already on the run; this adds only what searching and fetching would have cost beyond it.
              charge(find, topUp(got.reportedCost, got.results.length), "SCOUT");
              const fresh = normalizeWeb(got.results, plan.domains, 1, seen);
              for (const f of fresh) seen.add(f.url);
              gathered.push(...fresh);
              deps.log(`[VENTURE] Round ${n}: web scout ${t + 1}/${turns} brought back ${got.results.length} result(s), ${fresh.length} kept (about ${usd(Math.max(got.reportedCost, estimateToolFees(got.results.length)))}).`);
            } catch (err) {
              webFailed = true;
              deps.log(`[VENTURE] The web scout failed and is off for the rest of the run: ${String((err as Error).message).slice(0, 140)}`);
              break;
            } finally {
              find.leave();
            }
          }
        }
        gathered.push(...plan.local.filter((l) => !gathered.some((g) => g.url === l.url)));
        // A vendor's price or services page, an agency or freelancer listing and a general cost article describe a market, not a person's problem: ideas may not quote them.
        const pain = filterPainPosts(gathered);
        if (pain.dropped.length > 0) deps.log(`[VENTURE] Round ${n}: ${pain.dropped.length} result${pain.dropped.length === 1 ? "" : "s"} set aside as not a person describing their own problem (${[...new Set(pain.dropped.map((d) => d.kind))].join(", ")}).`);
        else if (pain.starved) deps.log(`[VENTURE] Round ${n}: too few first-hand posts were found, so nothing was set aside this round.`);
        const posts = pain.kept.map((p, i) => ({ ...p, id: `E${allPosts.length + i + 1}` }));
        for (const p of posts) round.sources[p.source] = (round.sources[p.source] ?? 0) + 1;
        round.posts = posts.length;
        // The Scout's work is searching, not a model call, so it has no line of its own unless it is given one.
        deps.log(`[SCOUT] ✓ ${posts.length} real post${posts.length === 1 ? "" : "s"} from ${round.queries.length} search${round.queries.length === 1 ? "" : "es"}`);
        feed.emit({ type: "activity", role: "scout", text: `Round ${n}: ${posts.length} real post${posts.length === 1 ? "" : "s"} found${round.queries.length ? ` across ${round.queries.length} search${round.queries.length === 1 ? "" : "es"}` : ""}.` });
        allPosts.push(...posts);
        if (posts.length < 4) deps.log(`[VENTURE] Round ${n}: only ${posts.length} real post(s) found, so ideas here will have to rest on adjacent tools and scenarios.`);

        const reply = await ask(find, "PLANNER", opts.models.generator, GENERATE_SYSTEM + " " + namingPrompt(conventionsOf(deps)), generate(opts.ideas, posts, [...used], feedback, blacklist.incumbents, blacklistText(blacklist)), `Round ${n}: ideas from ${posts.length} real posts`);
        const proposed = await chooseNames(parseIdeas(reply), conventionsOf(deps), deps.domainLookup, (l) => deps.log(l));
        if (proposed.length === 0) deps.log(`[VENTURE] Round ${n}: no usable ideas in the reply: ${redactOutbound(reply).replace(/s+/g, " ").slice(0, 300)}`);
        round.proposed = proposed.length;
        if (proposed.length === 0) feed.emit({ type: "activity", role: "inventor", text: `Round ${n}: no usable ideas came back, so this round found nothing to judge.` });
        if (proposed.length > 0) feed.emit({ type: "activity", role: "inventor", text: `Round ${n}: proposed ${proposed.length} idea${proposed.length === 1 ? "" : "s"}: ${proposed.slice(0, 5).map((p) => p.name).join(", ")}.` });
        const grounded: Idea[] = [];
        for (const idea of numberIdeas([proposed], opts.ideas, used)) {
          const rival = namesIncumbent(idea, blacklist.incumbents);
          if (rival) {
            round.ungrounded.push({ name: idea.name, reason: `it competes with ${rival}, which an earlier round already found` });
            used.add(idea.id);
            continue;
          }
          const q = verifyQuotes(idea.evidence, posts);
          const pay = checkGrounding(idea.businessCase.payEvidence, posts, 1);
          const users = usersForGoal(idea.pricing);
          used.add(idea.id);
          if (q.invalid > q.verified.length && q.invalid >= 2) {
            round.ungrounded.push({ name: idea.name, reason: `most of its quotes are not in the posts (${q.invalid} of ${q.invalid + q.verified.length})` });
            continue;
          }
          if (q.verified.length === 0 && !idea.businessCase.adjacent && !idea.businessCase.scenario) {
            round.ungrounded.push({ name: idea.name, reason: "no verified quote and no reasoning from adjacent tools or a scenario" });
            continue;
          }
          // At least one post an idea cites must show money or time spent or complained about (not every post, so a sparse niche still passes).
          if (q.verified.length > 0 && !pay.ok && !citedPostShowsMoney(q.verified, posts)) {
            round.ungrounded.push({ name: idea.name, reason: "none of the posts it cites shows anyone paying, spending or complaining about a price or time" });
            continue;
          }
          if (users !== null && users > MAX_USERS_FOR_GOAL) {
            round.ungrounded.push({ name: idea.name, reason: `it needs ${users} paying users to reach about $500 a month, which is not a small-niche business` });
            continue;
          }
          grounded.push({ ...idea, evidence: q.verified, sources: q.urls, grounding: q.urls.length >= 2 ? "direct" : q.urls.length === 1 ? "partial" : "reasoned", usersFor500: users, businessCase: { ...idea.businessCase, payVerified: pay.ok } });
        }
        deps.log(`[VENTURE] Round ${n}: ${posts.length} posts, ${proposed.length} ideas proposed, ${grounded.length} grounded${round.ungrounded.length ? ` (${round.ungrounded.length} thrown out: not supported by the posts)` : ""}.`);
        if (grounded.length === 0 && proposed.length > 0) feed.emit({ type: "activity", role: "inventor", text: `Round ${n}: none of the ${proposed.length} idea${proposed.length === 1 ? "" : "s"} held up against the posts, so it went back to the search.` });
        if (grounded.length === 0) {
          feedback = `Every idea was thrown out (see the reasons). Quote word for word, or reason from adjacent tools and a scenario, and keep the price high enough that about 50 paying users reach a few hundred dollars a month.${round.ungrounded.length ? ` Rejected: ${round.ungrounded.map((u) => u.name).join(", ")}.` : ""}`;
          continue;
        }

        await Promise.all(
          grounded.map(async (idea) => {
            try {
              idea.alternatives = await deps.alternatives(keywordQuery(`${idea.name} ${idea.oneLiner}`));
            } catch {
              idea.alternatives = [];
            }
          })
        );
        // The Planner says where each idea's business case could be checked; the Scout searches there; the Planner then rewrites the case from what came back.
        const researchPosts: Evidence[] = [];
        if (plan.brave && deps.brave && !braveFailed) {
          for (const idea of grounded) {
            if (braveFailed || braveUsed >= plan.brave.maxSearches || !find.canAfford(0.15)) break;
            try {
              const checks = ensureAdjacent(parseChecks(await ask(find, "PLANNER", opts.models.generator, RESEARCH_PLAN_SYSTEM, researchPlanInput(idea), `Round ${n}: where to check ${idea.name}`), plan.brave.perIdea), idea, plan.brave.perIdea);
              const fresh: Evidence[] = [];
              const notes: string[] = [];
              for (const check of checks) {
                if (braveUsed >= plan.brave.maxSearches) break;
                braveUsed++;
                round.braveSearches++;
                charge(find, plan.brave.costPerSearch, "BRAVE");
                const seen = new Set([...allPosts, ...researchPosts, ...fresh].map((p) => p.url));
                const found = braveToEvidence(await deps.brave({ query: check.query, site: cleanSite(check.site) }), allPosts.length + researchPosts.length + fresh.length + 1, seen, 12, plan.brave.maxText);
                fresh.push(...found);
                notes.push(`${check.purpose}: ${check.site ? `${cleanSite(check.site) ?? "web"} ` : ""}"${check.query}" -> ${found.length} post(s)`);
              }
              idea.research = notes;
              researchPosts.push(...fresh);
              if (fresh.length === 0) continue;
              const second = parseCaseReply(await ask(find, "PLANNER", opts.models.generator, CASE_SYSTEM, caseInput(idea, fresh), `Round ${n}: business case for ${idea.name} from ${fresh.length} posts`));
              if (!second) continue;
              const everything = [...posts, ...researchPosts];
              const pay = checkGrounding(second.businessCase.payEvidence, everything, 1);
              const like = verifyQuotes(second.businessCase.adjacentEvidence, everything).verified;
              if (pay.ok) idea.businessCase = { ...second.businessCase, adjacentEvidence: like, payVerified: true };
              else if (like.length > 0) idea.businessCase = { ...idea.businessCase, adjacent: second.businessCase.adjacent || idea.businessCase.adjacent, adjacentEvidence: like, risks: `${idea.businessCase.risks} No direct sign of anyone paying; the case rests on like tools.`.trim().slice(0, 300) };
              else idea.businessCase = { ...idea.businessCase, risks: `${idea.businessCase.risks} Research found no verifiable sign of anyone paying.`.trim().slice(0, 300) };
              for (const p of second.paid) {
                const post = everything.find((e) => e.id === p.id);
                if (post && checkGrounding([{ id: p.id, quote: p.quote }, { id: p.id, quote: p.quote }], everything, 1).ok) idea.alternatives.push({ name: p.name, url: post.url, about: `${p.price || "price not shown"}: "${p.quote.slice(0, 140)}"`, source: "web" });
              }
            } catch (err) {
              if (err instanceof BudgetExceeded) throw err;
              braveFailed = true;
              deps.log(`[VENTURE] The Brave research failed and is off for the rest of the run: ${String((err as Error).message).slice(0, 140)}`);
            }
          }
          for (const p of researchPosts) round.sources[p.source] = (round.sources[p.source] ?? 0) + 1;
          allPosts.push(...researchPosts);
          if (round.braveSearches) {
            deps.log(`[VENTURE] Round ${n}: ${round.braveSearches} Brave search(es), ${researchPosts.length} new post(s) to check the business cases.`);
            deps.log(`[SCOUT] ✓ ${round.braveSearches} Brave search${round.braveSearches === 1 ? "" : "es"} · ${researchPosts.length} post${researchPosts.length === 1 ? "" : "s"} · ${(round.braveSearches * plan.brave.costPerSearch).toFixed(3)}`);
          }
        }
        const scored = await Promise.all(
          opts.models.judges.map(async (model) => {
            try {
              return parseScores(await ask(find, "JUDGE", [model], JUDGE_SYSTEM, judgeInput(grounded, hist ? recentBuildLines(hist) : []), `Round ${n}: scoring ${grounded.length} ideas`), grounded.map((g) => g.id));
            } catch (err) {
              if (err instanceof BudgetExceeded) result.stoppedBy = err.message;
              else deps.log(`[VENTURE] A judge failed: ${String((err as Error).message).slice(0, 120)}`);
              return new Map();
            }
          })
        );
        // A pitch that repeats something already built or tried is thrown out (the same venture) or marked down (the same line of work).
        if (hist) {
          for (const g of grounded) {
            const seen = noveltyOf({ name: g.name, audience: g.audience, problem: g.painPoint, oneLiner: g.oneLiner }, hist);
            if (!seen) continue;
            for (const byIdea of scored) {
              const sc = byIdea.get(g.id);
              if (!sc) continue;
              if (seen.kind === "duplicate") {
                sc.feasibility = 1;
                sc.willingnessToPay = 1;
                sc.differentiation = 1;
                sc.note = g.name + " repeats " + seen.of.name + ", already " + seen.of.outcome + " in run " + seen.of.runId + ": skipped as a repeat.";
              } else {
                sc.differentiation = Math.max(1, sc.differentiation - 2);
                sc.note = (sc.note ? sc.note + " " : "") + "Same line of work as " + seen.of.name + ", built in a recent run: marked down for novelty.";
              }
            }
            deps.log("[VENTURE] " + g.name + ": " + (seen.kind === "duplicate" ? "repeats " : "same line of work as ") + seen.of.name + " (" + seen.of.outcome + " in run " + seen.of.runId + ").");
            feed.emit({ type: "activity", role: "judge", text: g.name + (seen.kind === "duplicate" ? " repeats " : " is the same line of work as ") + seen.of.name + ": " + (seen.kind === "duplicate" ? "skipped." : "marked down.") });
          }
        }
        scored.forEach((byIdea, j) => {
          for (const [id, sc] of byIdea) feed.emit({ type: "judge_scored", round: n, judge: `Judge ${j + 1}`, idea: id, feasibility: sc.feasibility, willingnessToPay: sc.willingnessToPay, differentiation: sc.differentiation });
        });
        round.ranked = rankIdeas(grounded, scored, opts.survivors, bar);
        everyone.push(...round.ranked);
        // The funnel is said the moment the judges are done, so the Garage's report can be read while the builds are still going.
        feed.emit({ type: "funnel", round: n, bar, posts: allPosts.length, proposed: grounded.length + round.ungrounded.length, ideas: funnelIdeas(round.ranked) });
        writeSafe(path.join(runDir, `round-${n}.json`), { area, queries: round.queries, posts: posts.map((p) => ({ id: p.id, url: p.url, date: p.date })), ungrounded: round.ungrounded, ranked: round.ranked.map((r) => ({ id: r.idea.id, name: r.idea.name, survived: r.survived, average: r.average, killReason: r.killReason, sources: r.idea.sources })) });
        deps.log(table({ ranked: round.ranked, built: [] }, budget));
        emitCost(feed, runDir);
        passed = round.ranked.filter((r) => r.survived);
        if (passed.length === 0) {
          feedback = critique(round.ranked);
          addToBlacklist(blacklist, round.ranked);
          deps.log(`[VENTURE] Round ${n}: nothing cleared the bar of ${bar}.${n < maxRounds ? " Going back to the search." : ""}`);
          feed.emit({ type: "activity", role: "judge", text: `Round ${n}: nothing cleared the bar of ${bar}/10${n < maxRounds ? ", so the search starts over" : ""}.` });
        }
      }
    } catch (err) {
      if (err instanceof RunStopped) {
        result.stopped = true;
        result.stoppedBy = err.message;
      } else if (err instanceof BudgetExceeded) {
        result.stoppedBy = err.message;
      } else {
        throw err;
      }
    }
    writeSafe(path.join(runDir, "evidence.json"), allPosts);
    const candidates = candidatesOf(everyone);
    writeSafe(path.join(runDir, CANDIDATES_FILE), { runId: opts.runId, createdAt: new Date().toISOString(), bar, ...(opts.topic ? { topic: opts.topic } : {}), candidates } satisfies CandidatesFile);
    if (hist) {
      recordHistory(
        opts.outDir,
        candidates.filter((c) => !c.clearedBar).map((c) => entryOf({ name: c.name, audience: c.audience, problem: c.pain || c.oneLiner, oneLiner: c.oneLiner }, "rejected", opts.runId, c.slug))
      );
    }
    for (const r of passed) feed.emit({ type: "idea_cleared_bar", idea: r.idea.id, name: r.idea.name, round: result.rounds.length });
    result.ranked = passed.length ? result.rounds.at(-1)!.ranked : [...everyone].sort((a, b) => b.total - a.total).map((r, i) => ({ ...r, rank: i + 1 }));

    // The phone shows a run's last word under the judges, so a run that ends without a build says why instead of just going idle.
    const sayEnd = (reason: string): string => (feed.emit({ type: "activity", role: "judge", text: reason.split(/(?<=[.!?])s/)[0]!.slice(0, 200) }), reason);
    if (result.stopped) return finish(result, runDir, opts, budget, deps, sayEnd(`Stopped: ${result.stoppedBy}. What was found is saved in candidates.json; build any of it later with --build <run-id>/<idea-slug>.`));
    if (passed.length === 0) {
      result.rejected = true;
      if (opts.onFail === "dossier" && everyone.length > 0) await dossier(result, runDir, find, opts, ask, deps);
      return finish(result, runDir, opts, budget, deps, sayEnd(`No idea cleared the bar of ${bar}/10 in ${result.rounds.length} round${result.rounds.length === 1 ? "" : "s"}. Nothing was built.${opts.onFail === "dossier" ? " A research note on the best of them was written (DOSSIER.md)." : " The run was cancelled so the rest of the budget is kept."}`));
    }
    if (opts.ideasOnly) return finish(result, runDir, opts, budget, deps, sayEnd("Ideas only: nothing was built. The ideas that cleared the bar are saved with their evidence in candidates.json; build one with --build <run-id>/<idea-slug>."));

    // ------------------------------------------------------------------ stages 2 and 3: build, write the launch kits and the hand-off pages
    const queue = opts.continueWithinBudget !== false ? candidates.filter((c) => c.clearedBar) : candidates.filter((c) => c.kept);
    return await stageBuild({ opts, deps, budget, limits, ledger, feed, result, runDir, ask, setActive: (scope) => void (active = scope), candidates }, queue, "SUMMARY.md");
  } finally {
    feed.emit({ type: "stage", stage: "done" });
    stop();
    ledger.close();
  }
}

/** Which role in the feed a model call belongs to: the Planner finding ideas is the Inventor, a judge is a judge, the Advisor writes a launch kit. */
export function roleOf(role: Role, scope: string): { role: "inventor" | "judge" | "launch_writer" | "builder"; idea?: string } {
  if (role === "JUDGE") return { role: "judge" };
  if (role === "SPEC_PLANNER") return { role: "builder", ...(/^build:(.+)$/.exec(scope) ? { idea: /^build:(.+)$/.exec(scope)![1]! } : {}) };
  const launch = /^launch:(.+)$/.exec(scope);
  if (role === "ADVISOR" || launch) return { role: "launch_writer", ...(launch ? { idea: launch[1]! } : {}) };
  return { role: "inventor" };
}

/** The search and the Scout's web turns are the Scout at work: each is reported to the feed as it starts and ends. */
function instrument(deps: Deps, feed: Feed): Deps {
  const around = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    feed.emit({ type: "role", role: "scout", state: "start" });
    try {
      return await fn(...a);
    } finally {
      feed.emit({ type: "role", role: "scout", state: "end" });
    }
  };
  return { ...deps, ...(deps.brave ? { brave: around(deps.brave) } : {}), ...(deps.scout ? { scout: around(deps.scout) } : {}) } as Deps;
}

/** A person pressed Stop: the run ends at the next safe point. */
export class RunStopped extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "RunStopped";
  }
}

/** A finished build's spend, by the role that spent it; one row when only the total is known. */
export function writeBuildToLedger(ledger: RunLedger, slug: string, built: { spent: number; byRole?: Record<string, number> }): void {
  const parts = Object.entries(built.byRole ?? {});
  const known = parts.reduce((a, [, c]) => a + c, 0);
  for (const [role, cost] of parts) ledger.record({ stage: "build", slug, role, cost });
  if (built.spent - known > 0.000001) ledger.record({ stage: "build", slug, role: parts.length ? "OTHER" : "BUILD", cost: built.spent - known });
}

/** A short research note on the best rejected ideas, so a failed run still leaves something to act on. */
async function dossier(result: RunResult, runDir: string, scope: Scope, opts: RunOptions, ask: Ask, deps: Deps): Promise<void> {
  const notes: string[] = ["# What was found, and why it was rejected", ""];
  for (const r of result.ranked.slice(0, 2)) {
    try {
      const data = JSON.stringify({ idea: r.idea.name, oneLiner: r.idea.oneLiner, audience: r.idea.audience, pain: r.idea.painPoint, posts: r.idea.sources, alternatives: r.idea.alternatives.slice(0, 5).map((a) => a.name), judges: r.scores.map((s) => s.note), average: r.average });
      const body = await ask(scope, "PLANNER", opts.models.generator, DOSSIER_SYSTEM, data, `Research note on ${r.idea.name}`);
      notes.push(`## ${r.idea.name}`, "", body.trim(), "", `Posts: ${r.idea.sources.join(", ") || "none"}`, "");
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        result.stoppedBy ??= err.message;
        break;
      }
      deps.log(`[VENTURE] A research note failed: ${String((err as Error).message).slice(0, 100)}`);
    }
  }
  if (notes.length > 2) writeSafe(path.join(runDir, "DOSSIER.md"), notes.join("\n"));
}

function writeIdentityDomains(b: Built): void {
  try {
    writeNameCheck(b.dir, b.idea.id, b.idea.nameCheck!);
  } catch {
    // the summary still carries the result
  }
}

function finish(result: RunResult, runDir: string, opts: RunOptions, budget: Budget, deps: Deps, reason?: string, summaryName = "SUMMARY.md"): RunResult {
  result.spent = budget.spent;
  for (const b of result.built) if (b.idea.nameCheck) writeIdentityDomains(b);
  writeSafe(path.join(runDir, summaryName), summary(result, opts, budget, reason, readRollup(runDir)));
  deps.log(`[VENTURE] Done. ${usd(budget.spent)} of ${usd(budget.cap)} spent. Read ${path.join(runDir, summaryName)}`);
  return result;
}

/** The two kinds of spend, read from the run's ledger and kept apart: finding and judging ideas, and building each one. */
export function costLines(rollup: Rollup | undefined, budget: Budget): string[] {
  const discovery = rollup ? rollup.discovery : budget.spentOn("diverge");
  const lines = [`**Discovery cost: ${usd(discovery)}** (the Scout, the Inventor, Brave Search and the judges who score each idea).`];
  const slugs = rollup ? Object.keys(rollup.build) : [];
  if (slugs.length === 0) return [...lines, "**Build cost:** nothing was built."];
  lines.push("", "**Build cost** (each venture on its own):", "", "| Venture | Build cost | Roles |", "|---|---|---|");
  for (const slug of slugs) lines.push(`| ${slug} | ${usd(rollup!.build[slug]!)} | ${Object.entries(rollup!.buildRoles[slug] ?? {}).map(([k, v]) => `${k} ${usd(v)}`).join(", ")} |`);
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------- reading a launch kit

interface Kit {
  posts: { community: string; title: string; body: string; checkRules: string }[];
  emails: { subject: string; body: string; sendAfterDays: number }[];
  checklist: string[];
}

const text = (v: unknown, max = 3000): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function parseKit(reply: string): Kit | null {
  const json = firstJson(reply) as Record<string, unknown> | null;
  if (!json || typeof json !== "object") return null;
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  const kit: Kit = {
    posts: list(json.posts).map((p) => ({ community: text(p.community, 80), title: text(p.title, 200), body: text(p.body), checkRules: text(p.checkRules, 300) })).filter((p) => p.community && p.body),
    emails: list(json.emails).map((e, i) => ({ subject: text(e.subject, 200), body: text(e.body), sendAfterDays: typeof e.sendAfterDays === "number" ? e.sendAfterDays : i * 3 })).filter((e) => e.subject && e.body),
    checklist: Array.isArray(json.checklist) ? json.checklist.map((c) => text(c, 300)).filter(Boolean) : [],
  };
  return kit.posts.length + kit.emails.length > 0 ? kit : null;
}

function kitMarkdown(idea: Idea, kit: Kit): string {
  return [
    `# Launch kit: ${idea.name}`,
    "",
    "Nothing here has been posted or sent. Read each piece, change it to sound like you, check each community's rules, and send it yourself.",
    "",
    "## Community posts",
    ...kit.posts.flatMap((p, i) => ["", `### ${i + 1}. ${p.community}`, `**Title:** ${p.title}`, "", p.body, "", `_Before posting:_ ${p.checkRules || "read the community's rules on self-promotion and links."}`]),
    "",
    "## Email sequence",
    ...kit.emails.flatMap((e, i) => ["", `### Email ${i + 1} (after ${e.sendAfterDays} day${e.sendAfterDays === 1 ? "" : "s"})`, `**Subject:** ${e.subject}`, "", e.body]),
    "",
    "## Questions to ask people who try it",
    ...kit.checklist.map((c) => `- ${c}`),
    "",
  ].join("\n");
}

/** Items for a person's approval queue. Every one needs a human: nothing in here is ever done by the runner. */
export function actions(idea: Idea, kit: Kit, at: string): unknown {
  let n = 0;
  const item = (kind: string, channel: string, title: string, body: string, extra: Record<string, unknown> = {}) => ({
    id: `${idea.id}-${++n}`,
    idea: idea.id,
    kind,
    channel,
    title,
    body,
    status: "needs_approval",
    requiresHuman: true,
    createdAt: at,
    ...extra,
  });
  return {
    idea: idea.id,
    actions: [
      ...kit.posts.map((p) => item("post", p.community, p.title, p.body, { checkRules: p.checkRules })),
      ...kit.emails.map((e) => item("email", "email", e.subject, e.body, { sendAfterDays: e.sendAfterDays })),
      ...kit.checklist.map((c) => item("review", "feedback", "Ask people who try it", c)),
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------- what is shown

function table(r: Pick<RunResult, "ranked" | "built">, budget: Budget): string {
  const rows = r.ranked.map((x) => {
    const b = r.built.find((y) => y.idea.id === x.idea.id);
    const state = !x.survived ? "killed" : !b ? "to build" : b.build?.ok ? (b.build.needsEyes ? "needs your eyes" : b.build.notes ? "built with notes" : b.launch === "written" ? "built + kit" : "built") : "build stopped";
    const spend = b ? usd(budget.spentOn(`build:${x.idea.id}`) + b.launchSpent) : "-";
    return `  ${String(x.rank).padStart(2)}  ${x.idea.name.slice(0, 28).padEnd(28)}  F${x.average.feasibility.toFixed(1)} W${x.average.willingnessToPay.toFixed(1)} D${x.average.differentiation.toFixed(1)}  ${state.padEnd(13)}  ${spend}`;
  });
  return [`  #   idea                          scores            state          spend`, ...rows, `  total ${usd(budget.spent)}`].join("\n");
}

function summary(r: RunResult, opts: RunOptions, budget: Budget, reason?: string, rollup?: Rollup | null): string {
  const lines: string[] = [`# Venture run ${opts.runId}`, "", `Spent ${usd(budget.spent)} of ${usd(budget.cap)}${r.invested ? ` (${usd(opts.budget)} to start, ${usd(r.invested)} put in during the run)` : ""}. Bar to build: ${opts.bar ?? 6}/10.${opts.topic ? ` Seed: ${opts.topic}` : ""}`, `Posts came from: ${[...new Set(r.rounds.flatMap((x) => Object.keys(x.sources)))].join(", ") || "none"}.`];
  if (reason) lines.push("", `**Result:** ${reason}`);
  if (r.stoppedBy) lines.push("", `**Budget stop:** ${r.stoppedBy}`);
  lines.push("", ...costLines(rollup ?? undefined, budget), "", "## Rounds", "", "| Round | Searched | Real posts | Proposed | Thrown out | Judged | Cleared the bar |", "|---|---|---|---|---|---|---|");
  for (const x of r.rounds) lines.push(`| ${x.n} | ${x.area.slice(0, 50).replace(/\|/g, "/")} | ${x.posts} | ${x.proposed} | ${x.ungrounded.length} | ${x.ranked.length} | ${x.ranked.filter((q) => q.survived).length} |`);
  for (const x of r.rounds) if (x.ungrounded.length) lines.push("", `Round ${x.n} thrown out as not supported by the posts: ${x.ungrounded.map((u) => `${u.name} (${u.reason})`).join("; ")}`);
  lines.push("", "## Ideas", "", "| # | Idea | Feasibility | Pay | Different | Result | Spend |", "|---|---|---|---|---|---|---|");
  for (const x of r.ranked) {
    const b = r.built.find((y) => y.idea.id === x.idea.id);
    const result = x.survived ? (b?.build?.ok ? (b.build.needsEyes ? "needs your eyes: " + b.build.needsEyes[0] : b.build.notes ? "built with notes: " + b.build.notes[0] : "built") + (b.build.tests ? ` · ${b.build.tests.passed} unit test${b.build.tests.passed === 1 ? "" : "s"} passing${b.build.tests.failed ? `, ${b.build.tests.failed} failing` : ""}` : "") : b ? `build stopped${b.build?.stopped ? `: ${b.build.stopped}` : ""}` : "survived") : `killed: ${x.killReason ?? ""}`;
    lines.push(`| ${x.rank} | ${x.idea.name} | ${x.average.feasibility.toFixed(1)} | ${x.average.willingnessToPay.toFixed(1)} | ${x.average.differentiation.toFixed(1)} | ${result.replace(/\|/g, "/")} | ${b ? usd(budget.spentOn(`build:${x.idea.id}`) + b.launchSpent) : "-"} |`);
  }
  const named = r.ranked.filter((x) => x.idea.nameCheck);
  if (named.length) {
    lines.push("", "## Names and domains", "", "Looked up by RDAP; unknown means the registry did not answer, so check it by hand.", "", "| Idea | Domains | Names weighed |", "|---|---|---|");
    for (const x of named) lines.push(`| ${x.idea.name} | ${x.idea.nameCheck!.domains.map(domainLine).join(", ")} | ${x.idea.nameCheck!.considered.map((c) => `${c.name} (${c.status === "not checked" ? c.problems.join("; ") || "not checked" : c.status})`).join(", ").replace(/|/g, "/")} |`);
  }
  lines.push("", "## Every idea");
  for (const x of r.ranked)
    lines.push("", `### ${x.rank}. ${x.idea.name}${x.survived ? " (survived)" : ""}`, x.idea.oneLiner, "", `- Audience: ${x.idea.audience}`, `- Pain: ${x.idea.painPoint}`, `- How well it is grounded: ${x.idea.grounding === "direct" ? "direct (quotes from two or more real posts)" : x.idea.grounding === "partial" ? "partial (one real post)" : "reasoned (no verified post: adjacent tools and a scenario, not evidence)"}`, `- Paying users needed for about $500 a month: ${x.idea.usersFor500 ?? "price not readable"}`, `- Real posts it rests on: ${x.idea.sources.join(", ") || "none"}`, ...x.idea.evidence.slice(0, 3).map((e) => `  - "${e.quote}"`), `- Already exists: ${x.idea.alternatives.slice(0, 4).map((a) => a.name).join("; ") || "nothing found by search (not proof there is nothing)"}`, `- Business case:`, `  - Who pays: ${x.idea.businessCase.buyer || "not given"}`, `  - Nearest paid tools (reasoning): ${x.idea.businessCase.adjacent || "not given"}`, ...(x.idea.businessCase.adjacentEvidence.length ? [`  - Verified quotes about like tools: ${x.idea.businessCase.adjacentEvidence.slice(0, 2).map((e) => `"${e.quote}"`).join(" / ")}`] : []), `  - Scenario (assumptions): ${x.idea.businessCase.scenario || "not given"}`, `  - Money in the posts: ${x.idea.businessCase.payVerified ? x.idea.businessCase.payEvidence.map((e) => `"${e.quote}"`).slice(0, 2).join(" / ") : `none verified (willingness to pay is capped at ${UNPROVEN_WTP_CAP})`}`, `  - Reach: ${x.idea.businessCase.reach || "not given"}`, `  - Economics (assumptions): ${x.idea.businessCase.economics || "not given"}`, `  - Risks: ${x.idea.businessCase.risks || "not given"}`, `  - Cheapest first test: ${x.idea.businessCase.firstTest || "not given"}`, ...(x.idea.research?.length ? [`- Research the Scout ran: ${x.idea.research.join(" | ")}`] : []), `- Pricing: ${x.idea.pricing}`, `- Day one: ${x.idea.mvpScope}`, `- Demo: ${x.idea.demo}`, `- Judges (${x.scores.length}): ${x.scores.map((s) => `${s.basis ? `[${s.basis}] ` : ""}${s.note}`).filter(Boolean).join(" / ") || "no notes"}`);
  for (const b of r.built) {
    lines.push("", `## Built: ${b.idea.name}`, "", `- Folder: ${b.dir}`);
    if (b.sweep?.previews.length) lines.push("- See it:", ...b.sweep.previews.map((p) => `  - \`${p}\``));
    if (b.sweep?.removed.length) lines.push(`- Removed from the folder: ${b.sweep.removed.join(", ")}`);
    if (b.sweep?.findings.length) lines.push(`- **Check these files for a key:** ${[...new Set(b.sweep.findings.map((f) => f.file))].join(", ")}`);
    lines.push(`- Launch kit: ${b.launch === "written" ? "LAUNCH_KIT.md and actions.json (nothing posted)" : (b.note ?? "not written")}`);
  }
  lines.push("", "## Read this first", "", "- Every idea rests on real posts that this program fetched and checked word for word. That shows people complain about the problem. It does not show they would pay.", "- 'Already exists' comes from searching GitHub and Hacker News launches. It misses paid products, so the judges also use what they know.", "- A judge's score is a model's opinion. Real people trying the prototype is the test.", "- Nothing has been posted, emailed or published.");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------------------------- stage 2 and 3

interface BuildEnv {
  opts: RunOptions;
  deps: Deps;
  budget: Budget;
  limits: { diverge: number; build: number; launch: number };
  ledger: RunLedger;
  feed: Feed;
  result: RunResult;
  runDir: string;
  ask: Ask;
  setActive(scope: Scope | undefined): void;
  /** Every saved candidate, so a person can pick another one at the gate. */
  candidates: Candidate[];
}

/**
 * Builds the ideas in `queue`, in their own folders, then writes a launch kit and HANDOFF.html for each one that was built.
 * How many run at once and whether more are pulled from the queue is set by `maxParallel` and `continueWithinBudget`; with `confirmBuild`
 * a person is asked before each build and may stop or pick another candidate.
 */
async function stageBuild(env: BuildEnv, queue: Candidate[], summaryName: string, reason?: string): Promise<RunResult> {
  const { opts, deps, budget, limits, ledger, feed, result, runDir, ask } = env;
  env.setActive(undefined);
  const buildLimit = Math.min(budget.remaining - limits.launch, limits.build);
  if (buildLimit < 0.5) return finish(result, runDir, opts, budget, deps, "Not enough budget is left to build anything.", summaryName);
  const fill = opts.continueWithinBudget !== false;
  let invested = 0;
  if (buildLimit < COST_EXAMPLES.build[1]) {
    deps.log(`[VENTURE] Heads-up: the build allowance is ${usd(buildLimit)}, and a build has cost ${usd(COST_EXAMPLES.build[0])} to ${usd(COST_EXAMPLES.build[1])} or more in our runs. A build that runs out is stopped unfinished${deps.extend ? "; you will be asked before that happens" : "; nobody can be asked to put more in here"}.`);
    feed.emit({ type: "activity", role: "builder", text: `The build allowance is ${usd(buildLimit)}; builds have cost up to ${usd(COST_EXAMPLES.build[1])} or more.` });
  }
  const parallel = Math.max(1, Math.floor(opts.maxParallel ?? 1));
  const pool = new BuildPool({ limit: buildLimit, parallel, fill, minNext: 0.5 });
  const todo = fill ? [...queue] : queue.slice(0, Math.max(1, opts.survivors));
  deps.log(`[VENTURE] Stage 2: building ${fill ? "up to " : ""}${todo.length} prototype(s) from an allowance of ${usd(buildLimit)}${parallel > 1 ? `, ${parallel} at a time` : ""}${fill ? `, pulling the next idea while at least ${usd(MIN_FURTHER_BUILD)} is left` : ""}.`);
  feed.emit({ type: "stage", stage: "build" });

  const live = new Map<string, number>();
  const total = (): number => [...live.values()].reduce((a, b) => a + b, 0);
  const done: { order: number; built: Built }[] = [];
  let next = 0;
  let started = 0;
  let stopAll = false;
  let gate: Promise<unknown> = Promise.resolve();

  /** Takes the next candidate from the queue: asks the person first when asked to, and holds its share of the allowance. */
  const take = async (): Promise<{ c: Candidate; cap: number; order: number; floor: number } | undefined> => {
    if (stopAll || next >= todo.length) return undefined;
    const halt = deps.stopReason?.();
    if (halt) {
      stopAll = true;
      result.stopped = true;
      result.stoppedBy ??= halt;
      deps.log(`[VENTURE] Stopped: ${halt}. ${todo.length - next} idea${todo.length - next === 1 ? " is" : "s are"} kept in candidates.json.`);
      return undefined;
    }
    while (opts.confirmBuild && deps.confirm) {
      const c = todo[next]!;
      const others = env.candidates.filter((x) => x.slug !== c.slug && !todo.slice(0, next).some((t) => t.slug === x.slug));
      const answer = await deps.confirm({ candidate: c, others });
      if (answer === "yes") break;
      if (answer === "no") {
        stopAll = true;
        deps.log("[VENTURE] Stopped before building. The candidates are saved in candidates.json; build one later with --build <run-id>/<idea-slug>.");
        return undefined;
      }
      const picked = env.candidates.find((x) => x.slug === answer.pick);
      if (!picked) continue;
      const at = todo.findIndex((t, i) => i > next && t.slug === picked.slug);
      if (at > next) todo.splice(at, 1);
      todo.splice(next, 1, picked);
    }
    const c = todo[next]!;
    const minNext = started === 0 ? 0.5 : fill ? MIN_FURTHER_BUILD : 0.5;
    let cap = pool.start(todo.length - next, minNext);
    // Out of money with ideas waiting: ask a person, as often as they keep saying yes. Never assumed, never answered for them.
    while (cap === 0 && started > 0 && fill && deps.invest) {
      const answer = await deps.invest({ next: c, waiting: todo.slice(next), remaining: pool.free, suggested: Math.max(1, Math.ceil(MIN_FURTHER_BUILD + 0.5 - pool.free)) });
      if (answer === null || !(answer > 0)) break;
      budget.raiseCap(answer);
      pool.invest(answer);
      invested += answer;
      result.invested = invested;
      feed.emit({ type: "investment", amount: answer, cap: budget.cap });
      deps.log(`[VENTURE] ${usd(answer)} put in; the cap is now ${usd(budget.cap)}.`);
      cap = pool.start(todo.length - next, minNext);
    }
    if (cap === 0) {
      stopAll = true;
      if (started > 0) deps.log(`[VENTURE] ${usd(pool.free)} of the build allowance is left, too little to start ${c.name}. ${todo.length - next} idea${todo.length - next === 1 ? " is" : "s are"} kept in candidates.json: build one later with --build <run-id>/<idea-slug>.`);
      return undefined;
    }
    next++;
    started++;
    return { c, cap, order: started, floor: started };
  };

  /**
   * The design hand-off board of a build that finished: its pictures and facts (nothing to run), written the moment the build is done so it can be opened while the other builds and the
   * launch kits are still going; HANDOFF.html stays on the computer for the interactive page.
   */
  const publishBoard = async (idea: Idea, dir: string, slug: string): Promise<void> => {
    const cand = env.candidates.find((x) => x.slug === idea.id);
    if (!cand) return;
    try {
      const rollup = readRollup(runDir);
      const runName = path.basename(runDir);
      const made = await writeBoard({ candidate: cand, dir, rollup, runId: runName, screenshot: opts.screenshot, ...(deps.capture ? { capture: deps.capture } : {}) });
      const desktop = made.board.screens.find((s) => s.viewport === "desktop");
      const file = await writeHandoff({ candidate: cand, dir, rollup, runId: runName, shot: desktop ? Buffer.from(desktop.data, "base64") : null, write: writeSafe });
      deps.log("[VENTURE] " + idea.name + ": design hand-off board written (" + made.board.screens.length + " picture" + (made.board.screens.length === 1 ? "" : "s") + "): " + made.file + "; interactive page: " + file);
      feed.emit({ type: "handoff_ready", idea: slug, file: made.file, bytes: made.bytes });
    } catch (err) {
      deps.log("[VENTURE] The hand-off page for " + idea.name + " could not be written: " + String((err as Error).message).slice(0, 100));
    }
  };
  /**
   * The Build Judge's cheap checks, run after each phase while the build is still going, so a contradiction is one line to fix in the next phase and not a repair of the whole build at the end.
   * What it finds is left in JUDGE_NOTES.md (the build's instructions say to read it) and removed once nothing is wrong; nothing is stopped, and a page that is not there yet is not judged.
   */
  const earlyJudge = (idea: Idea, dir: string, slug: string): void => {
    try {
      const verdict = deps.judge!(idea, dir);
      const file = path.join(dir, "JUDGE_NOTES.md");
      if (verdict.ok) {
        fs.rmSync(file, { force: true });
        return;
      }
      if (verdict.issues.length === 1 && /no index\.html/i.test(verdict.issues[0]!)) return;
      writeSafe(file, ["# What the Build Judge found so far", "", "Fix each of these in your next phase, and do not write them again:", "", ...verdict.issues.map((x) => "- " + x), ""].join("\n"));
      feed.emit({ type: "activity", role: "builder", idea: slug, text: "Build Judge, early look: " + verdict.issues.length + " thing" + (verdict.issues.length === 1 ? "" : "s") + " to fix in the next phase." });
    } catch {
      // an early look that cannot be made is no reason to stop a build
    }
  };
  const usedLooks: Look[] = [];
  /** Spec calls go one at a time: each is priced and booked to its own idea through the one active scope. */
  let specGate: Promise<unknown> = Promise.resolve();
  type SpecPlan = { ok: true; spent: number; bytes: number } | { ok: false; spent: number; reason: string };
  /**
   * The Planner writes this idea's BUILD_SPEC.md, thinking hard (the reasoning level is a setting, the model is the configured planner). A spec already in the
   * folder (a build being repaired or resumed) is used as it is; one that is missing is written first. If the Planner fails or returns nothing usable the build does
   * not start: the one-line idea is never built from on its own.
   */
  const planSpec = (idea: Idea, dir: string, cap: number, slug: string): Promise<SpecPlan> => {
    const run = async (): Promise<SpecPlan> => {
      const file = path.join(dir, SPEC_FILE);
      try {
        const have = fs.existsSync(file) ? checkSpec(fs.readFileSync(file, "utf8")) : null;
        if (have?.ok) return { ok: true, spent: 0, bytes: Buffer.byteLength(have.text) };
      } catch {
        // unreadable: written again
      }
      const scope = budget.scope(`build:${idea.id}`, cap);
      env.setActive(scope);
      try {
        scope.enter();
        let reply = "";
        try {
          reply = await deps.ask({ role: "SPEC_PLANNER", models: opts.models.specPlanner?.length ? opts.models.specPlanner : opts.models.generator, system: SPEC_SYSTEM, user: specInput(idea), reason: `Build spec for ${idea.name}`, label: consoleLabel("SPEC_PLANNER"), reasoning: opts.specReasoning ?? "high", json: false });
        } finally {
          scope.leave();
        }
        const checked = checkSpec(reply);
        feed.plan.set(slug, scope.spent);
        if (!checked.ok) {
          deps.log(`[VENTURE] ${idea.name}: not built, ${checked.reason}.`);
          return { ok: false, spent: scope.spent, reason: checked.reason ?? "the spec was not usable" };
        }
        writeSafe(file, checked.text);
        deps.log(`[VENTURE] ${idea.name}: BUILD_SPEC.md written for ${usd(scope.spent)}.`);
        feed.emit({ type: "activity", role: "builder", idea: slug, text: "The Planner wrote the build spec." });
        return { ok: true, spent: scope.spent, bytes: Buffer.byteLength(checked.text) };
      } catch (err) {
        const why = err instanceof BudgetExceeded ? "the budget ran out before the spec could be written" : `the Planner could not write it (${String((err as Error).message).slice(0, 120)})`;
        feed.plan.set(slug, scope.spent);
        deps.log(`[VENTURE] ${idea.name}: not built, ${why}.`);
        return { ok: false, spent: scope.spent, reason: why };
      } finally {
        env.setActive(undefined);
        emitCost(feed, runDir);
      }
    };
    const turn = specGate.then(run);
    specGate = turn.catch(() => undefined);
    return turn;
  };
  const worker = async (): Promise<void> => {
    for (;;) {
      const turn = gate.then(take);
      gate = turn.catch(() => undefined);
      const got = await turn;
      if (!got) return;
      const { c, cap, order, floor } = got;
      const idea = c.idea;
      const dir = path.join(runDir, c.slug);
      const log: string[] = [];
      let lastPhase: BuildPhase | null = null;
      /** Money a person put in while this build was running, and how far through its phases it is. */
      let topUp = 0;
      let buildEnded = false;
      /** This build's own events, turned into the ones a phone understands for a normal task. One stream for each build, so builds at once never mix. */
      const stream = new FloorStream(c.slug);
      let progress: { done: number; total: number } | null = null;
      const told = new Map<string, string>();
      feed.emit({ type: "build_started", idea: c.slug, floor, allowance: cap });
      feed.emit({ type: "role", role: "builder", state: "start", idea: c.slug });
      // The Planner writes BUILD_SPEC.md first, while the Planner desk is the one at work. No spec, no build: it is never replaced by the one-line idea.
      feed.emit({ type: "build_phase", idea: c.slug, phase: "plan" });
      lastPhase = "plan";
      const specPlan = await planSpec(idea, dir, cap, c.slug);
      if (idea.monetizationModel === "saas") for (const [rel, text] of Object.entries(SHELL_FILES)) writeSafe(path.join(dir, rel), text);
      if (specPlan.ok) feed.emit({ type: "build_phase", idea: c.slug, phase: "code" });
      if (specPlan.ok) lastPhase = "code";
      if (specPlan.ok) {
        told.set(SPEC_FILE, `${SPEC_FILE}:${specPlan.bytes}`);
        feed.emit({ type: "artifact", idea: c.slug, role: "planner", path: SPEC_FILE, bytes: specPlan.bytes });
      }
      // A look from the bank for this idea, chosen to differ from the ones already given to the other ideas in this run.
      const picked = deps.looks?.pick(idea, path.basename(runDir), usedLooks) ?? null;
      if (picked) usedLooks.push(picked.look);
      const failedBuild: BuildResult = { ok: false, spent: 0, exitCode: null, stopped: specPlan.ok ? undefined : `no BUILD_SPEC.md: ${specPlan.reason}` };
      const built = !specPlan.ok ? failedBuild : await deps.build({
        dir,
        brief: brief(idea),
        task: buildTask(idea, picked !== null, true),
        ...(picked ? { look: { files: picked.files, brief: picked.brief } } : {}),
        // what the Planner spent on the spec is part of this idea's allowance
        limitUsd: Math.max(0.1, cap - specPlan.spent),
        extra: () => topUp,
        onEvent: (raw) => {
          if (raw.type === "phase.end" && deps.judge) earlyJudge(idea, dir, c.slug);
          for (const t of stream.feed(raw as unknown as YimpimEvent)) feed.emit({ type: "floor_event", idea: c.slug, kind: t.kind, payload: t.payload });
        },
        onNearLimit: ({ spent, limit }) => {
          if (!deps.extend) return;
          feed.emit({ type: "activity", role: "builder", idea: c.slug, text: `${idea.name} has used ${usd(spent)} of its ${usd(limit)}: asking whether to put more in.` });
          void (async () => {
            const answer = await deps.extend!({ idea, spent, limit, phase: progress });
            // an answer that comes after the build has stopped is money for nothing: it is not taken
            if (!(answer !== null && answer > 0) || buildEnded) return;
            // new money the person chose to put in: the run's cap and this build's allowance both go up by it
            budget.raiseCap(answer);
            pool.grow(answer);
            topUp += answer;
            invested += answer;
            result.invested = invested;
            feed.emit({ type: "investment", amount: answer, cap: budget.cap });
            deps.log(`[VENTURE] ${idea.name}: ${usd(answer)} put in while it was building; the cap is now ${usd(budget.cap)}.`);
          })().catch(() => undefined);
        },
        shouldStop: (spentHere) => {
          live.set(idea.id, spentHere);
          const halt = deps.stopReason?.();
          if (halt) return halt;
          return budget.spent + total() >= budget.cap - limits.launch ? "the part of the budget set aside for building is used up" : undefined;
        },
        onLine: (line) => {
          log.push(line);
          if (log.length > 4000) log.splice(0, 1000);
          // The workers' lines on the desktop console, condensed: what each is doing and what it cost, as the discovery stage shows its own.
          const shown = consoleLine(line);
          if (shown) deps.log(shown);
          const at = /PHASE (\d+)\/(\d+)/.exec(line);
          if (at) progress = { done: Number(at[1]) - 1, total: Number(at[2]) };
          // Writing the code, or checking it: one at a time, said once each time it changes.
          const phase = phaseOfLine(line);
          if (phase !== null && phase !== lastPhase) {
            lastPhase = phase;
            feed.emit({ type: "build_phase", idea: c.slug, phase });
          }
        },
        onUsage: (usage) => {
          feed.live.set(c.slug, usage);
          emitCost(feed, runDir);
          // The files that tell the story of the build, as they appear and grow.
          for (const a of listArtifacts(dir)) {
            const key = `${a.path}:${a.bytes}`;
            if (told.get(a.path) !== key) {
              told.set(a.path, key);
              feed.emit({ type: "artifact", idea: c.slug, role: a.role, path: a.path, bytes: a.bytes });
            }
          }
        },
      });
      buildEnded = true;
      budget.add(built.spent, `build:${idea.id}`);
      writeBuildToLedger(ledger, idea.id, built);
      feed.live.delete(c.slug);
      live.delete(idea.id);
      let spentHere = built.spent + specPlan.spent;
      // The Build Judge: copy and price must agree with how the product works. A rejected build is repaired, with the judge's exact findings, up to twice within what is left of this idea's allowance, and only stopped if it still fails.
      if (built.ok && deps.judge) {
        let lastTests: TestRun | undefined;
        // The Build Judge's rules, and the build's own unit tests: they run (node --test) and pass, with enough of them, before it is signed off.
        const judgeFinal = (): BuildVerdict => {
          const v = deps.judge!(idea, dir);
          if (!deps.tests) return v;
          try {
            lastTests = deps.tests(dir);
          } catch {
            return v;
          }
          const extra = testIssues(lastTests);
          return extra.length > 0 ? { ok: false, issues: [...v.issues, ...extra] } : v;
        };
        let verdict = judgeFinal();
        let repairs = 0;
        // What the builder already answered as resolved, and the same finding still failing after a repair: neither is sent round again.
        const answered = verdict.ok ? { contested: [] as string[], claim: "" } : contestedFindings(dir, verdict.issues);
        let repeated = false;
        while (!verdict.ok && repairs < MAX_REPAIRS) {
          const fixable = verdict.issues.filter((i) => !answered.contested.includes(i));
          const left = cap + topUp + REPAIR_GRACE - spentHere;
          deps.log(`[VENTURE] ${idea.name}: the Build Judge found ${verdict.issues.length} contradiction${verdict.issues.length === 1 ? "" : "s"} between its pricing and how it works.`);
          feed.emit({ type: "build_judged", idea: c.slug, ok: false, issues: verdict.issues.length, found: verdict.issues.slice(0, 6) });
          if (left < MIN_REPAIR || fixable.length === 0) break;
          repairs++;
          // the floor shows the repair at work (not an idle building) and, after it, the judge looking again
          feed.emit({ type: "build_phase", idea: c.slug, phase: "repair", pass: repairs });
          feed.emit({ type: "activity", role: "builder", idea: c.slug, text: "Repair pass " + repairs + "/" + MAX_REPAIRS + ": fixing the Build Judge's findings." });
          {
            const fixed = await deps.build({ dir, brief: brief(idea), task: fixTask(idea, fixable, true), limitUsd: left, shouldStop: (n) => deps.stopReason?.() ?? (budget.spent + total() + n >= budget.cap - limits.launch ? "the part of the budget set aside for building is used up" : undefined), onLine: (line) => log.push(line) });
            budget.add(fixed.spent, `build:${idea.id}`);
            writeBuildToLedger(ledger, idea.id, fixed);
            spentHere += fixed.spent;
            built.spent = spentHere;
            if (!fixed.ok) break;
            feed.emit({ type: "build_phase", idea: c.slug, phase: "recheck" });
            const asked = verdict.issues.join("\n");
            verdict = judgeFinal();
            if (!verdict.ok && verdict.issues.join("\n") === asked) {
              repeated = true;
              break;
            }
          }
        }
        if (!verdict.ok) {
          // The build works; what is left is notes. It is kept, opened and judged by a person, not thrown away.
          built.notes = verdict.issues;
          const stuck = repeated ? verdict.issues : verdict.issues.filter((i) => answered.contested.includes(i));
          if (stuck.length > 0) built.needsEyes = stuck;
          writeSafe(path.join(dir, "BUILD_JUDGE.md"), judgeReport(verdict.issues, stuck, answered.claim));
          // "With notes" means a working page with copy to fix. A page that does not run is a failed build, not a finished one.
          const smoke = deps.smoke ? await deps.smoke(dir).catch((): SmokeResult => ({ ok: true, problems: [], skipped: "the smoke check could not run" })) : undefined;
          if (smoke && !smoke.ok) {
            built.ok = false;
            built.stopped = "it did not pass the smoke check: " + smoke.problems[0];
            delete built.notes;
            delete built.needsEyes;
            writeSafe(path.join(dir, "BUILD_JUDGE.md"), judgeReport(verdict.issues) + "\n## It does not run\n\n" + smoke.problems.map((x) => "- " + x).join("\n") + "\n");
            deps.log("[VENTURE] " + idea.name + ": the page does not run (" + smoke.problems[0] + "), so it is not kept as built with notes.");
          }
        }
        if (lastTests && lastTests.files > 0) {
          recordTests(dir, lastTests);
          built.tests = { passed: lastTests.passed, failed: lastTests.failed };
        }
        feed.emit({ type: "build_judged", idea: c.slug, ok: verdict.ok, issues: verdict.ok ? 0 : verdict.issues.length, ...(verdict.ok ? {} : { found: verdict.issues.slice(0, 6) }), ...(built.needsEyes ? { needsEyes: true } : {}) });
        feed.emit({ type: "activity", role: "builder", idea: c.slug, text: verdict.ok ? "The Build Judge passed the build." : `The Build Judge found ${verdict.issues.length} problem${verdict.issues.length === 1 ? "" : "s"} to fix.` });
      }
      // The vision pass: a finished page is looked at once against the look it was given, with at most ONE targeted fix pass. It never makes a ready build not ready.
      if (built.ok && deps.layout && deps.vision) {
        const spare = (): number => cap + topUp + REPAIR_GRACE - spentHere;
        feed.emit({ type: "activity", role: "builder", idea: c.slug, text: "Looking at the finished page at a desktop and a phone size." });
        try {
          const seen = await visionPolish(dir, idea.name, {
            capture: deps.layout,
            vision: (o) => deps.vision!(o),
            canAfford: () => spare() >= MIN_REPAIR,
            fix: async ({ task }) => {
              feed.emit({ type: "build_phase", idea: c.slug, phase: "repair", pass: 1 });
              const fixed = await deps.build({ dir, brief: brief(idea), task, limitUsd: spare(), shouldStop: (n) => deps.stopReason?.() ?? (budget.spent + total() + n >= budget.cap - limits.launch ? "the part of the budget set aside for building is used up" : undefined), onLine: (line) => log.push(line) });
              budget.add(fixed.spent, `build:${idea.id}`);
              writeBuildToLedger(ledger, idea.id, fixed);
              spentHere += fixed.spent;
              built.spent = spentHere;
              return { ok: fixed.ok, spent: fixed.spent };
            },
            log: deps.log,
          });
          writeSafe(path.join(dir, "VISION_CHECK.md"), visionReport(idea.name, seen));
          if (seen.after.length > 0 && !seen.skipped) built.notes = [...(built.notes ?? []), ...seen.after.map((i) => `Layout (${i.area}, ${i.viewport}): ${i.finding}`)];
        } catch (err) {
          deps.log(`[VENTURE] ${idea.name}: the vision pass could not run (${String((err as Error).message ?? err).slice(0, 100)}).`);
        }
      }
      // the judge's scratch notes are not part of what is handed over
      removeNotes(dir);
      feed.emit({ type: "role", role: "builder", state: "end", idea: c.slug });
      pool.finish(cap + topUp, spentHere);
      writeSafe(path.join(dir, ".venture", "build.log"), log.join("\n"));
      const sweep = deps.sweep(dir);
      deps.log(`[VENTURE] ${idea.name}: ${built.ok ? "built" : `stopped (${built.stopped ?? `exit ${built.exitCode}`})`} for ${usd(built.spent)}.`);
      if (!built.ok && /share was nearly used/.test(built.stopped ?? "")) deps.log(`[VENTURE] The folder is kept with its spec and what was built so far. Resume it with more money: --build ${path.basename(runDir)}/${c.slug}`);
      feed.emit({ type: "build_finished", idea: c.slug, floor, ok: built.ok, cost: built.spent });
      emitCost(feed, runDir);
      markBuilt(runDir, c.slug, { folder: dir, ok: built.ok });
      if (opts.history !== false) {
        const cand = env.candidates.find((x) => x.slug === c.slug);
        if (cand) recordHistory(opts.outDir, [entryOf({ name: cand.name, audience: cand.audience, problem: cand.pain || cand.oneLiner, oneLiner: cand.oneLiner }, built.ok ? "built" : "failed", path.basename(runDir), cand.slug)]);
      }
      done.push({ order, built: { idea, dir, build: built, sweep, launchSpent: 0, launch: "skipped" } });
      if (built.ok) await publishBoard(idea, dir, c.slug);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, Math.max(1, todo.length)) }, worker));
  // (each finished build's design hand-off board was written when that build finished: see `publishBoard`)
  result.built = done.sort((a, b) => a.order - b.order).map((d) => d.built);
  if (result.built.length === 0) return finish(result, runDir, opts, budget, deps, reason ?? "Nothing was built.", summaryName);
  deps.log(table(result, budget));

  // ------------------------------------------------------------------ stage 3: launch material, one idea at a time so each cost is its own
  if (result.stopped) {
    emitCost(feed, runDir);
    return finish(result, runDir, opts, budget, deps, `Stopped: ${result.stoppedBy}.`, summaryName);
  }
  feed.emit({ type: "stage", stage: "launch" });
  const launchEach = Math.min(limits.launch, budget.remaining) / result.built.length;
  deps.log(`[VENTURE] Stage 3: writing launch kits (up to ${usd(launchEach)} each). Nothing is posted or sent.`);
  for (const b of result.built) {
    if (!b.build?.ok) {
      b.note = "Not written: the build did not finish.";
      continue;
    }
    const scope = budget.scope(`launch:${b.idea.id}`, launchEach);
    env.setActive(scope);
    try {
      // The launch writer works from the same spec the build followed, so what it says about the product is what the product is.
      let spec: string | undefined;
      try {
        spec = fs.readFileSync(path.join(b.dir, SPEC_FILE), "utf8");
      } catch {
        spec = undefined;
      }
      const reply = await ask(scope, "ADVISOR", opts.models.advisor, LAUNCH_SYSTEM, launchInput(b.idea, spec), `Launch kit for ${b.idea.name}`);
      const kit = parseKit(reply);
      if (!kit) {
        b.launch = "skipped";
        b.note = "The launch kit reply could not be read.";
      } else {
        writeSafe(path.join(b.dir, "LAUNCH_KIT.md"), kitMarkdown(b.idea, kit));
        writeSafe(path.join(b.dir, "actions.json"), actions(b.idea, kit, new Date().toISOString()));
        b.launch = "written";
        try {
          feed.emit({ type: "artifact", idea: b.idea.id, role: "launch", path: "LAUNCH_KIT.md", bytes: fs.statSync(path.join(b.dir, "LAUNCH_KIT.md")).size });
        } catch {
          // the file is the record; the line is only the phone's news of it
        }
        feed.emit({ type: "activity", role: "launch_writer", idea: b.idea.id, text: `Wrote the launch kit for ${b.idea.name}.` });
      }
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        b.launch = "budget";
        b.note = "Not written: the budget ran out.";
        result.stoppedBy ??= err.message;
      } else {
        b.note = `Not written: ${String((err as Error).message).slice(0, 100)}`;
      }
    } finally {
      b.launchSpent = scope.spent;
      env.setActive(undefined);
    }
  }

  emitCost(feed, runDir);
  return finish(result, runDir, opts, budget, deps, reason, summaryName);
}

/** What is left in a rejected build's folder to say why. */
const judgeReport = (issues: readonly string[], stuck: readonly string[] = [], claim = ""): string =>
  [
    "# Build Judge",
    "",
    stuck.length > 0 ? "Needs your eyes: the build works, and these were answered by the builder and still fail the same check. Look at the page and decide." : "Built with notes: the build works, and the Build Judge still found these after the repairs.",
    "",
    ...issues.map((x) => "- " + x + (stuck.includes(x) ? " (needs your eyes)" : "")),
    ...(claim ? ["", "## What the builder said it fixed", "", claim] : []),
    "",
  ].join("\n");

/** The ledger's two totals, written to the feed. */
function emitCost(feed: Feed, runDir: string): void {
  const live = feed.live;
  const roll = readRollup(runDir);
  if (!roll) return;
  const build: Record<string, number> = { ...roll.build };
  const tokens: Record<string, number> = {};
  const qa: Record<string, number> = {};
  const roles = roleSpend(roll);
  // A build writes its cost to the ledger only when it ends, so what it has used so far comes from its own usage, and the ledger takes over once it is in.
  for (const [slug, u] of live) {
    // Until the build ends the ledger holds only what the Planner spent on its spec; the build's own usage is on top. Once it is in the ledger, the ledger has it all.
    const ledgered = roll.build[slug] ?? 0;
    build[slug] = ledgered + u.cost;
    roles.builder += u.cost;
    tokens[slug] = u.tokens;
    qa[slug] = qaCost(u);
  }
  const plan: Record<string, number> = Object.fromEntries(feed.plan);
  feed.emit({ type: "cost", discovery: roll.discovery, build, roles, ...(Object.keys(tokens).length ? { buildTokens: tokens } : {}), ...(Object.keys(qa).length ? { buildQa: qa } : {}), ...(Object.keys(plan).length ? { buildPlan: plan } : {}) });
}

/**
 * Dollars each role has spent, from the ledger: the search and the Scout's web turns are the Scout, the Planner finds ideas, the Advisor writes launch
 * kits, the judges score, and anything else spent in a build is the builders'.
 */
export function roleSpend(roll: Rollup): Record<"scout" | "inventor" | "judge" | "builder" | "launch_writer", number> {
  const out = { scout: 0, inventor: 0, judge: 0, builder: 0, launch_writer: 0 };
  for (const [role, cost] of Object.entries(roll.byRole.discovery)) {
    if (role === "SCOUT" || role === "BRAVE") out.scout += cost;
    else if (role === "JUDGE") out.judge += cost;
    else if (role === "ADVISOR") out.launch_writer += cost;
    else out.inventor += cost;
  }
  for (const [role, cost] of Object.entries(roll.byRole.build)) {
    if (role === "ADVISOR") out.launch_writer += cost;
    else if (role === "JUDGE") out.judge += cost;
    else out.builder += cost;
  }
  return out;
}

/**
 * Builds one candidate that an earlier discovery run saved, without searching again: `--build <run-id>/<idea-slug>`. The build is
 * written into that run's folder and its spend goes into that run's ledger as build cost.
 */
export async function buildFromCandidate(opts: RunOptions & { buildFrom: { runId: string; slug: string } }, deps: Deps): Promise<RunResult> {
  const runDir = path.join(opts.outDir, opts.buildFrom.runId);
  const saved = readCandidates(runDir);
  if (!saved) throw new Error(`No candidates.json in ${runDir}. Run a discovery first (npm run venture -- --ideas-only).`);
  const cand = saved.candidates.find((c) => c.slug === opts.buildFrom.slug);
  if (!cand) throw new Error(`No candidate "${opts.buildFrom.slug}" in run ${opts.buildFrom.runId}. Saved: ${saved.candidates.map((c) => c.slug).join(", ") || "none"}.`);
  if (cand.built?.ok && fs.existsSync(path.join(runDir, cand.slug, "index.html"))) throw new Error(`${cand.slug} was already built (${cand.built.folder}). Remove that folder to build it again.`);
  const budget = new Budget(opts.budget);
  const limits = stageLimits(opts.budget, opts.buildBudget);
  const ledger = RunLedger.forRun(runDir);
  const feed = new Feed(runDir, deps.onFeed);
  deps = instrument(deps, feed);
  const result: RunResult = { runDir, ranked: [], rounds: [], built: [], spent: 0 };
  let active: Scope | undefined;
  const stop = deps.subscribeCost((c, who) => {
    active?.add(c);
    if (active) {
      const at = stageOfScope(active.name);
      ledger.record({ stage: at.stage, slug: at.slug, role: who?.role ?? "UNKNOWN", model: who?.model, cost: c });
    }
  });
  const ask: Ask = async (scope, role, models, system, user, why) => {
    scope.enter();
    const at = roleOf(role, scope.name);
    feed.emit({ type: "role", ...at, state: "start" });
    try {
      return await deps.ask({ role, models, system, user, reason: why, label: consoleLabel(role) });
    } finally {
      scope.leave();
      feed.emit({ type: "role", ...at, state: "end" });
    }
  };
  try {
    feed.emit({ type: "run_started", budget: opts.budget, ...(opts.buildBudget ? { buildBudget: opts.buildBudget } : {}), mode: "build" });
    deps.log(`[VENTURE] Building ${cand.name} from run ${opts.buildFrom.runId}. Nothing will be posted or sent.`);
    return await stageBuild({ opts: { ...opts, survivors: 1, continueWithinBudget: false }, deps, budget, limits, ledger, feed, result, runDir, ask, setActive: (s) => void (active = s), candidates: saved.candidates }, [cand], `BUILD_SUMMARY-${cand.slug}.md`, `Built later from run ${opts.buildFrom.runId}: ${cand.slug}.`);
  } finally {
    feed.emit({ type: "stage", stage: "done" });
    stop();
    ledger.close();
  }
}
