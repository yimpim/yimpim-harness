/**
 * `npm run venture -- --budget 20 --ideas 6 --survivors 2 --topic "optional seed"`
 * An experiment beside the harness: it uses the harness's roles, client and cost reports, and nothing of its task state.
 */
import path from "node:path";
import { resolveConfig } from "../settings.js";
import { OpenRouterClient } from "../openrouter.js";
import { loadApiKey } from "../secrets.js";
import { events } from "../events.js";
import { asWorker, runLabeledCompletion } from "../agentLoop.js";
import { pickJudges } from "../commandPanel.js";
import { allowEnvNames } from "../outputRedaction.js";
import { costOf } from "./budget.js";
import { buildPrototype, prepareWorkspace, sweepWorkspace } from "./sandbox.js";
import { findAlternatives, gatherEvidence } from "./evidence.js";
import { DEFAULT_DOMAINS, extractResults, loadLocalEvidence } from "./scout.js";
import { braveSearcher, type BraveMode } from "./brave.js";
import { DEFAULT_BUILD_BUDGET, DEFAULT_RUN_BUDGET, MIN_OUTSIDE_BUILD } from "./funnel.js";
import { runVenture, type Deps, type ResearchPlan } from "./runner.js";

export interface VentureArgs {
  budget: number;
  buildBudget?: number;
  ideas: number;
  survivors: number;
  topic?: string;
  ideasOnly: boolean;
  rounds: number;
  bar: number;
  onFail: "cancel" | "dossier";
  /** Set only when --web-scout or --no-web-scout was typed. */
  webScout?: boolean;
  evidenceDir?: string;
  /** --no-brave was typed. */
  noBrave: boolean;
  braveMode: BraveMode;
  bravePool: number;
  braveMax: number;
  bravePerIdea: number;
  braveCost: number;
  scoutTurns: number;
  domains: string[];
  outDir: string;
}

/** Below this the web scout is not turned on by itself: each search and fetch is paid for, and the ideas stage gets only 40% of the cap. */
export const WEB_SCOUT_MIN_BUDGET = 1;

/**
 * Where the posts come from. The web scout is on by default when the budget allows, and off with --no-web-scout. A folder of the
 * person's own files given alone (--evidence without --web-scout) is the whole evidence: no web scout and no public sources.
 */
export function researchPlan(a: Pick<VentureArgs, "budget" | "webScout" | "evidenceDir" | "scoutTurns" | "domains"> & Partial<Pick<VentureArgs, "noBrave" | "braveMode" | "bravePool" | "braveMax" | "bravePerIdea" | "braveCost">>, braveKey = false): Omit<ResearchPlan, "local"> & { note?: string } {
  const folderAlone = !!a.evidenceDir && a.webScout !== true;
  if (folderAlone) return { publicSources: false, webScout: false, scoutTurns: a.scoutTurns, domains: a.domains, note: "Using only the files in your evidence folder." };
  // Brave is cheaper and does the same job, so the OpenRouter web scout only runs by default when there is no Brave key.
  const web = a.webScout ?? (a.budget >= WEB_SCOUT_MIN_BUDGET && !(braveKey && !a.noBrave));
  const brave = braveKey && !a.noBrave ? { brave: { perIdea: a.bravePerIdea ?? 4, maxSearches: a.braveMax ?? 60, costPerSearch: a.braveCost ?? 0.003, poolSearches: a.bravePool ?? 4, maxText: a.braveMode === "search" ? 700 : 1500 } } : {};
  return { publicSources: true, webScout: web, scoutTurns: a.scoutTurns, domains: a.domains, ...brave, ...(a.webScout === undefined && !web ? { note: braveKey && !a.noBrave ? "The OpenRouter web scout is off because Brave Search is on. Add --web-scout to use both." : `The web scout is off: a budget under $${WEB_SCOUT_MIN_BUDGET} is too small for paid searches. Add --web-scout to force it.` } : {}) };
}

