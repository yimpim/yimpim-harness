/**
 * The questions the venture runner asks on a terminal, in the same style as the OpenRouter key's: switching Venture Studio on, and adding,
 * rotating or removing a Brave Search key. The key is typed masked, checked live, saved to the credential store (never a config file) and
 * only ever shown masked. Nothing here runs without a person at a terminal: a piped or phone-driven run never reaches a prompt.
 */
import fs from "node:fs";
import path from "node:path";
import { readCandidates } from "./candidates.js";
import { renameIdea } from "./identity.js";
import { globalConfigPath } from "../globalConfig.js";
import { clearBraveKey, describeBackend, loadBraveKey, loadStoredBraveKey, storeBraveKey } from "../secrets.js";
import { locateConfigFile, resolveConfig, writeSetting } from "../settings.js";
import { answered, canRunWizard, ESC_HINT, p, WizardCancelled, withExclusiveStdin } from "../wizard/prompts.js";
import { checkBraveKey, looksLikeBraveKey, maskBraveKey } from "./braveKey.js";
import { readPreferences, writePreferences } from "./preferences.js";
import { DEFAULT_BUILD_BUDGET, DEFAULT_RUN_BUDGET, MIN_OUTSIDE_BUILD, stageLimits } from "./funnel.js";

/** Why Brave is worth a key, said where the key is asked for. The money figures are as of when this was written: Brave's page has the current ones. */
export const BRAVE_PITCH = [
  "Brave Search finds the real posts a venture run needs. It has offered about $5 a month in free credits",
  "(roughly 1,000 searches; a card is required at sign-up). In our test runs discovery with Brave cost about $0.19-$0.40;",
  "the language-model web scout it falls back on cost about $1.00 or more. Current terms: https://brave.com/search/api/",
].join("\n");

/** What our own test runs cost, so a cap can be chosen knowing roughly what it buys. Real figures from live runs; they vary with the idea and the models. */
export const COST_EXAMPLES = {
  /** Finding and judging ideas: one round of four ideas, and two rounds. */
  discovery: [0.19, 0.4] as const,
  /** One build: a one-page scale-ticket checker, and a larger septic-manifest tool. */
  build: [0.76, 2.03] as const,
  /** Writing the launch kit for one build. */
  launchKit: 0.05,
};

const dollars = (n: number): string => `$${n.toFixed(2)}`;
const percent = (part: number, whole: number): string => `${Math.round((part / whole) * 100)}%`;

/**
 * Says how a cap is divided and what that buys, in percentages and dollars. A cap of $6 or more with a build allowance keeps that
 * allowance for building and gives the rest to finding ideas and launch kits; a smaller cap is split 40/40/20.
 */
export function describeBudget(total: number, build?: number): string {
  const l = stageLimits(total, build);
  const rows: [string, number, string][] = [
    ["Building", l.build, "spent only on ideas that clear the bar; shared if you build more than one"],
    ["Finding ideas", l.diverge, "searching, writing and judging, over up to 3 rounds"],
    ["Launch kits", l.launch, "posts and emails for you to read; nothing is sent"],
  ];
  const lines = [`Each run is capped at ${dollars(total)}, divided like this:`];
  for (const [label, amount, note] of rows) lines.push(`  ${label.padEnd(14)} ${dollars(amount).padStart(7)}  (${percent(amount, total).padStart(3)})  ${note}`);
  lines.push(
    `In our test runs, finding and judging cost ${dollars(COST_EXAMPLES.discovery[0])}-${dollars(COST_EXAMPLES.discovery[1])}, one build cost ${dollars(COST_EXAMPLES.build[0])} (a one-page checker) to ${dollars(COST_EXAMPLES.build[1])} (a larger tool), and a launch kit under ${dollars(COST_EXAMPLES.launchKit)}.`
  );
  if (build === undefined) lines.push("A cap under $6 is split in proportion, and may be too small for a build. $6 with $5 for building is the usual choice.");
  else if (l.build >= COST_EXAMPLES.build[1] * 2) lines.push(`That leaves room for about two builds of the larger kind.`);
  else if (l.build >= COST_EXAMPLES.build[1]) lines.push("That covers one build of either kind with room to spare; a second needs about $2 more.");
  else lines.push("That may be too small for a larger build; it stops a build that reaches its share.");
  lines.push("The run never goes over: a model call that could pass the cap is not made. You can change it for one run with --budget and --build-budget.");
  return lines.join("\n");
}

