/**
 * What the person has chosen to stop being told, kept in `<out>/preferences.json` (by default `.ventures/preferences.json`).
 */
import fs from "node:fs";
import path from "node:path";

export interface VenturePreferences {
  /** The notice about Brave Search is not shown again. */
  hideBraveDisclaimer?: boolean;
}

export const PREFERENCES_FILE = "preferences.json";

export function readPreferences(outDir: string): VenturePreferences {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(outDir, PREFERENCES_FILE), "utf8"));
    return raw && typeof raw === "object" ? { hideBraveDisclaimer: raw.hideBraveDisclaimer === true } : {};
  } catch {
    return {};
  }
}

/** Merges one change into the file and keeps the rest. Returns whether it was written. */
export function writePreferences(outDir: string, change: VenturePreferences): boolean {
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, PREFERENCES_FILE), JSON.stringify({ ...readPreferences(outDir), ...change }, null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * The notice shown before a discovery run that has no Brave key. The money figures are what Brave said when this was written and what the
 * runs showed; they change, so the notice points at Brave's own page for the current terms.
 */
export const BRAVE_NOTICE = [
  "[VENTURE] Heads up: no BRAVE_API_KEY is set, so the run falls back to the language-model web scout.",
  "          Brave Search has offered about $5 a month in free credits (roughly 1,000 searches; a card is required at sign-up).",
  "          In our test runs, discovery with Brave cost about $0.19-$0.40; the web-scout fallback cost about $1.00 or more.",
  "          Current terms: https://brave.com/search/api/  |  Set BRAVE_API_KEY to use it. Hide this note with --dismiss-brave-notice.",
].join("\n");

/** Whether the notice should be shown now: no Brave key in use, not switched off with --no-brave, and not dismissed before. */
export function shouldShowBraveNotice(o: { hasKey: boolean; noBrave: boolean; prefs: VenturePreferences }): boolean {
  return !o.hasKey && !o.noBrave && o.prefs.hideBraveDisclaimer !== true;
}
