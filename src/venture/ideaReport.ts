import type { IdeaReport } from "./feed.js";
import type { BusinessCase, Idea } from "./funnel.js";

/** The Inventor's report on an idea, as plain text for the phone: the business case, the first version, the evidence and what it costs to run. */
/** The phone refuses a board whose report has a field longer than these, so no field is ever sent longer (the sizes the app checks). */
const LIMITS = { pricing: 400, mvp: 800, demo: 600, moat: 600, buyer: 500, adjacent: 900, scenario: 1000, reach: 600, economics: 800, risks: 600, firstTest: 600, grounding: 200 } as const;
const LIST_LIMITS = { quotes: [5, 400], alternatives: [8, 400], costs: [8, 240], notes: [5, 400], domains: [8, 80] } as const;

function rawReport(i: Idea, notes: string[] = []): IdeaReport {
  // an idea saved by an older run may have no business case, or no list of quotes: what is missing is left empty
  const b: Partial<BusinessCase> = i.businessCase ?? {};
  const evidence = i.evidence ?? [];
  const sources = i.sources ?? [];
  const n = (k: number, one: string): string => (k === 1 ? one : one + "s");
  return {
    pricing: i.pricing ?? "",
    mvp: i.mvpScope ?? "",
    demo: i.demo ?? "",
    moat: i.valueMoat ?? "",
    buyer: b.buyer ?? "",
    adjacent: b.adjacent ?? "",
    scenario: b.scenario ?? "",
    reach: b.reach ?? "",
    economics: b.economics ?? "",
    risks: b.risks ?? "",
    firstTest: b.firstTest ?? "",
    grounding: `${i.grounding ?? "reasoned"}, ${evidence.length} verified ${n(evidence.length, "quote")} from ${sources.length} ${n(sources.length, "post")}`,
    quotes: evidence.slice(0, 3).map((q) => q.quote),
    alternatives: (i.alternatives ?? []).slice(0, 5).map((a) => `${a.name}${a.about ? `: ${a.about}` : ""}`),
    costs: (b.runningCosts ?? []).slice(0, 6).map((c) => `${c.service} (${c.plan}): $${c.at10}/mo at 10 users, $${c.at100}/mo at 100`),
    notes: notes.map((x) => x.trim()).filter(Boolean).slice(0, 3),
    domains: (i.nameCheck?.domains ?? []).map((d) => `${d.domain} ${d.status === "available" ? "free" : d.status === "registered" ? "taken" : "unknown"}`),
  };
}

/** The Inventor's report, every field and list cut to the size the phone accepts. */
export function ideaReportOf(i: Idea, notes: string[] = []): IdeaReport {
  const r = rawReport(i, notes);
  const out: Record<string, unknown> = { ...r };
  for (const [k, max] of Object.entries(LIMITS)) out[k] = String((r as unknown as Record<string, string>)[k] ?? "").slice(0, max);
  for (const [k, [n, max]] of Object.entries(LIST_LIMITS)) out[k] = ((r as unknown as Record<string, string[]>)[k] ?? []).slice(0, n).map((x) => String(x).slice(0, max));
  return out as unknown as IdeaReport;
}
