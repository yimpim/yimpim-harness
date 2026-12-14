/** A one-line result of a logo-judging call: its score and what to fix. Other design calls have none. */
import { parseCritique } from "./designCritique.js";

export function designSummary(label: string, reply: string): string | undefined {
  const look = /^look (\S+)/i.exec(label);
  if (look) {
    const json = /\{[\s\S]*\}/.exec(reply)?.[0];
    if (!json) return undefined;
    let verdict: { score?: unknown; defects?: unknown };
    try {
      verdict = JSON.parse(json);
    } catch {
      return undefined;
    }
    const score = Number(verdict.score);
    if (!Number.isFinite(score)) return undefined;
    const defects = Array.isArray(verdict.defects) ? verdict.defects.filter((d): d is string => typeof d === "string").slice(0, 2) : [];
    return clip(`Logo ${look[1]}: ${Math.max(0, Math.min(10, score))}/10${defects.length > 0 ? `. Fix: ${defects.join("; ")}` : ""}`);
  }
  if (/^critique$/i.test(label)) {
    const critique = parseCritique(reply);
    if (!critique) return undefined;
    const fix = critique.changes.slice(0, 2).join("; ");
    return clip(`Logo scorecard: ${critique.total}/${critique.outOf}${fix ? `. Fix: ${fix}` : ""}`);
  }
  return undefined;
}

const clip = (text: string): string => (text.length > 240 ? `${text.slice(0, 239)}…` : text);
