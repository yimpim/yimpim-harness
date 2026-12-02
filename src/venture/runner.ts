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
import { checkGrounding, keywordQuery, verifyQuotes, type Alternative, type Evidence } from "./evidence.js";
import { DEFAULT_DOMAINS, TURN_RESERVE, estimateToolFees, normalizeWeb, scoutTools, topUp, type WebResult } from "./scout.js";
import { ensureAdjacent, MAX_USERS_FOR_GOAL, UNPROVEN_WTP_CAP, usersForGoal, addToBlacklist, emptyBlacklist, namesIncumbent, parseAngle, firstJson, numberIdeas, parseCaseReply, parseChecks, parseIdeas, parseQueries, parseScores, rankIdeas, stageLimits, type Idea, type Ranked } from "./funnel.js";
import { braveToEvidence, cleanSite } from "./brave.js";
import { ANGLES, ANGLE_SYSTEM, angleInput, blacklistText, CASE_SYSTEM, DOSSIER_SYSTEM, GENERATE_SYSTEM, RESEARCH_PLAN_SYSTEM, caseInput, researchPlanInput, JUDGE_SYSTEM, LAUNCH_SYSTEM, QUERY_SYSTEM, WEB_SCOUT_SYSTEM, brief, buildTask, critique, generate, judgeInput, launchInput, queryPlan, webScout } from "./prompts.js";
import type { BuildResult, SweepResult } from "./sandbox.js";

type Role = "PLANNER" | "ADVISOR" | "JUDGE";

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
  models: { generator: string[]; advisor: string[]; judges: string[]; scout?: string[] };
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

export interface Deps {
  /** One call to a role's models. The cost reaches the run through `subscribeCost`, as it does for every model call in the harness. */
  ask(o: { role: Role; models: string[]; system: string; user: string; reason: string }): Promise<string>;
  /** Told the price of each call as it is recorded. Returns a function that stops listening. */
  subscribeCost(cb: (usd: number) => void): () => void;
  /** Real posts for each search phrase, numbered from `startAt`. */
  research(queries: string[], startAt: number): Promise<Evidence[]>;
  /** One Scout turn: the model runs OpenRouter's search and fetch tools and what they retrieved comes back as results. Optional: without it there is no web scout. */
  scout?(o: { models: string[]; system: string; user: string; tools: Record<string, unknown>[]; reason: string }): Promise<{ text: string; results: WebResult[]; reportedCost: number }>;
  /** One Brave search, optionally limited to a site. The caller paces and caps them. */
  brave?(o: { query: string; site: string | null }): Promise<WebResult[]>;
  /** What already exists for a short description. */
  alternatives(query: string): Promise<Alternative[]>;
  build(o: { dir: string; brief: string; task: string; limitUsd: number; shouldStop: (spentHere: number) => string | undefined; onLine: (line: string) => void }): Promise<BuildResult>;
  sweep(dir: string): SweepResult;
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
}

type Ask = (scope: Scope, role: Role, models: string[], system: string, user: string, reason: string) => Promise<string>;

