/**
 * The questions the venture runner asks on a terminal, in the same style as the OpenRouter key's: switching Venture Studio on, and adding,
 * rotating or removing a Brave Search key. The key is typed masked, checked live, saved to the credential store (never a config file) and
 * only ever shown masked. Nothing here runs without a person at a terminal: a piped or phone-driven run never reaches a prompt.
 */
import { globalConfigPath } from "../globalConfig.js";
import { clearBraveKey, describeBackend, loadBraveKey, loadStoredBraveKey, storeBraveKey } from "../secrets.js";
import { locateConfigFile, writeSetting } from "../settings.js";
import { answered, canRunWizard, ESC_HINT, p, WizardCancelled, withExclusiveStdin } from "../wizard/prompts.js";
import { checkBraveKey, looksLikeBraveKey, maskBraveKey } from "./braveKey.js";
import { readPreferences, writePreferences } from "./preferences.js";

/** Why Brave is worth a key, said where the key is asked for. The money figures are as of when this was written: Brave's page has the current ones. */
export const BRAVE_PITCH = [
  "Brave Search finds the real posts a venture run needs. It has offered about $5 a month in free credits",
  "(roughly 1,000 searches; a card is required at sign-up). In our test runs discovery with Brave cost about $0.19-$0.40;",
  "the language-model web scout it falls back on cost about $1.00 or more. Current terms: https://brave.com/search/api/",
].join("\n");

/** Where `yimpim config set` would write a setting from here: the project's own config if it keeps one, else the person's. */
function configTarget(): string {
  return locateConfigFile(process.cwd()) ?? globalConfigPath();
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