export type BudgetAnswer = { ok: true; total: number; build?: number } | { ok: false; reason: string };

/** Reads a typed cap and build allowance (blank build: none, so the cap is split in proportion). */
export function parseBudgetInput(totalText: string, buildText = ""): BudgetAnswer {
  const total = Number(totalText.trim().replace(/^\$/, ""));
  if (!Number.isFinite(total) || total < 2 || total > 500) return { ok: false, reason: "Enter a cap from $2 to $500, for example 6." };
  if (buildText.trim() === "") return { ok: true, total };
  const build = Number(buildText.trim().replace(/^\$/, ""));
  if (!Number.isFinite(build) || build <= 0) return { ok: false, reason: "Enter the build allowance in dollars, for example 5, or leave it blank." };
  if (total - build < MIN_OUTSIDE_BUILD) return { ok: false, reason: `Leave at least ${dollars(MIN_OUTSIDE_BUILD)} outside the build allowance for finding ideas and launch kits (so ${dollars(total - MIN_OUTSIDE_BUILD)} at most here).` };
  return { ok: true, total, build };
}

/** What a person may put in at once: from $1 to $200. */
export function parseInvestAmount(text: string): { ok: true; amount: number } | { ok: false; reason: string } {
  const n = Number(text.trim().replace(/^\$/, ""));
  if (!Number.isFinite(n) || n < 1 || n > 200) return { ok: false, reason: "Enter an amount from $1 to $200, for example 5." };
  return { ok: true, amount: Math.round(n * 100) / 100 };
}

/** The amounts offered: what one more build needs first, then round figures above it. */
export function investOptions(suggested: number): number[] {
  return [...new Set([suggested, ...[5, 10, 20].filter((n) => n > suggested)])].slice(0, 3);
}

/**
 * The build allowance is spent and ideas that cleared the bar are still waiting. Asks whether to put in more, with the amount one more build
 * needs already chosen, a few round figures, or any amount. It waits for as long as it takes and is never answered on anyone's behalf:
 * Esc, "no thanks" and anything unclear all mean no money. Returns the dollars to add, or null.
 */
export async function askToInvest(o: { next: { name: string }; waiting: { name: string }[]; remaining: number; suggested: number }): Promise<number | null> {
  if (!canRunWizard()) return null;
  return withExclusiveStdin(async () => {
    try {
      const names = o.waiting.map((w) => w.name).join(", ");
      p.log.message(
        [
          "Pitch time!",
          `${o.next.name} also cleared the bar, but the build allowance is spent (${dollars(o.remaining)} left).`,
          o.waiting.length > 1 ? `Still waiting to be built: ${names}.` : "",
          `One more build usually needs ${dollars(COST_EXAMPLES.build[0])}-${dollars(COST_EXAMPLES.build[1])}. Nothing is spent unless you say so.`,
        ].filter(Boolean).join("\n")
      );
      const options = investOptions(o.suggested);
      const choice = answered(
        await p.select({
          message: "Invest more to build it?",
          initialValue: String(options[0]),
          options: [
            ...options.map((n, i) => ({ value: String(n), label: `Invest ${dollars(n)}`, hint: i === 0 ? "enough to start the next build" : undefined })),
            { value: "custom", label: "A different amount…" },
            { value: "no", label: "No thanks", hint: "the rest stay saved to build later" },
          ],
        })
      );
      if (choice === "no") return null;
      if (choice !== "custom") return Number(choice);
      const typed = answered(await p.text({ message: `How much to put in, in dollars  ${ESC_HINT}`, validate: (v) => (parseInvestAmount(v ?? "").ok ? undefined : "Enter an amount from $1 to $200, for example 5.") }));
      const parsed = parseInvestAmount(typed);
      return parsed.ok ? parsed.amount : null;
    } catch (err) {
      if (err instanceof WizardCancelled) return null;
      throw err;
    }
  });
}