const usd = (n: number): string => `$${n.toFixed(2)}`;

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
  const stop = deps.subscribeCost((c) => active?.add(c));
  const bar = opts.bar ?? 6;
  const maxRounds = Math.max(1, opts.rounds ?? 3);
  const plan: ResearchPlan = opts.research ?? { publicSources: true, webScout: false, scoutTurns: 2, domains: DEFAULT_DOMAINS, local: [] };

  /** A guarded call: refused before it is made when it could pass the cap. */
  const ask: Ask = async (scope, role, models, system, user, reason) => {
    scope.enter();
    try {
      return await deps.ask({ role, models, system, user, reason });
    } finally {
      scope.leave();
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
    let passed: Ranked[] = [];
    let webFailed = false;
    let braveFailed = false;
    let braveUsed = 0;
    try {
      for (let n = 1; n <= maxRounds && passed.length === 0; n++) {
        // Round 1 starts from the person's topic or one of the built-in angles. After a rejected round the Planner is made to pick a different corner, away from everything on the blacklist.
        let area = opts.topic ?? ANGLES[(n - 1) % ANGLES.length]!;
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
              find.add(plan.brave.costPerSearch);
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
              find.add(topUp(got.reportedCost, got.results.length));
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
        const posts = gathered.map((p, i) => ({ ...p, id: `E${allPosts.length + i + 1}` }));
        for (const p of posts) round.sources[p.source] = (round.sources[p.source] ?? 0) + 1;
        round.posts = posts.length;
        allPosts.push(...posts);
        if (posts.length < 4) deps.log(`[VENTURE] Round ${n}: only ${posts.length} real post(s) found, so ideas here will have to rest on adjacent tools and scenarios.`);

        const reply = await ask(find, "PLANNER", opts.models.generator, GENERATE_SYSTEM, generate(opts.ideas, posts, [...used], feedback, blacklist.incumbents), `Round ${n}: ideas from ${posts.length} real posts`);
        const proposed = parseIdeas(reply);
        if (proposed.length === 0) deps.log(`[VENTURE] Round ${n}: no usable ideas in the reply: ${redactOutbound(reply).replace(/s+/g, " ").slice(0, 300)}`);
        round.proposed = proposed.length;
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
          if (users !== null && users > MAX_USERS_FOR_GOAL) {
            round.ungrounded.push({ name: idea.name, reason: `it needs ${users} paying users to reach about $500 a month, which is not a small-niche business` });
            continue;
          }
          grounded.push({ ...idea, evidence: q.verified, sources: q.urls, grounding: q.urls.length >= 2 ? "direct" : q.urls.length === 1 ? "partial" : "reasoned", usersFor500: users, businessCase: { ...idea.businessCase, payVerified: pay.ok } });
        }
        deps.log(`[VENTURE] Round ${n}: ${posts.length} posts, ${proposed.length} ideas proposed, ${grounded.length} grounded${round.ungrounded.length ? ` (${round.ungrounded.length} thrown out: not supported by the posts)` : ""}.`);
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
                find.add(plan.brave.costPerSearch);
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
          if (round.braveSearches) deps.log(`[VENTURE] Round ${n}: ${round.braveSearches} Brave search(es), ${researchPosts.length} new post(s) to check the business cases.`);
        }
        const scored = await Promise.all(
          opts.models.judges.map(async (model) => {
            try {
              return parseScores(await ask(find, "JUDGE", [model], JUDGE_SYSTEM, judgeInput(grounded), `Round ${n}: scoring ${grounded.length} ideas`), grounded.map((g) => g.id));
            } catch (err) {
              if (err instanceof BudgetExceeded) result.stoppedBy = err.message;
              else deps.log(`[VENTURE] A judge failed: ${String((err as Error).message).slice(0, 120)}`);
              return new Map();
            }
          })
        );
        round.ranked = rankIdeas(grounded, scored, opts.survivors, bar);
        everyone.push(...round.ranked);
        writeSafe(path.join(runDir, `round-${n}.json`), { area, queries: round.queries, posts: posts.map((p) => ({ id: p.id, url: p.url, date: p.date })), ungrounded: round.ungrounded, ranked: round.ranked.map((r) => ({ id: r.idea.id, name: r.idea.name, survived: r.survived, average: r.average, killReason: r.killReason, sources: r.idea.sources })) });
        deps.log(table({ ranked: round.ranked, built: [] }, budget));
        passed = round.ranked.filter((r) => r.survived);
        if (passed.length === 0) {
          feedback = critique(round.ranked);
          addToBlacklist(blacklist, round.ranked);
          deps.log(`[VENTURE] Round ${n}: nothing cleared the bar of ${bar}.${n < maxRounds ? " Going back to the search." : ""}`);
        }
      }
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      result.stoppedBy = err.message;
    }
    writeSafe(path.join(runDir, "evidence.json"), allPosts);
    result.ranked = passed.length ? result.rounds.at(-1)!.ranked : [...everyone].sort((a, b) => b.total - a.total).map((r, i) => ({ ...r, rank: i + 1 }));

    if (passed.length === 0) {
      result.rejected = true;
      if (opts.onFail === "dossier" && everyone.length > 0) await dossier(result, runDir, find, opts, ask, deps);
      return finish(result, runDir, opts, budget, deps, `No idea cleared the bar of ${bar}/10 in ${result.rounds.length} round${result.rounds.length === 1 ? "" : "s"}. Nothing was built.${opts.onFail === "dossier" ? " A research note on the best of them was written (DOSSIER.md)." : " The run was cancelled so the rest of the budget is kept."}`);
    }
    if (opts.ideasOnly) return finish(result, runDir, opts, budget, deps, "Ideas only: nothing was built. The ones marked survived are the ones that would have been.");

    // ------------------------------------------------------------------ stage 2: build each survivor in its own folder
    active = undefined;
    const survivors = passed.map((p) => p.idea);
    const buildLimit = Math.min(budget.remaining - limits.launch, limits.build);
    if (buildLimit < 0.5) return finish(result, runDir, opts, budget, deps, "Not enough budget is left to build anything.");
    const share = buildLimit / survivors.length;
    deps.log(`[VENTURE] Stage 2: building ${survivors.length} prototype(s), up to ${usd(share)} each.`);
    const live = new Map<string, number>();
    const total = (): number => [...live.values()].reduce((a, b) => a + b, 0);
    result.built = await Promise.all(
      survivors.map(async (idea): Promise<Built> => {
        const dir = path.join(runDir, idea.id);
        const log: string[] = [];
        const built = await deps.build({
          dir,
          brief: brief(idea),
          task: buildTask(idea),
          limitUsd: share,
          shouldStop: (spentHere) => {
            live.set(idea.id, spentHere);
            return budget.spent + total() >= opts.budget - limits.launch ? "the part of the budget set aside for building is used up" : undefined;
          },
          onLine: (line) => {
            log.push(line);
            if (log.length > 4000) log.splice(0, 1000);
          },
        });
        budget.add(built.spent, `build:${idea.id}`);
        live.delete(idea.id);
        writeSafe(path.join(dir, ".venture", "build.log"), log.join("\n"));
        const sweep = deps.sweep(dir);
        deps.log(`[VENTURE] ${idea.name}: ${built.ok ? "built" : `stopped (${built.stopped ?? `exit ${built.exitCode}`})`} for ${usd(built.spent)}.`);
        return { idea, dir, build: built, sweep, launchSpent: 0, launch: "skipped" };
      })
    );
    deps.log(table(result, budget));

    // ------------------------------------------------------------------ stage 3: launch material, one idea at a time so each cost is its own
    const launchEach = Math.min(limits.launch, budget.remaining) / result.built.length;
    deps.log(`[VENTURE] Stage 3: writing launch kits (up to ${usd(launchEach)} each). Nothing is posted or sent.`);
    for (const b of result.built) {
      if (!b.build?.ok) {
        b.note = "Not written: the build did not finish.";
        continue;
      }
      const scope = budget.scope(`launch:${b.idea.id}`, launchEach);
      active = scope;
      try {
        const reply = await ask(scope, "ADVISOR", opts.models.advisor, LAUNCH_SYSTEM, launchInput(b.idea), `Launch kit for ${b.idea.name}`);
        const kit = parseKit(reply);
        if (!kit) {
          b.launch = "skipped";
          b.note = "The launch kit reply could not be read.";
        } else {
          writeSafe(path.join(b.dir, "LAUNCH_KIT.md"), kitMarkdown(b.idea, kit));
          writeSafe(path.join(b.dir, "actions.json"), actions(b.idea, kit, new Date().toISOString()));
          b.launch = "written";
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
        active = undefined;
      }
    }
    return finish(result, runDir, opts, budget, deps);
  } finally {
    stop();
  }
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

