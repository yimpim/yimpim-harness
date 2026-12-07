/**
 * `npm run venture -- --budget 20 --ideas 6 --survivors 2 --topic "optional seed"`
 * An experiment beside the harness: it uses the harness's roles, client and cost reports, and nothing of its task state.
 */
import fs from "node:fs";
import path from "node:path";
import { resolveConfig } from "../settings.js";
import { OpenRouterClient } from "../openrouter.js";
import { loadApiKey } from "../secrets.js";
import { events } from "../events.js";
import { asWorker, runLabeledCompletion } from "../agentLoop.js";
import { pickJudges } from "../commandPanel.js";
import { allowEnvNames } from "../outputRedaction.js";
import { costOf } from "./budget.js";
import { judgeBuild } from "./buildJudge.js";
import { smokeCheck } from "./smoke.js";
import { captureWithPlaywright } from "./vision.js";
import { runUnitTests } from "./unitTests.js";
import { ventureLooks } from "./look.js";
import { buildPrototype, prepareWorkspace, sweepWorkspace } from "./sandbox.js";
import { findAlternatives, gatherEvidence } from "./evidence.js";
import { DEFAULT_DOMAINS, extractResults, loadLocalEvidence } from "./scout.js";
import { braveSearcher, type BraveMode } from "./brave.js";
import { DEFAULT_BUILD_BUDGET, DEFAULT_RUN_BUDGET, MIN_OUTSIDE_BUILD } from "./funnel.js";
import { gatewayLookup } from "./domains.js";
import { findTopic, recordTopicRun, topicsPath } from "./topics.js";
import { buildFromCandidate, runVenture, type Deps, type ResearchPlan } from "./runner.js";
import { parseBuildTarget, type Candidate } from "./candidates.js";
import { connectVentureLink, type VentureLink } from "./remote.js";
import type { FeedEvent } from "./feed.js";
import { BRAVE_NOTICE, readPreferences, shouldShowBraveNotice, writePreferences } from "./preferences.js";
import { askToExtend, askToInvest, enableVenture, offerBraveKey } from "./setup.js";
import { loadBraveKey } from "../secrets.js";
import readline from "node:readline/promises";

