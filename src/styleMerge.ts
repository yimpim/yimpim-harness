/**
 * A phase that only changes styles cannot be checked until the page those styles are for exists: a real run failed QA twice, and
 * paid for two repairs, because its stylesheet was judged before the markup was written, while the planner had been told to keep
 * such files together. So styles-only phases are folded into the page phase that follows them, whatever the planner wrote, as long
 * as the files together stay within the configured phase size.
 */
import type { PlannedPhase } from "./planner.js";

const STYLE = /\.(css|scss|sass|less)$/i;
const PAGE = /\.(html?|tsx|jsx|vue|svelte|astro)$/i;

const filesOf = (p: PlannedPhase): string[] => Array.from(new Set([...(p.files ?? []), ...(p.newFiles ?? [])]));
const isEditor = (p: PlannedPhase): boolean => (p.executor ?? "EDITOR") === "EDITOR";
const stylesOnly = (p: PlannedPhase): boolean => isEditor(p) && filesOf(p).length > 0 && filesOf(p).every((f) => STYLE.test(f));
const writesPage = (p: PlannedPhase): boolean => isEditor(p) && filesOf(p).some((f) => PAGE.test(f));
const union = (...lists: (string[] | undefined)[]): string[] => Array.from(new Set(lists.flatMap((l) => l ?? [])));

/** One phase out of the styles phases and the page phase, keeping the page phase's id and name. */
function fold(styles: PlannedPhase[], page: PlannedPhase): PlannedPhase {
  const all = [...styles, page];
  const contracts = all.map((p) => p.contracts as any).filter(Boolean);
  const anchors = union(...all.map((p) => p.anchors));
  return {
    ...page,
    goal: `${page.goal} In this same phase, first: ${styles.map((p) => p.goal).join(" Then: ")}`,
    files: union(...all.map(filesOf)),
    newFiles: union(...all.map((p) => p.newFiles)),
    changes: all.flatMap((p) => p.changes ?? []),
    verification: all.flatMap((p) => p.verification ?? []),
    ...(anchors.length > 0 ? { anchors } : {}),
    ...(contracts.length > 0
      ? {
          contracts: {
            signatures: union(...contracts.map((c) => c.signatures)),
            types: union(...contracts.map((c) => c.types)),
            constraints: union(...contracts.map((c) => c.constraints)),
          } as any,
        }
      : {}),
  };
}

export interface StyleMerge {
  from: string[];
  into: string;
}

export function mergeStylesWithPage(phases: PlannedPhase[], limit: number): { phases: PlannedPhase[]; merges: StyleMerge[] } {
  const out = [...phases];
  const merges: StyleMerge[] = [];
  for (let i = 0; i < out.length - 1; i++) {
    let end = i;
    while (end < out.length && stylesOnly(out[end])) end++;
    if (end === i || end >= out.length || !writesPage(out[end])) continue;
    // As many of the styles phases nearest the page as fit.
    let start = i;
    while (start < end && union(...out.slice(start, end + 1).map(filesOf)).length > limit) start++;
    if (start === end) continue;
    const styles = out.slice(start, end);
    merges.push({ from: styles.map((p) => p.name), into: out[end].name });
    out.splice(start, end - start + 1, fold(styles, out[end]));
    i = start;
  }
  return { phases: out, merges };
}

export function describeStyleMerge(m: StyleMerge): string {
  return `[PLANNER] Merged ${m.from.map((n) => `"${n}"`).join(" and ")} into "${m.into}": styles cannot be checked before the page they are for, so they are one phase.`;
}
