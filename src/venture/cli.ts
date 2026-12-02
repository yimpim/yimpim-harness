/**
 * `npm run venture -- --budget 20 --ideas 6 --survivors 2 --topic "optional seed"`
 * An experiment beside the harness: it uses the harness's roles, client and cost reports, and nothing of its task state.
 */
import path from "node:path";
import { resolveConfig } from "../settings.js";
import { OpenRouterClient } from "../openrouter.js";
import { loadApiKey } from "../secrets.js";
import { events } from "../events.js";
import { runLabeledCompletion } from "../agentLoop.js";
import { pickJudges } from "../commandPanel.js";
import { allowEnvNames } from "../outputRedaction.js";
import { costOf } from "./budget.js";
import { buildPrototype, prepareWorkspace, sweepWorkspace } from "./sandbox.js";
import { findAlternatives, gatherEvidence } from "./evidence.js";
import { runVenture, type Deps } from "./runner.js";

export interface VentureArgs {
  budget: number;
  ideas: number;
  survivors: number;
  topic?: string;
  ideasOnly: boolean;
  rounds: number;
  bar: number;
  onFail: "cancel" | "dossier";
  outDir: string;
}

const HELP = `Usage: npm run venture -- --budget <dollars> [--ideas 6] [--survivors 2] [--topic "seed"] [--rounds 3] [--bar 6] [--on-fail cancel|dossier] [--out .ventures]
  --budget     Hard dollar cap for the whole run (required). No model call is made that could pass it.
  --ideas      Most ideas to look for in a round (default 6, at most 20).
  --survivors  How many get built (default 2, at most 4).
  --topic      An optional seed to follow loosely.
  --rounds     How many times the search starts over when the judges reject everything (default 3).
  --bar        The average score out of 10 an idea needs to be built (default 6).
  --on-fail    When every round is rejected: cancel (default), or dossier = write a research note on the best ones.
  --ideas-only Stop after ideas are found and judged (a few cents). Nothing is built.
  --out        Where runs are written (default .ventures, which git ignores).`;

export function parseVentureArgs(argv: string[]): VentureArgs | string {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h")) return HELP;
  const budget = Number(get("budget"));
  if (!Number.isFinite(budget) || budget <= 0) return `A budget is required, in dollars (for example --budget 20).\n\n${HELP}`;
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
  return { budget, ideas, survivors, topic: get("topic"), ideasOnly: argv.includes("--ideas-only"), rounds, bar, onFail, outDir: path.resolve(get("out") ?? ".ventures") };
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
    alternatives: (query) => findAlternatives(query),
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
  console.log(`[VENTURE] Run ${runId}. Budget ${args.budget.toFixed(2)} dollars, up to ${args.ideas} ideas a round, ${args.rounds} rounds, ${args.survivors} to build. Nothing will be posted or sent.`);
  const result = await runVenture({ ...args, runId, models: { generator, advisor, judges } }, deps);
  return args.ideasOnly || result.built.some((b) => b.build?.ok) ? 0 : 2;
}

if (process.argv[1] && /venture[\\/]cli\.(ts|js)$/.test(process.argv[1])) {
  main().then((code) => process.exit(code), (err) => {
    console.error(`[VENTURE] ${(err as Error).message}`);
    process.exit(1);
  });
}