/** A build that is running has used three quarters of its share: ask a person at the terminal whether to put more in. The build keeps going meanwhile. */
export async function askToExtend(o: { idea: { name: string }; spent: number; limit: number; phase: { done: number; total: number } | null }): Promise<number | null> {
  if (!canRunWizard()) return null;
  return withExclusiveStdin(async () => {
    try {
      p.log.message(
        [
          `${o.idea.name} is still building and may run out of money.`,
          `It has used ${dollars(o.spent)} of its ${dollars(o.limit)}${o.phase ? `, with ${o.phase.done} of ${o.phase.total} parts finished` : ""}. Without more it stops at about ${dollars(o.limit * 0.9)}, unfinished (it can be resumed later).`,
          "The build keeps working while you decide. Nothing is spent unless you say so.",
        ].join("\n")
      );
      const choice = answered(
        await p.select({
          message: "Put more in so it can finish?",
          initialValue: "1",
          options: [
            { value: "1", label: "Put in $1.00" },
            { value: "2", label: "Put in $2.00" },
            { value: "custom", label: "A different amount…" },
            { value: "no", label: "Let it stop", hint: "the folder is kept; resume it later with --build" },
          ],
        })
      );
      if (choice === "no") return null;
      if (choice !== "custom") return Number(choice);
      const typed = answered(await p.text({ message: `How much to put in, in dollars  ${ESC_HINT}`, validate: (v) => (parseInvestAmount(v ?? "").ok ? undefined : "Enter an amount in dollars.") }));
      const parsed = parseInvestAmount(typed);
      return parsed.ok ? parsed.amount : null;
    } catch (err) {
      if (err instanceof WizardCancelled) return null;
      throw err;
    }
  });
}

/** The saved caps, from the settings in force here. */
export function savedBudget(): { total: number; build: number | undefined } {
  const v = resolveConfig({ repoRoot: process.cwd() }).config.venture;
  return { total: v.budget, build: v.budget - v.buildBudget >= MIN_OUTSIDE_BUILD ? v.buildBudget : undefined };
}

/**
 * Explains the split and asks whether to keep the saved cap, or change it. The answer is saved as the default for every run; a run's own
 * --budget and --build-budget still win. The caller holds nothing: this takes the terminal itself.
 */
export async function askForBudget(): Promise<void> {
  if (!canRunWizard()) return;
  await withExclusiveStdin(async () => {
    try {
      const now = savedBudget();
      p.log.message(describeBudget(now.total, now.build));
      const keep = answered(await p.confirm({ message: `Keep ${dollars(now.total)} a run${now.build ? ` (${dollars(now.build)} for building)` : ""}?`, initialValue: true }));
      if (keep) return;
      for (;;) {
        const total = answered(await p.text({ message: `Most one run may spend, in dollars  ${ESC_HINT}`, initialValue: String(now.total), validate: (v) => (parseBudgetInput(v ?? "").ok ? undefined : "Enter a cap from $2 to $500, for example 6.") })).trim();
        const wantsBuild = Number(total.replace(/^\$/, "")) >= DEFAULT_RUN_BUDGET;
        const build = wantsBuild
          ? answered(
              await p.text({
                message: "How much of it is kept for building? (blank splits the cap in proportion)",
                initialValue: String(Math.min(DEFAULT_BUILD_BUDGET, Number(total.replace(/^\$/, "")) - MIN_OUTSIDE_BUILD)),
                validate: (v) => {
                  const r = parseBudgetInput(total, v ?? "");
                  return r.ok ? undefined : r.reason;
                },
              })
            ).trim()
          : "";
        const result = parseBudgetInput(total, build);
        if (!result.ok) {
          p.log.warn(result.reason);
          continue;
        }
        p.log.message(describeBudget(result.total, result.build));
        if (!answered(await p.confirm({ message: "Save this?", initialValue: true }))) continue;
        const target = configTarget();
        writeSetting(target, "venture.budget", result.total);
        if (result.build !== undefined) writeSetting(target, "venture.buildBudget", result.build);
        p.log.success(`Saved: ${dollars(result.total)} a run${result.build ? `, ${dollars(result.build)} for building` : " split in proportion"}. (written to ${target})`);
        return;
      }
    } catch (err) {
      if (!(err instanceof WizardCancelled)) throw err;
    }
  });
}

/** Where `yimpim config set` would write a setting from here: the project's own config if it keeps one, else the person's. */
function configTarget(): string {
  return locateConfigFile(process.cwd()) ?? globalConfigPath();
}

/** Whether Venture Studio is switched on, from the settings in force here. */
export function ventureEnabled(): boolean {
  return resolveConfig({ repoRoot: process.cwd() }).config.venture.enabled === true;
}

