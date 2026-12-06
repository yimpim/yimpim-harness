/**
 * `yimpim venture polish <folder> [--budget <usd>]`: the vision pass on a build that already exists. The page is opened at a desktop and a phone size, measured, looked at by a vision
 * model against the design the folder carries (design-system/ and BRIEF.md), and given at most one targeted fix pass by the builder. The same pass runs automatically at the end of every
 * venture build; this runs it by hand on a folder, for a build made before it existed. The report is written to VISION_CHECK.md, the pictures to .agent/vision/.
 */
import fs from "node:fs";
import path from "node:path";
import { runLabeledCompletion } from "../agentLoop.js";
import { events } from "../events.js";
import { OpenRouterClient } from "../openrouter.js";
import { allowEnvNames } from "../outputRedaction.js";
import { loadApiKey } from "../secrets.js";
import { resolveConfig } from "../settings.js";
import { costOf } from "./budget.js";
import { buildPrototype } from "./sandbox.js";
import { captureWithPlaywright, visionPolish, visionReport, type Issue } from "./vision.js";

export async function polishCommand(argv: string[]): Promise<number> {
  const dir = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--also" && argv[i - 1] !== "--budget");
  const bi = argv.indexOf("--budget");
  const budget = bi >= 0 ? Number(argv[bi + 1]) : 1.5;
  if (!dir || !fs.existsSync(path.join(dir, "index.html")) || !Number.isFinite(budget) || budget <= 0) {
    console.error("Usage: yimpim venture polish <folder with an index.html> [--budget <dollars, default 1.50>]");
    return 2;
  }
  // --also "<problem>" (repeatable): something the person already sees, added to what the check finds, for the same one fix pass
  const also: Issue[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--also" && argv[i + 1]) also.push({ area: "layout", viewport: "both", finding: argv[++i]!.trim().slice(0, 400), fix: "Fix it with the smallest CSS or HTML change that does what is asked." });
  const abs = path.resolve(dir);
  const { config } = resolveConfig({ repoRoot: abs });
  allowEnvNames(config.safety?.passEnv ?? []);
  const key = loadApiKey().key;
  if (!key) {
    console.error("No OpenRouter key is set up. Run `yimpim setup` first.");
    return 1;
  }
  const models = config.models as unknown as Record<string, string[] | undefined>;
  const visionModels = [models.designerVision, models.verifierVision, models.editorVision].find((m) => m && m.length > 0) ?? [];
  if (visionModels.length === 0) {
    console.error("No vision model is set (models.designerVision, verifierVision or editorVision). Run `yimpim setup`.");
    return 1;
  }
  const client = new OpenRouterClient(key, config);
  let spent = 0;
  events.onUsage((_a, _m, usage) => {
    spent += costOf({ cost: usage.cost, tokens: usage.total });
  });
  const name = path.basename(abs);
  const result = await visionPolish(abs, name, {
    capture: captureWithPlaywright,
    vision: (o) =>
      runLabeledCompletion({
        client,
        models: visionModels,
        messages: [{ role: "system", content: o.system }, { role: "user", content: [{ type: "text", text: o.user }, ...o.images.map((url) => ({ type: "image_url", image_url: { url } }))] }] as never,
        agentName: "BUILDER",
        background: true,
        jsonMode: true,
        reason: o.reason,
      }),
    extra: also,
    canAfford: () => budget - spent >= 0.25,
    fix: async ({ task }) => {
      console.log("[POLISH] running the one targeted fix pass...");
      const tail: string[] = [];
      const fixed = await buildPrototype({ dir: abs, task, limitUsd: Math.max(0.25, budget - spent), shouldStop: () => undefined, onLine: (l) => void (tail.push(l), tail.length > 14 && tail.shift()) });
      if (!fixed.ok) {
        console.log(`[POLISH] the fix pass did not finish (exit ${fixed.exitCode ?? "?"}${fixed.stopped ? ", " + fixed.stopped : ""}). Last lines:`);
        for (const l of tail) console.log("   " + l.slice(0, 200));
      }
      return { ok: fixed.ok, spent: fixed.spent };
    },
    log: (l) => console.log(l),
  });
  fs.writeFileSync(path.join(abs, "VISION_CHECK.md"), visionReport(name, result));
  console.log("");
  console.log(visionReport(name, result));
  console.log(`Spent about $${(spent + result.spent).toFixed(2)} (vision calls plus the fix pass).`);
  return result.skipped ? 1 : 0;
}