export interface VentureArgs {
  /** Put this run on the phone link: it appears as a terminal and its progress is sent. */
  remote: boolean;
  /** Build one candidate an earlier run saved, with no search: --build <run-id>/<idea-slug>. */
  buildFrom?: { runId: string; slug: string };
  /** The topic this run was started from (--from-topic <id>); its text is the topic seed, and it is marked explored with how the run ended. */
  fromTopic?: string;
  /** Ask before each build: yes, no, or pick another candidate. */
  confirmBuild: boolean;
  /** Builds that may run at once. */
  maxParallel: number;
  /** After the first build, start the next idea that cleared the bar while enough of the build allowance is left. */
  continueWithinBudget: boolean;
  /** Never show the Brave Search notice again. */
  dismissBraveNotice: boolean;
  budget: number;
  buildBudget?: number;
  ideas: number;
  survivors: number;
  topic?: string;
  ideasOnly: boolean;
  /** Most search rounds; when it is not given, the discovery budget decides (see autoRounds). */
  rounds?: number;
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
  screenshot?: boolean;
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

const HELP = `Usage: npm run venture -- [--budget 6] [--build-budget 5] [--ideas 6] [--survivors 4] [--topic "seed"] [--rounds 3] [--bar 6] [--on-fail cancel|dossier] [--evidence folder] [--web-scout|--no-web-scout] [--no-brave] [--out .ventures]
  --budget     Hard dollar cap for the whole run (default 6, or what /venture saved). No model call is made that could pass it.
  --build-budget  Dollars kept for building, apart from research and judging (default 5 when the budget is 6 or more; a smaller budget splits 40/40/20). The budget must exceed it by at least 1.
  --ideas      Most ideas to look for in a round (default 6, at most 20).
  --survivors  The most ideas to build (default 4). The best idea is built first with the whole build allowance; the next is built if enough is left, and when the money runs out you are asked whether to put in more.
  --topic      An optional seed to follow loosely.
  --rounds     Most times the search starts over when the judges reject everything (1 to 8). Without it, the discovery budget decides: about one round per 12 cents, at least 3 and at most 8. The search stops at the first round that clears the bar.
  --bar        The average score out of 10 an idea needs to be built (default 6).
  --on-fail    When every round is rejected: cancel (default), or dossier = write a research note on the best ones.
  --evidence   A folder of your own files (saved threads, reviews, emails, notes). Alone, it is the only evidence used.
  --web-scout  Use OpenRouter's server-side web search and fetch (reddit.com, news.ycombinator.com, community.shopify.com) to find real posts. On by default for budgets of $1 or more; --no-web-scout turns it off.
  --scout-turns  Most paid web searches in a round (1 to 3, default 2).
  --scout-domains  Sites the scout may search, comma separated.
  --no-brave   Do not use Brave Search. With a Brave key saved ("yimpim brave-key") or BRAVE_API_KEY set, the Planner tells the Scout where to check each idea's business case (a seller forum, a trade forum, an app store, a competitor's pricing page) and Brave searches there.
  --brave-mode  context (default: Brave's LLM Context, the relevant passages of each page, longer text) or search (results with short snippets, cheaper but thinner).
  --brave-pool  Brave searches per round that fill the pool of real posts before any idea is written (0 to 8, default 4).
  --brave-max  Most Brave searches in the whole run (default 60).
  --brave-per-idea  Most searches for one idea (1 to 6, default 4).
  --brave-cost  Dollars counted against the budget for each Brave search (default 0.003, a paid-plan price; 0 on a free plan).
  --ideas-only Stop after ideas are found and judged (a few cents). Nothing is built. The ideas that cleared the bar, and the runners-up, are saved with their evidence in <out>/<run-id>/candidates.json.
  --from-topic <id>: start a run seeded with one of your saved topics (yimpim venture topic add "<text>"). The topic is marked explored, with how the run ended.
  --build      <run-id>/<idea-slug>: build one candidate that an earlier run saved, with no new search. The build goes into that run's folder.
  --confirm-build  Ask before each build [y/N/pick-other]: yes builds it, no stops (the candidates stay saved), pick-other chooses another candidate. Needs a terminal.
  --max-parallel  Builds that run at once (1 to 4, default 1). They share the build allowance.
  --split-evenly  Share the build allowance equally between the ideas to build, instead of the best idea first with the whole allowance. (--continue-within-budget is the default and is still accepted.)
  --remote     Put this run on your paired phone: it shows up as its own terminal and sends the run's progress. Needs YIMPIM Pro linked (yimpim link). The phone can watch and fetch hand-off pages, not change anything.
  --dismiss-brave-notice  Never show the note about Brave Search, or ask for a key, again (kept in <out>/preferences.json). Add or change the key any time with "yimpim brave-key".
  --no-screenshot  Do not take a still picture of each built site for its hand-off board.
  The Venture Studio skill must be on first: /venture in a session, or yimpim venture on (or yimpim config set venture.enabled true)
  --out        Where runs are written (default .ventures, which git ignores).`;

export function parseVentureArgs(argv: string[], defaults: { budget: number; buildBudget: number } = { budget: DEFAULT_RUN_BUDGET, buildBudget: DEFAULT_BUILD_BUDGET }): VentureArgs | string {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h")) return HELP;
  const budget = get("budget") === undefined ? defaults.budget : Number(get("budget"));
  if (!Number.isFinite(budget) || budget <= 0) return `--budget must be a number of dollars (for example --budget 20).

${HELP}`;
  const buildGiven = get("build-budget") !== undefined;
  // Without --build-budget the saved build allowance is used when this run's cap leaves at least a dollar beyond it; a smaller cap splits by proportion.
  const buildBudget = buildGiven ? Number(get("build-budget")) : budget - defaults.buildBudget >= MIN_OUTSIDE_BUILD ? defaults.buildBudget : undefined;
  if (buildGiven && !(buildBudget! > 0)) return "--build-budget must be a number of dollars above 0.";
  if (buildGiven && budget - buildBudget! < MIN_OUTSIDE_BUILD) return `--budget must be at least ${MIN_OUTSIDE_BUILD} dollar more than --build-budget, so research and judging do not use the build allowance.`;
  const buildSpec = get("build");
  const buildFrom = buildSpec === undefined ? undefined : parseBuildTarget(buildSpec);
  if (buildSpec !== undefined && !buildFrom) return "--build needs <run-id>/<idea-slug>, for example --build 2026-12-02T18-40-10/scrapfiler-daily.";
  if (buildFrom && argv.includes("--ideas-only")) return "--build and --ideas-only cannot be used together: --build skips the search.";
  if (argv.includes("--from")) return "There is no --from flag. To start from a saved topic use --from-topic <id>, for example --from-topic t1 (see yimpim venture topic list).";
  const fromTopicId = get("from-topic");
  if (argv.includes("--from-topic") && (fromTopicId === undefined || fromTopicId.startsWith("--"))) return "--from-topic needs a topic id, for example --from-topic t1 (see yimpim venture topic list).";
  let seed: string | undefined;
  if (fromTopicId !== undefined) {
    if (get("topic") !== undefined) return "--from-topic and --topic both seed the search: use one of them.";
    if (buildFrom) return "--from-topic starts a new search and --build builds a saved candidate: use one of them.";
    let found;
    try {
      found = findTopic(fromTopicId);
    } catch (err) {
      return (err as Error).message;
    }
    if (!found) return `There is no topic "${fromTopicId}" (${topicsPath()}). See them with: yimpim venture topic list`;
    seed = found.text;
  }
  const maxParallel = get("max-parallel") === undefined ? 1 : Math.floor(Number(get("max-parallel")));
  if (!(maxParallel >= 1 && maxParallel <= 4)) return "--max-parallel must be from 1 to 4.";
  const ideas = get("ideas") === undefined ? 6 : Math.floor(Number(get("ideas")));
  const survivors = get("survivors") === undefined ? Math.min(4, ideas) : Math.floor(Number(get("survivors")));
  if (!(ideas >= 2 && ideas <= 20)) return "--ideas must be from 2 to 20.";
  if (!(survivors >= 1 && survivors <= 4 && survivors <= ideas)) return "--survivors must be from 1 to 4, and no more than --ideas.";
  const rounds = get("rounds") === undefined ? undefined : Math.floor(Number(get("rounds")));
  const bar = get("bar") === undefined ? 6 : Number(get("bar"));
  const onFail = get("on-fail") ?? "cancel";
  if (rounds !== undefined && !(rounds >= 1 && rounds <= 8)) return "--rounds must be from 1 to 8.";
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
  return { remote: argv.includes("--remote"), ...(buildFrom ? { buildFrom } : {}), confirmBuild: argv.includes("--confirm-build"), maxParallel, continueWithinBudget: !argv.includes("--split-evenly"), dismissBraveNotice: argv.includes("--dismiss-brave-notice"), screenshot: !argv.includes("--no-screenshot"), ...(buildBudget !== undefined ? { buildBudget } : {}), noBrave: argv.includes("--no-brave"), braveMode: braveMode as BraveMode, bravePool, braveMax, bravePerIdea, braveCost, budget, ideas, survivors, topic: get("topic") ?? seed, ...(fromTopicId !== undefined ? { fromTopic: fromTopicId } : {}), ideasOnly: argv.includes("--ideas-only"), rounds, bar, onFail, webScout: argv.includes("--web-scout") ? true : argv.includes("--no-web-scout") ? false : undefined, evidenceDir: evidence ? path.resolve(evidence) : undefined, scoutTurns, domains, outDir: path.resolve(get("out") ?? ".ventures") };
}

/** The gate before a build, in the terminal: [y/N/pick-other]. Anything but yes, or a pick, is no. */
async function askToBuild(candidate: Candidate, others: Candidate[]): Promise<"yes" | "no" | { pick: string }> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const s = candidate.scores;
    console.log(`\n  ${candidate.name} (${candidate.slug}): feasibility ${s.feasibility.toFixed(1)}, pay ${s.willingnessToPay.toFixed(1)}, different ${s.differentiation.toFixed(1)}; grounding ${candidate.grounding}; price ${candidate.pricing || "not given"}${candidate.clearedBar ? "" : " (did NOT clear the bar)"}`);
    const first = (await rl.question("  Build this one? [y/N/pick-other] ")).trim().toLowerCase();
    if (first === "y" || first === "yes") return "yes";
    if (first !== "p" && first !== "pick" && first !== "pick-other") return "no";
    if (others.length === 0) {
      console.log("  There is no other candidate saved.");
      return "no";
    }
    others.forEach((o, i) => console.log(`   ${i + 1}. ${o.name} (${o.slug}) ${o.scores.feasibility.toFixed(1)}/${o.scores.willingnessToPay.toFixed(1)}/${o.scores.differentiation.toFixed(1)}${o.clearedBar ? "" : " - below the bar"}`));
    const choice = (await rl.question("  Which one (number or slug)? ")).trim();
    const byNumber = /^\d+$/.test(choice) ? others[Number(choice) - 1] : undefined;
    const picked = byNumber ?? others.find((o) => o.slug === choice);
    return picked ? { pick: picked.slug } : "no";
  } finally {
    rl.close();
  }
}