const HELP = `Usage: npm run venture -- [--budget 6] [--build-budget 5] [--ideas 6] [--survivors 2] [--topic "seed"] [--rounds 3] [--bar 6] [--on-fail cancel|dossier] [--evidence folder] [--web-scout|--no-web-scout] [--no-brave] [--out .ventures]
  --budget     Hard dollar cap for the whole run (default 6). No model call is made that could pass it.
  --build-budget  Dollars kept for building, apart from research and judging (default 5 when the budget is 6 or more; a smaller budget splits 40/40/20). The budget must exceed it by at least 1.
  --ideas      Most ideas to look for in a round (default 6, at most 20).
  --survivors  How many get built (default 2, at most 4).
  --topic      An optional seed to follow loosely.
  --rounds     How many times the search starts over when the judges reject everything (default 3).
  --bar        The average score out of 10 an idea needs to be built (default 6).
  --on-fail    When every round is rejected: cancel (default), or dossier = write a research note on the best ones.
  --evidence   A folder of your own files (saved threads, reviews, emails, notes). Alone, it is the only evidence used.
  --web-scout  Use OpenRouter's server-side web search and fetch (reddit.com, news.ycombinator.com, community.shopify.com) to find real posts. On by default for budgets of $1 or more; --no-web-scout turns it off.
  --scout-turns  Most paid web searches in a round (1 to 3, default 2).
  --scout-domains  Sites the scout may search, comma separated.
  --no-brave   Do not use Brave Search. With BRAVE_API_KEY set in the environment, the Planner tells the Scout where to check each idea's business case (a seller forum, a trade forum, an app store, a competitor's pricing page) and Brave searches there.
  --brave-mode  context (default: Brave's LLM Context, the relevant passages of each page, longer text) or search (results with short snippets, cheaper but thinner).
  --brave-pool  Brave searches per round that fill the pool of real posts before any idea is written (0 to 8, default 4).
  --brave-max  Most Brave searches in the whole run (default 60).
  --brave-per-idea  Most searches for one idea (1 to 6, default 4).
  --brave-cost  Dollars counted against the budget for each Brave search (default 0.003, a paid-plan price; 0 on a free plan).
  --ideas-only Stop after ideas are found and judged (a few cents). Nothing is built.
  --out        Where runs are written (default .ventures, which git ignores).`;

