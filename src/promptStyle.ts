/**
 * One wording for every yes/no question the harness asks at the terminal, and
 * one parser for the answers. Before this, prompts used `[y/N]`, `[Y/n]`,
 * `[yes/no]` and `(yes/no)` depending on who wrote them, a capital letter
 * silently meant "this is what Enter does", and one prompt accepted only the
 * exact word "yes" (typing "y" was read as no).
 *
 * The suffix says in words what a bare Enter does:
 *   (yes/no, Enter = no)   a side-effecting action: silence is never consent
 *   (yes/no, Enter = yes)  a harmless, reversible suggestion
 *   (yes/no)               no default: the user must answer
 */

export const YES_NO_ENTER_NO = "(yes/no, Enter = no)";
export const YES_NO_ENTER_YES = "(yes/no, Enter = yes)";
export const YES_NO = "(yes/no)";

export type EnterMeans = "yes" | "no" | "none";

/**
 * y/yes (anything starting with "y", case-insensitive) is yes; n/no is no.
 * A bare Enter is whatever the prompt said it was; with no default it, and any
 * answer that is neither, count as no.
 */
export function parseYesNo(answer: string, enterMeans: EnterMeans = "no"): boolean {
  const v = String(answer ?? "").trim().toLowerCase();
  if (v === "") return enterMeans === "yes";
  if (v.startsWith("y")) return true;
  return false;
}

/**
 * A yes/no question with no listed options is sent to a remote client with both answers spelled out and the default named;
 * the terminal prompt is unchanged, and approvals are left as they are.
 */
type YesNoQuestion = { kind?: string; choices?: string[]; fallback: string; allowCustom?: boolean };

export function yesNoDefault(q: YesNoQuestion): "y" | "n" | undefined {
  if (q.kind === "approval" || (q.choices?.length ?? 0) > 0) return undefined;
  const v = String(q.fallback ?? "").trim().toLowerCase();
  if (v === "y" || v === "yes") return "y";
  return v === "n" || v === "no" ? "n" : undefined;
}

/** The question as sent to a remote client. */
export function phoneQuestionView<T extends YesNoQuestion>(q: T): T {
  const def = yesNoDefault(q);
  if (!def) return q;
  // A one-letter default is only ever a yes/no prompt. A word ("no") could be an open question's default, so typing stays.
  const typed = q.fallback.trim().length > 1;
  return { ...q, choices: ["Yes", "No"], fallback: def === "y" ? "Yes" : "No", allowCustom: typed };
}

/** A remote "Yes" / "No" as the code that asked expects it: "y" / "n". Anything else passes through as typed. */
export function phoneAnswerValue(q: YesNoQuestion | undefined, answer: string): string {
  if (!q || !yesNoDefault(q)) return answer;
  const m = /^\s*(yes|no)(\s*\(recommended\))?\s*$/i.exec(answer);
  return m ? (m[1].toLowerCase() === "yes" ? "y" : "n") : answer;
}

/** A recorded answer in full words. */
export function phoneAnswerLabel(q: YesNoQuestion, answer: string): string {
  const v = answer.trim().toLowerCase();
  if (!yesNoDefault(q) || (v !== "y" && v !== "n")) return answer;
  return v === "y" ? "Yes" : "No";
}