/**
 * What a caller that already has a session (a run started from a paired phone) hands in: where the run's lines go, who answers the
 * questions, how it is told to stop, and that nobody is at the terminal to ask.
 */
export interface MainHooks {
  /** Each line the run writes to its feed, with the run's id. */
  onFeed?: (e: FeedEvent & { at: string }, runId: string) => void;
  invest?: Deps["invest"];
  extend?: Deps["extend"];
  confirm?: Deps["confirm"];
  stopReason?: () => string | undefined;
  /** No questions at the terminal: Venture Studio must already be on, and the Brave key is whatever is saved. */
  unattended?: boolean;
}

export async function main(argv = process.argv.slice(2), hooks: MainHooks = {}): Promise<number> {
  const { config } = resolveConfig({ repoRoot: process.cwd() });
  const args = parseVentureArgs(argv, { budget: config.venture.budget, buildBudget: config.venture.buildBudget });
  if (typeof args === "string") {
    console.log(args);
    return argv.includes("--help") || argv.includes("-h") ? 0 : 1;
  }
  if (!config.venture.enabled) {
    // At a terminal the person is asked; anywhere else this says how to turn it on.
    if (hooks.unattended || !(await enableVenture())) {
      console.error("The Venture Studio skill is off. Turn it on with: /venture in a session, yimpim venture on, or yimpim config set venture.enabled true");
      return 1;
    }
    config.venture.enabled = true;
  }
  if (args.dismissBraveNotice) writePreferences(args.outDir, { hideBraveDisclaimer: true });
  // The Brave key is asked for once, like the OpenRouter key, and kept in the credential store. A run that builds from saved candidates searches nothing.
  if (!args.buildFrom && !args.noBrave && !hooks.unattended) await offerBraveKey(args.outDir);
  const braveKey = loadBraveKey().key;
  if (args.confirmBuild && !process.stdin.isTTY && !hooks.confirm) {
    console.error("--confirm-build asks you a question, so it needs a terminal. Run it yourself, or leave the flag off.");
    return 1;
  }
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
  // The Inventor (finding the ideas) and the Scout have their own optional settings; unset, they use the Planner's models. The build and its reviewers use the harness's own editor, judges and verifier settings.
  const generator = models.inventor?.length ? models.inventor : models.planner?.length ? models.planner : advisor;
  const scoutModels = models.scout?.length ? models.scout : generator;
  // The build Planner: the venture's own setting, else the harness's Planner models, else whoever finds the ideas.
  const specModels = config.venture.specModels.length ? config.venture.specModels : models.planner?.length ? models.planner : [];
  const judges = pickJudges(config.models as never);
  const visionModels = [models.designerVision, models.verifierVision, models.editorVision].find((m) => m && m.length > 0) ?? [];
  if (generator.length === 0 || judges.length === 0) {
    console.error("The Planner and Judges roles have no models. Run `yimpim setup`.");
    return 1;
  }

  const listeners = new Set<(usd: number, who?: { role: string; model: string }) => void>();
  events.onUsage((agent, model, usage) => {
    const cost = costOf({ cost: usage.cost, tokens: usage.total });
    for (const cb of listeners) cb(cost, { role: String(agent), model: String(model) });
  });
  const deps: Deps = {
    ask: (o) => runLabeledCompletion({ client, models: o.models, messages: [{ role: "system", content: o.system }, { role: "user", content: o.user }] as never, agentName: o.role, background: true, jsonMode: o.json !== false, reason: o.reason, ...(o.label ? { label: o.label } : {}), ...(o.reasoning ? { reasoning: o.reasoning } : {}) }),
    research: (queries, startAt) => gatherEvidence(queries, undefined, 40, startAt),
    scout: async (o) => {
      // The price OpenRouter reports for this one turn, kept apart so the runner can add only what the tools would have cost beyond it.
      let reported = 0;
      const off = events.onUsage((agent, _model, usage) => {
        if (agent === "SCOUT") reported += costOf({ cost: usage.cost, tokens: usage.total });
      });
      try {
        const message = await asWorker("SCOUT", o.models, o.reason, () => client.complete(o.models, [{ role: "system", content: o.system }, { role: "user", content: o.user }] as never, { agent: "SCOUT", serverTools: o.tools }), { background: true });
        const text = typeof message === "string" ? message : String(message?.content ?? "");
        return { text, results: extractResults(message), reportedCost: reported };
      } finally {
        (off as unknown as (() => void) | undefined)?.();
      }
    },
    alternatives: (query) => findAlternatives(query),
    domainLookup: gatewayLookup(),
    ...(braveKey ? { brave: ((search) => (o: { query: string; site: string | null }) => search(o.query, o.site))(braveSearcher({ key: braveKey, mode: args.braveMode })) } : {}),
    subscribeCost: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    build: (o) => {
      // A repair pass works in the folder the first pass built: only a new folder is set up.
      if (!fs.existsSync(path.join(o.dir, ".git"))) prepareWorkspace(o.dir, o.brief, o.look);
      return buildPrototype(o);
    },
    sweep: sweepWorkspace,
    judge: (idea, dir) => judgeBuild(idea, dir),
    smoke: (dir) => smokeCheck(dir),
    // The vision pass needs a model that can read pictures: the designer's, else the verifier's, else the editor's (the harness's own vision settings). None: it is off.
    ...(visionModels.length > 0
      ? {
          layout: captureWithPlaywright,
          vision: (o: { system: string; user: string; images: string[]; reason: string }) =>
            runLabeledCompletion({
              client,
              models: visionModels,
              messages: [{ role: "system", content: o.system }, { role: "user", content: [{ type: "text", text: o.user }, ...o.images.map((url) => ({ type: "image_url", image_url: { url } }))] }] as never,
              agentName: "BUILDER",
              background: true,
              jsonMode: true,
              reason: o.reason,
            }),
        }
      : {}),
    tests: (dir) => runUnitTests(dir),
    looks: ventureLooks(),
    log: (line) => console.log(line),
  };
  let link: VentureLink | null = null;
  let runIdOverride: string | undefined;
  let runIdOfRun = "";
  const closeLink = async (): Promise<void> => {
    await link?.close();
  };
  if (args.remote) {
    const id = args.buildFrom?.runId ?? new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    link = await connectVentureLink({
      runId: id,
      outDir: args.outDir,
      log: (l) => console.log(l),
      shareHostname: config.remote.shareHostname,
      waitForPairMs: 90_000,
      showPairing: async (url) => {
        console.log("\n[VENTURE] Scan this with the YIMPIM app to follow the run on your phone (waiting up to 90 seconds):");
        try {
          const qr: any = await import("qrcode-terminal");
          await new Promise<void>((resolve) => (qr.default ?? qr).generate(url, { small: true }, (code: string) => (console.log(code), resolve())));
        } catch {
          console.log("(QR renderer unavailable.)");
        }
        console.log(`If you cannot scan, open:\n  ${url}\n`);
      },
    });
    if (link) {
      deps.onFeed = (e) => link!.onFeed(e);
      runIdOverride = id;
    }
  }
  // When the build allowance runs out with ideas waiting, a person at a terminal is asked whether to put in more. With no one to ask, the run stops and keeps them.
  if (hooks.invest) deps.invest = hooks.invest;
  else if (process.stdin.isTTY && process.stdout.isTTY && !hooks.unattended) deps.invest = askToInvest;
  if (hooks.extend) deps.extend = hooks.extend;
  else if (process.stdin.isTTY && process.stdout.isTTY && !hooks.unattended) deps.extend = askToExtend;
  if (hooks.confirm) deps.confirm = hooks.confirm;
  if (hooks.stopReason) deps.stopReason = hooks.stopReason;
  if (hooks.onFeed) {
    const first = deps.onFeed;
    deps.onFeed = (e) => {
      first?.(e);
      hooks.onFeed!(e, runIdOverride ?? runIdOfRun);
    };
  }
  if (args.confirmBuild && !hooks.confirm) {
    deps.confirm = async ({ candidate, others }) => askToBuild(candidate, others);
  }
  if (args.buildFrom) {
    try {
      const built = await buildFromCandidate({ ...args, buildFrom: args.buildFrom, runId: args.buildFrom.runId, research: { publicSources: false, webScout: false, scoutTurns: 1, domains: [], local: [] }, models: { generator, advisor, judges, scout: scoutModels, ...(specModels.length ? { specPlanner: specModels } : {}) }, specReasoning: config.venture.specReasoning }, deps);
      return built.built.some((b) => b.build?.ok) ? 0 : 2;
    } catch (err) {
      console.error(`[VENTURE] ${(err as Error).message}`);
      return 1;
    } finally {
      await closeLink();
    }
  }
  const prefs = readPreferences(args.outDir);
  if (shouldShowBraveNotice({ hasKey: !!braveKey, noBrave: args.noBrave, prefs })) console.log(BRAVE_NOTICE);
  if (args.dismissBraveNotice) {
    console.log(writePreferences(args.outDir, { hideBraveDisclaimer: true }) ? "[VENTURE] The Brave Search note is hidden from now on." : "[VENTURE] Could not save that preference.");
  }
  const runId = runIdOverride ?? new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  runIdOfRun = runId;
  console.log(`[VENTURE] Run ${runId}. Budget ${args.budget.toFixed(2)} dollars${args.buildBudget ? ` (${args.buildBudget.toFixed(2)} of it for building)` : ""}, up to ${args.ideas} ideas a round, ${args.rounds !== undefined ? `${args.rounds} rounds` : "as many rounds as the discovery budget pays for"}, ${args.survivors} to build. Nothing will be posted or sent.`);
  const plan = researchPlan(args, !!braveKey);
  if (plan.brave) console.log(`[VENTURE] Brave Search is on: up to ${plan.brave.maxSearches} searches, ${plan.brave.perIdea} per idea.`);
  else if (!args.noBrave && !braveKey) console.log("[VENTURE] Brave Search is off: add a key with `yimpim brave-key` (or set BRAVE_API_KEY) to let the Planner send the Scout to check each idea's business case.");
  if (plan.note) console.log(`[VENTURE] ${plan.note}`);
  const local = args.evidenceDir ? loadLocalEvidence(args.evidenceDir) : [];
  if (args.evidenceDir) console.log(`[VENTURE] ${local.length} post(s) read from ${args.evidenceDir}.`);
  if (args.evidenceDir && local.length === 0 && !plan.publicSources) {
    console.error("The evidence folder has no readable .txt, .md, .csv, .json or .log files with enough text.");
    return 1;
  }
  let result;
  try {
    result = await runVenture({ ...args, runId, research: { ...plan, local }, models: { generator, advisor, judges, scout: scoutModels, ...(specModels.length ? { specPlanner: specModels } : {}) }, specReasoning: config.venture.specReasoning }, deps);
  } finally {
    await closeLink();
  }
  if (args.fromTopic) {
    const built = result.built.find((b) => b.build?.ok);
    const found = result.ranked.some((r) => r.survived);
    try {
      recordTopicRun(args.fromTopic, { runId, outcome: built ? "built" : found ? "found" : "nothing", ...(built ? { slug: built.idea.id } : {}) });
      console.log(`[VENTURE] Topic ${args.fromTopic} marked explored: ${built ? `built ${runId}/${built.idea.id}` : found ? "ideas that cleared the bar are saved with the run" : "nothing cleared the bar"}.`);
    } catch (err) {
      console.log(`[VENTURE] Could not update the backlog: ${(err as Error).message}`);
    }
  }
  return args.ideasOnly || result.built.some((b) => b.build?.ok) ? 0 : 2;
}

if (process.argv[1] && /venture[\\/]cli\.(ts|js)$/.test(process.argv[1])) {
  main().then((code) => process.exit(code), (err) => {
    console.error(`[VENTURE] ${(err as Error).message}`);
    process.exit(1);
  });
}