/** Switches Venture Studio on or off without asking (the person already said which). Returns where the setting was written. */
export function setVentureEnabled(on: boolean): string {
  const target = configTarget();
  writeSetting(target, "venture.enabled", on);
  return target;
}

/** The typed /venture words that are safe to take from a phone: they ask nothing at the terminal and start nothing long. (A run is started from the phone's own start screen, not by typing /venture run.) */
export function phoneMayRun(words: string[]): boolean {
  const first = (words[0] ?? "").toLowerCase();
  // the backlog is plain reads and appends: nothing is asked and nothing long starts
  if (first === "shelf") return true;
  if (first === "topic") return ["add", "list"].includes((words[1] ?? "").toLowerCase());
  return ["status", "on", "off", "help"].includes(first);
}

const VENTURE_USAGE = [
  "Venture Studio finds, judges and builds small software ideas within a dollar cap.",
  "",
  "  /venture              Turn it on, set up its Brave key and its spending cap (asks what it needs)",
  "  /venture status       Is it on, and is a Brave key saved",
  "  /venture on | off     Switch it on or off",
  "  /venture run [flags]  Start a run, for example: /venture run --budget 6 --remote",
  "  /venture topic add \"<text>\" [--tag t] | topic list   Keep niches to explore; start a run from one with --from-topic <id> (--json for a phone)",
  "  /venture shelf [--all] [--json]   Ideas that cleared the judges, from every run: build one later with run --build <run-id>/<slug>",
  "  /venture board <run-id>/<slug>   Write a built idea's hand-off board again (whole-page pictures, the Inventor's report), for a build made before they were part of it",
  "  /venture rename <idea> <new name>   Change an idea's name (its folder and ledger stay as they are)",
  "  /venture help         This list (flags: /venture run --help)",
  "",
  "The same words work in a shell: yimpim venture ...",
].join("\n");

/**
 * `/venture` in a session and `yimpim venture` in a shell: switch Venture Studio on, set up its Brave key, see where it stands, or start
 * a run. With nothing after it, it asks for whatever is missing. Returns an exit code.
 */
export async function ventureCommand(args: string[]): Promise<number> {
  const [word = "", ...rest] = args;
  const sub = word.toLowerCase();
  if (sub === "help" || sub === "--help" || sub === "-h") {
    console.log(VENTURE_USAGE);
    return 0;
  }
  if (sub === "polish") {
    const { polishCommand } = await import("./polishCommand.js");
    return polishCommand(rest);
  }
  if (sub === "status") {
    const key = loadBraveKey();
    console.log(`Venture Studio is ${ventureEnabled() ? "on" : "off"}.`);
    const budget = savedBudget();
    console.log(`Spending cap: ${dollars(budget.total)} a run${budget.build ? ` (${dollars(budget.build)} for building)` : " (split in proportion)"}. Change it with /venture.`);
    console.log(key.key ? `Brave Search key: ${maskBraveKey(key.key)} (${key.backend === "env" ? "BRAVE_API_KEY environment variable" : describeBackend(key.backend)}).` : "Brave Search key: none saved (runs use the pricier web scout). Add one with /brave-key.");
    return 0;
  }
  if (sub === "on" || sub === "off") {
    try {
      const target = setVentureEnabled(sub === "on");
      console.log(`Venture Studio is ${sub}. (written to ${target})`);
      if (sub === "on") console.log("Add a Brave Search key with /brave-key, or start a run with /venture run.");
      return 0;
    } catch (err) {
      console.error(`Could not change it: ${(err as Error).message}`);
      return 1;
    }
  }
  if (sub === "board") {
    const { boardCommand } = await import("./boardCommand.js");
    return boardCommand(rest, readOutDir());
  }
  if (sub === "shelf") {
    const { shelfCommand } = await import("./shelf.js");
    return shelfCommand(rest, readOutDir());
  }
  if (sub === "topic") {
    const { topicCommand } = await import("./topics.js");
    return topicCommand(rest);
  }
  if (sub === "rename") {
    const out = renameFromWords(rest, readOutDir());
    console.log(out.message);
    return out.ok ? 0 : 1;
  }
  if (sub === "run" || sub.startsWith("--")) {
    const { main } = await import("./cli.js");
    return main(sub === "run" ? rest : args);
  }
  if (sub !== "" && sub !== "setup") {
    console.error(`Unknown option "${word}".\n\n${VENTURE_USAGE}`);
    return 1;
  }
  // Bare /venture: ask for whatever is missing, then say what to do next.
  if (!canRunWizard()) {
    console.log(VENTURE_USAGE);
    return 0;
  }
  if (!ventureEnabled() && !(await enableVenture())) return 0;
  await offerBraveKey(readOutDir());
  await askForBudget();
  console.log("Venture Studio is ready. Start a run with: /venture run   (add --budget 6, --remote, --ideas-only ...)");
  return 0;
}

