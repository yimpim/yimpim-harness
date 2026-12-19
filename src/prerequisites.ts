/**
 * When something a task needs is missing (a program that is not installed, a local service that is not running), the run does not quietly carry on without it and does not give up:
 * it stops and asks the person, on the terminal and on a paired phone, to put it right and press Retry. Retry checks again, and the work goes on from where it stopped.
 * Skip lets the work go on without it; the agent is told so plainly, and it is the person's choice, not a silent loss of checking.
 *
 * Nothing here knows what the thing is for. The question is asked through whatever asks the person for the rest of the run (the same terminal-and-phone question every other
 * approval uses), so this file asks nobody itself.
 */
import { applyRefreshedPath, prerequisiteName, probePrerequisite, type Prerequisite, type PrerequisiteResult } from "./capabilities.js";

/** What asks the person: the same shape as the agent tools' own question function, with the choices and a wait that does not time out. */
export type AskPerson = (question: string, fallback: string, kind?: "approval", options?: { choices?: string[]; wait?: boolean }) => Promise<string>;

export const RETRY = "Retry";
export const SKIP = "Skip";
/** An answer faster than this is not a person installing something. */
const INSTANT_MS = 400;
const MAX_INSTANT_RETRIES = 3;

export interface PrerequisiteOutcome {
  /** True when the check passed (the first time or after a Retry). */
  available: boolean;
  /** True when the person chose to go on without it. */
  skipped: boolean;
  /** How many times the person was asked. */
  asked: number;
}

/** The words of the card the person is shown. */
export function prerequisiteQuestion(p: Prerequisite, found: PrerequisiteResult, purpose: string | undefined, again: boolean): string {
  const what = prerequisiteName(p);
  const why = purpose?.trim() ? `\nNeeded for: ${purpose.trim().slice(0, 200)}` : "";
  return (
    `Missing dependency or unreachable service: ${what}.${why}\n` +
    `${again ? "Checked again and it is still not there: " : ""}${found.detail}.\n` +
    `Please install or start it, then tap ${RETRY}. Tap ${SKIP} to go on without it.`
  );
}

/**
 * Checks the prerequisite; while it is missing, asks the person and checks again on Retry. An answer that is not an explicit Retry (no answer, an empty one, "yes", a question function
 * that cannot wait) means Skip, so an unattended run never waits on something nobody can answer. And a Retry that comes back at once, several times running, is not a person who has
 * had time to install anything but something answering for them, so it is treated as Skip too: the loop can never spin.
 */
export async function awaitPrerequisite(
  p: Prerequisite,
  opts: { ask: AskPerson; purpose?: string; check?: () => Promise<PrerequisiteResult> }
): Promise<PrerequisiteOutcome> {
  const check = opts.check ?? (() => probePrerequisite(p));
  let asked = 0;
  let instant = 0;
  for (;;) {
    const found = await check();
    if (found.ok) return { available: true, skipped: false, asked };
    asked += 1;
    const askedAt = Date.now();
    const answer = (await opts.ask(prerequisiteQuestion(p, found, opts.purpose, asked > 1), SKIP, undefined, { choices: [RETRY, SKIP], wait: true })).trim().toLowerCase();
    if (!/^(retry|r)$/.test(answer)) return { available: false, skipped: true, asked };
    instant = Date.now() - askedAt < INSTANT_MS ? instant + 1 : 0;
    if (instant >= MAX_INSTANT_RETRIES) return { available: false, skipped: true, asked };
    // Retry: the PATH this process started with is not the one a person's installer has since changed, so it is read again before the next check (and put back on this process, for the
    // commands that run next), and what was added is said.
    const added = applyRefreshedPath();
    console.log(
      added.length > 0
        ? `[PREREQUISITES] PATH re-read before checking again: now also looking in ${added.slice(0, 4).join("; ")}${added.length > 4 ? ` and ${added.length - 4} more` : ""} (no restart needed).`
        : "[PREREQUISITES] PATH re-read before checking again: nothing new on it."
    );
  }
}