export function parseVentureArgs(argv: string[]): VentureArgs | string {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h")) return HELP;
  const budget = get("budget") === undefined ? DEFAULT_RUN_BUDGET : Number(get("budget"));
  if (!Number.isFinite(budget) || budget <= 0) return `--budget must be a number of dollars (for example --budget 20).

${HELP}`;
  const buildGiven = get("build-budget") !== undefined;
  const buildBudget = buildGiven ? Number(get("build-budget")) : budget >= DEFAULT_RUN_BUDGET ? DEFAULT_BUILD_BUDGET : undefined;
  if (buildGiven && !(buildBudget! > 0)) return "--build-budget must be a number of dollars above 0.";
  if (buildGiven && budget - buildBudget! < MIN_OUTSIDE_BUILD) return `--budget must be at least ${MIN_OUTSIDE_BUILD} dollar more than --build-budget, so research and judging do not use the build allowance.`;
  const ideas = get("ideas") === undefined ? 6 : Math.floor(Number(get("ideas")));
  const survivors = get("survivors") === undefined ? 2 : Math.floor(Number(get("survivors")));
  if (!(ideas >= 2 && ideas <= 20)) return "--ideas must be from 2 to 20.";
  if (!(survivors >= 1 && survivors <= 4 && survivors <= ideas)) return "--survivors must be from 1 to 4, and no more than --ideas.";
  const rounds = get("rounds") === undefined ? 3 : Math.floor(Number(get("rounds")));
  const bar = get("bar") === undefined ? 6 : Number(get("bar"));
  const onFail = get("on-fail") ?? "cancel";
  if (!(rounds >= 1 && rounds <= 6)) return "--rounds must be from 1 to 6.";
  if (!(bar >= 1 && bar <= 10)) return "--bar must be from 1 to 10.";
  if (onFail !== "cancel" && onFail !== "dossier") return "--on-fail must be cancel or dossier.";
  const scoutTurns = get("scout-turns") === undefined ? 2 : Math.floor(Number(get("scout-turns")));
  if (!(scoutTurns >= 1 && scoutTurns <= 3)) return "--scout-turns must be from 1 to 3.";
  if (argv.includes("--web-scout") && argv.includes("--no-web-scout")) return "Choose --web-scout or --no-web-scout, not both.";
  const domains = (get("scout-domains") ?? DEFAULT_DOMAINS.join(",")).split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (domains.length === 0) return "--scout-domains needs at least one site.";
  const evidence = get("evidence");
  const braveMax = get("brave-max") === undefined ? 60 : Math.floor(Number(get("brave-max")));
  const bravePerIdea = get("brave-per-idea") === undefined ? 4 : Math.floor(Number(get("brave-per-idea")));
  const braveCost = get("brave-cost") === undefined ? 0.003 : Number(get("brave-cost"));
  const braveMode = get("brave-mode") ?? "context";
  if (braveMode !== "search" && braveMode !== "context") return "--brave-mode must be search or context.";
  const bravePool = get("brave-pool") === undefined ? 4 : Math.floor(Number(get("brave-pool")));
  if (!(bravePool >= 0 && bravePool <= 8)) return "--brave-pool must be from 0 to 8.";
  if (!(braveMax >= 0 && braveMax <= 500)) return "--brave-max must be from 0 to 500.";
  if (!(bravePerIdea >= 1 && bravePerIdea <= 6)) return "--brave-per-idea must be from 1 to 6.";
  if (!(braveCost >= 0 && braveCost <= 0.05)) return "--brave-cost must be from 0 to 0.05 dollars.";
  return { ...(buildBudget !== undefined ? { buildBudget } : {}), noBrave: argv.includes("--no-brave"), braveMode: braveMode as BraveMode, bravePool, braveMax, bravePerIdea, braveCost, budget, ideas, survivors, topic: get("topic"), ideasOnly: argv.includes("--ideas-only"), rounds, bar, onFail, webScout: argv.includes("--web-scout") ? true : argv.includes("--no-web-scout") ? false : undefined, evidenceDir: evidence ? path.resolve(evidence) : undefined, scoutTurns, domains, outDir: path.resolve(get("out") ?? ".ventures") };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = parseVentureArgs(argv);
  if (typeof args === "string") {
    console.log(args);
    return argv.includes("--help") || argv.includes("-h") ? 0 : 1;
  }
  const { config } = resolveConfig({ repoRoot: process.cwd() });
  allowEnvNames(config.safety?.passEnv ?? []);
  const key = loadApiKey().key;
  if (!key) {
    console.error("No OpenRouter key is set up. Run `yimpim setup` first.");
    return 1;
  }
  const client = new OpenRouterClient(key, config);
  const models = config.models as unknown as Record<string, string[] | undefined>;
  const advisor = models.advisor?.length ? models.advisor : (models.planner ?? []);
  // Finding the idea decides everything, so it uses the Planner's models and not the cheap Advisor ones.
  const generator = models.planner?.length ? models.planner : advisor;
  const judges = pickJudges(config.models as never);
  if (generator.length === 0 || judges.length === 0) {
    console.error("The Planner and Judges roles have no models. Run `yimpim setup`.");
    return 1;
  }

  const listeners = new Set<(usd: number) => void>();
  events.onUsage((_agent, _model, usage) => {
    const cost = costOf({ cost: usage.cost, tokens: usage.total });
    for (const cb of listeners) cb(cost);
  });
  const deps: Deps = {
    ask: (o) => runLabeledCompletion({ client, models: o.models, messages: [{ role: "system", content: o.system }, { role: "user", content: o.user }] as never, agentName: o.role, jsonMode: true, reason: o.reason }),
    research: (queries, startAt) => gatherEvidence(queries, undefined, 40, startAt),
    scout: async (o) => {
      // The price OpenRouter reports for this one turn, kept apart so the runner can add only what the tools would have cost beyond it.
      let reported = 0;
      const off = events.onUsage((agent, _model, usage) => {
        if (agent === "SCOUT") reported += costOf({ cost: usage.cost, tokens: usage.total });
      });
      try {
        const message = await asWorker("SCOUT", o.models, o.reason, () => client.complete(o.models, [{ role: "system", content: o.system }, { role: "user", content: o.user }] as never, { agent: "SCOUT", serverTools: o.tools }));
        const text = typeof message === "string" ? message : String(message?.content ?? "");
        return { text, results: extractResults(message), reportedCost: reported };
      } finally {
        (off as unknown as (() => void) | undefined)?.();
      }
    },
    alternatives: (query) => findAlternatives(query),
    ...(process.env.BRAVE_API_KEY ? { brave: ((search) => (o: { query: string; site: string | null }) => search(o.query, o.site))(braveSearcher({ key: process.env.BRAVE_API_KEY, mode: args.braveMode })) } : {}),
    subscribeCost: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    build: (o) => {
      prepareWorkspace(o.dir, o.brief);
      return buildPrototype(o);
    },
    sweep: sweepWorkspace,
    log: (line) => console.log(line),
  };
  const runId = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  console.log(`[VENTURE] Run ${runId}. Budget ${args.budget.toFixed(2)} dollars${args.buildBudget ? ` (${args.buildBudget.toFixed(2)} of it for building)` : ""}, up to ${args.ideas} ideas a round, ${args.rounds} rounds, ${args.survivors} to build. Nothing will be posted or sent.`);
  const plan = researchPlan(args, !!process.env.BRAVE_API_KEY);
  if (plan.brave) console.log(`[VENTURE] Brave Search is on: up to ${plan.brave.maxSearches} searches, ${plan.brave.perIdea} per idea.`);
  else if (!args.noBrave && !process.env.BRAVE_API_KEY) console.log("[VENTURE] Brave Search is off: set BRAVE_API_KEY to let the Planner send the Scout to check each idea's business case.");
  if (plan.note) console.log(`[VENTURE] ${plan.note}`);
  const local = args.evidenceDir ? loadLocalEvidence(args.evidenceDir) : [];
  if (args.evidenceDir) console.log(`[VENTURE] ${local.length} post(s) read from ${args.evidenceDir}.`);
  if (args.evidenceDir && local.length === 0 && !plan.publicSources) {
    console.error("The evidence folder has no readable .txt, .md, .csv, .json or .log files with enough text.");
    return 1;
  }
  const result = await runVenture({ ...args, runId, research: { ...plan, local }, models: { generator, advisor, judges, scout: generator } }, deps);
  return args.ideasOnly || result.built.some((b) => b.build?.ok) ? 0 : 2;
}

if (process.argv[1] && /venture[\\/]cli\.(ts|js)$/.test(process.argv[1])) {
  main().then((code) => process.exit(code), (err) => {
    console.error(`[VENTURE] ${(err as Error).message}`);
    process.exit(1);
  });
}