/** The newest run in the folder that has saved ideas. */
export function latestRun(outDir: string): string | null {
  let best: { id: string; at: number } | null = null;
  try {
    for (const e of fs.readdirSync(outDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const file = path.join(outDir, e.name, "candidates.json");
      if (!fs.existsSync(file)) continue;
      const at = fs.statSync(file).mtimeMs;
      if (!best || at > best.at) best = { id: e.name, at };
    }
  } catch {
    return null;
  }
  return best?.id ?? null;
}

/**
 * `/venture rename ScrapFly ScrapMasterT`: the first words that name an idea (by name or folder, the longest match) are the old name, the rest
 * is the new one. It changes the label only; what the product itself says is updated by a separate task the person reviews.
 */
export function renameFromWords(words: string[], outDir: string): { ok: boolean; message: string } {
  const runId = latestRun(outDir);
  if (!runId) return { ok: false, message: "There is no venture with saved ideas in this folder yet." };
  const runDir = path.join(outDir, runId);
  const saved = readCandidates(runDir);
  if (!saved || saved.candidates.length === 0) return { ok: false, message: "That venture has no saved ideas." };
  const text = words.join(" ").trim();
  const options = saved.candidates.flatMap((c) => [c.name, c.slug].map((label) => ({ label, slug: c.slug }))).sort((a, b) => b.label.length - a.label.length);
  const hit = options.find((o) => text.toLowerCase().startsWith(o.label.toLowerCase()) && /^\s/.test(text.slice(o.label.length) || " "));
  const rest = hit ? text.slice(hit.label.length).trim() : "";
  if (!hit || !rest) return { ok: false, message: `Usage: /venture rename <idea> <new name>. Ideas here: ${saved.candidates.map((c) => c.name).join(", ")}.` };
  const r = renameIdea(runDir, hit.slug, rest);
  if (!r.ok) return { ok: false, message: r.reason };
  const more = r.mentions > 0 ? ` "${r.previous}" still appears ${r.mentions} time${r.mentions === 1 ? "" : "s"} in ${r.files} file${r.files === 1 ? "" : "s"} of the product; ask for a task to update the copy.` : "";
  return { ok: true, message: `Renamed "${r.previous}" to "${r.name}" (run ${runId}). Its folder and ledger are unchanged.${more}` };
}

/** Where runs and the venture preferences are kept: .ventures in the folder the person is in. */
function readOutDir(): string {
  return path.resolve(".ventures");
}

/** Switches Venture Studio on, after asking. Returns whether it is on now. */
export async function enableVenture(): Promise<boolean> {
  if (!canRunWizard()) return false;
  return withExclusiveStdin(async () => {
    try {
      const yes = answered(await p.confirm({ message: "Venture Studio is off. Turn it on? It finds, judges and builds small software ideas within a dollar cap you set.", initialValue: false }));
      if (!yes) return false;
      const target = configTarget();
      writeSetting(target, "venture.enabled", true);
      p.log.success(`Venture Studio is on (written to ${target}).`);
      return true;
    } catch (err) {
      if (err instanceof WizardCancelled) return false;
      throw err;
    }
  });
}

/**
 * Asks for a Brave key (adding one, or replacing the saved one) and saves it only when Brave accepts it. Returns whether a key was saved.
 * The caller holds the terminal (withExclusiveStdin) and handles WizardCancelled.
 */
export async function askForBraveKey(): Promise<boolean> {
  const entered = answered(
    await p.password({
      message: `Brave Search API key  ${ESC_HINT}`,
      mask: "•",
      validate: (v) => (v && v.trim() ? undefined : "Paste your key, or press Esc to cancel."),
    })
  ).trim();
  if (!looksLikeBraveKey(entered)) {
    const useIt = answered(await p.confirm({ message: "That doesn't look like a Brave key (they start with BS). Use it anyway?", initialValue: false }));
    if (!useIt) {
      p.log.info("Nothing changed.");
      return false;
    }
  }
  const s = p.spinner();
  s.start("Checking the key with Brave (this counts as one search)");
  const check = await checkBraveKey(entered);
  if (check.status === "rejected") {
    s.error(check.reason);
    p.log.info("Nothing was saved.");
    return false;
  }
  if (check.status === "unreachable") {
    s.error(check.reason);
    const keep = answered(await p.confirm({ message: "The key could not be checked. Save it anyway?", initialValue: false }));
    if (!keep) {
      p.log.info("Nothing was saved.");
      return false;
    }
  } else {
    s.stop(check.status === "quota" ? check.reason : "Key works.");
  }
  const backend = storeBraveKey(entered);
  p.log.success(`Key ${maskBraveKey(entered)} saved to ${describeBackend(backend)}${backend === "file" ? " (no OS credential store was found)" : ""}.`);
  if (process.env.BRAVE_API_KEY?.trim() && process.env.BRAVE_API_KEY.trim() !== entered) {
    p.log.warn("BRAVE_API_KEY is also set in this shell and takes priority over the key just saved. Clear it to use the saved one.");
  }
  return true;
}

/**
 * The first-time question before a run that has no Brave key: add one, skip it this time (the run uses the web scout), or never ask again.
 * Does nothing when a key is already there, when it was asked not to, or when nobody is at the terminal.
 */
export async function offerBraveKey(outDir: string): Promise<void> {
  if (!canRunWizard() || loadBraveKey().key || readPreferences(outDir).hideBraveDisclaimer) return;
  await withExclusiveStdin(async () => {
    try {
      p.log.message(BRAVE_PITCH);
      const choice = answered(
        await p.select({
          message: "No Brave Search key is saved. Add one now?",
          options: [
            { value: "add", label: "Add a Brave key", hint: "saved like your OpenRouter key" },
            { value: "skip", label: "Not now", hint: "this run uses the language-model web scout" },
            { value: "never", label: "Don't ask again", hint: "add one later with /brave-key" },
          ],
        })
      );
      if (choice === "add") await askForBraveKey();
      else if (choice === "never") writePreferences(outDir, { hideBraveDisclaimer: true });
    } catch (err) {
      if (!(err instanceof WizardCancelled)) throw err;
    }
  });
}

/** `yimpim brave-key [status|set|clear]` and `/brave-key`: see, add or replace, or remove the saved key. Returns an exit code. */
export async function braveKeyCommand(sub?: string): Promise<number> {
  const action = (sub ?? "").trim().toLowerCase();
  if (action === "status" || (action === "" && !canRunWizard())) {
    const { key, backend } = loadBraveKey();
    console.log(key ? `Brave Search key ${maskBraveKey(key)} (${backend === "env" ? "BRAVE_API_KEY environment variable" : describeBackend(backend)}).` : "No Brave Search key saved. Add one with `yimpim brave-key set`.");
    return 0;
  }
  if (action === "clear" || action === "remove") {
    clearBraveKey();
    const left = loadBraveKey();
    console.log(left.key ? `The saved key is removed. ${left.backend === "env" ? "BRAVE_API_KEY is still set in this shell." : ""}`.trim() : "The saved Brave Search key is removed.");
    return 0;
  }
  if (action !== "" && action !== "set" && action !== "add" && action !== "rotate") {
    console.error("Usage: yimpim brave-key [status | set | clear]");
    return 1;
  }
  if (!canRunWizard()) {
    console.error("Adding a key needs an interactive terminal. Set BRAVE_API_KEY instead.");
    return 1;
  }
  try {
    await withExclusiveStdin(async () => {
      const saved = loadStoredBraveKey();
      if (saved.key) p.log.info(`A key is saved (${maskBraveKey(saved.key)}). A new one replaces it.`);
      else p.log.message(BRAVE_PITCH);
      await askForBraveKey();
    });
    return 0;
  } catch (err) {
    if (err instanceof WizardCancelled) {
      console.log("Cancelled. Nothing changed.");
      return 0;
    }
    throw err;
  }
}