function finish(result: RunResult, runDir: string, opts: RunOptions, budget: Budget, deps: Deps, reason?: string): RunResult {
  result.spent = budget.spent;
  writeSafe(path.join(runDir, "SUMMARY.md"), summary(result, opts, budget, reason));
  deps.log(`[VENTURE] Done. ${usd(budget.spent)} of ${usd(opts.budget)} spent. Read ${path.join(runDir, "SUMMARY.md")}`);
  return result;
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
    const state = !x.survived ? "killed" : !b ? "to build" : b.build?.ok ? (b.launch === "written" ? "built + kit" : "built") : "build stopped";
    const spend = b ? usd(budget.spentOn(`build:${x.idea.id}`) + b.launchSpent) : "-";
    return `  ${String(x.rank).padStart(2)}  ${x.idea.name.slice(0, 28).padEnd(28)}  F${x.average.feasibility.toFixed(1)} W${x.average.willingnessToPay.toFixed(1)} D${x.average.differentiation.toFixed(1)}  ${state.padEnd(13)}  ${spend}`;
  });
  return [`  #   idea                          scores            state          spend`, ...rows, `  total ${usd(budget.spent)}`].join("\n");
}

function summary(r: RunResult, opts: RunOptions, budget: Budget, reason?: string): string {
  const lines: string[] = [`# Venture run ${opts.runId}`, "", `Spent ${usd(budget.spent)} of ${usd(opts.budget)}. Bar to build: ${opts.bar ?? 6}/10.${opts.topic ? ` Seed: ${opts.topic}` : ""}`, `Posts came from: ${[...new Set(r.rounds.flatMap((x) => Object.keys(x.sources)))].join(", ") || "none"}.`];
  if (reason) lines.push("", `**Result:** ${reason}`);
  if (r.stoppedBy) lines.push("", `**Budget stop:** ${r.stoppedBy}`);
  lines.push("", `Research and judging cost ${usd(budget.spentOn("diverge"))}.`, "", "## Rounds", "", "| Round | Searched | Real posts | Proposed | Thrown out | Judged | Cleared the bar |", "|---|---|---|---|---|---|---|");
  for (const x of r.rounds) lines.push(`| ${x.n} | ${x.area.slice(0, 50).replace(/\|/g, "/")} | ${x.posts} | ${x.proposed} | ${x.ungrounded.length} | ${x.ranked.length} | ${x.ranked.filter((q) => q.survived).length} |`);
  for (const x of r.rounds) if (x.ungrounded.length) lines.push("", `Round ${x.n} thrown out as not supported by the posts: ${x.ungrounded.map((u) => `${u.name} (${u.reason})`).join("; ")}`);
  lines.push("", "## Ideas", "", "| # | Idea | Feasibility | Pay | Different | Result | Spend |", "|---|---|---|---|---|---|---|");
  for (const x of r.ranked) {
    const b = r.built.find((y) => y.idea.id === x.idea.id);
    const result = x.survived ? (b?.build?.ok ? "built" : b ? `build stopped${b.build?.stopped ? `: ${b.build.stopped}` : ""}` : "survived") : `killed: ${x.killReason ?? ""}`;
    lines.push(`| ${x.rank} | ${x.idea.name} | ${x.average.feasibility.toFixed(1)} | ${x.average.willingnessToPay.toFixed(1)} | ${x.average.differentiation.toFixed(1)} | ${result.replace(/\|/g, "/")} | ${b ? usd(budget.spentOn(`build:${x.idea.id}`) + b.launchSpent) : "-"} |`);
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
