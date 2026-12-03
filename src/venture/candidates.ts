/**
 * The ideas a discovery run leaves behind, in `candidates.json` beside its SUMMARY.md: every idea that cleared the bar and the runners-up,
 * with the quotes they rest on, how well they are grounded, the working-month arithmetic and what it costs to keep each one running. A
 * person can read it, and a later run can build any one of them with `--build <run-id>/<idea-slug>` without searching again.
 */
import fs from "node:fs";
import path from "node:path";
import { runningTotals, type Idea, type Ranked, type RunningCost } from "./funnel.js";

export const CANDIDATES_FILE = "candidates.json";

export interface Candidate {
  slug: string;
  rank: number;
  /** The scores reach the bar. */
  clearedBar: boolean;
  /** Chosen to be built in the run that found it (a run builds only as many as it was asked to). */
  kept: boolean;
  name: string;
  oneLiner: string;
  audience: string;
  pain: string;
  scores: { feasibility: number; willingnessToPay: number; differentiation: number };
  /** Verbatim quotes from real posts, each checked against the post. */
  verifiedQuotes: { id: string; quote: string }[];
  /** direct, partial or reasoned. */
  grounding: Idea["grounding"];
  /** Quotes that show money, when any were verified. */
  moneyQuotes: { id: string; quote: string }[];
  likeToolQuotes: { id: string; quote: string }[];
  sources: string[];
  alternatives: string[];
  scenario: string;
  economics: string;
  pricing: string;
  usersFor500: number | null;
  runningCosts: RunningCost[];
  runningTotals: { at10: number; at100: number };
  risks: string;
  firstTest: string;
  mvpScope: string;
  demo: string;
  killReason?: string;
  /** Set once a later run has built it. */
  built?: { at: string; folder: string; ok: boolean };
  /** The whole idea as the runner holds it, so a later run builds exactly this. */
  idea: Idea;
}

export interface CandidatesFile {
  runId: string;
  createdAt: string;
  bar: number;
  topic?: string;
  candidates: Candidate[];
}

export function candidateOf(r: Ranked): Candidate {
  const i = r.idea;
  const costs = i.businessCase.runningCosts ?? [];
  return {
    slug: i.id,
    rank: r.rank,
    clearedBar: r.clearedBar ?? r.survived,
    kept: r.survived,
    name: i.name,
    oneLiner: i.oneLiner,
    audience: i.audience,
    pain: i.painPoint,
    scores: { feasibility: r.average.feasibility, willingnessToPay: r.average.willingnessToPay, differentiation: r.average.differentiation },
    verifiedQuotes: i.evidence.map((e) => ({ id: e.id, quote: e.quote })),
    grounding: i.grounding,
    moneyQuotes: i.businessCase.payVerified ? i.businessCase.payEvidence.map((e) => ({ id: e.id, quote: e.quote })) : [],
    likeToolQuotes: i.businessCase.adjacentEvidence.map((e) => ({ id: e.id, quote: e.quote })),
    sources: i.sources,
    alternatives: i.alternatives.map((a) => a.name),
    scenario: i.businessCase.scenario,
    economics: i.businessCase.economics,
    pricing: i.pricing,
    usersFor500: i.usersFor500,
    runningCosts: costs,
    runningTotals: runningTotals(costs),
    risks: i.businessCase.risks,
    firstTest: i.businessCase.firstTest,
    mvpScope: i.mvpScope,
    demo: i.demo,
    ...(r.killReason ? { killReason: r.killReason } : {}),
    idea: i,
  };
}

/** Everything worth keeping from a discovery run: ideas that cleared the bar first, then the best of the rest, at most `max`. */
export function candidatesOf(ranked: readonly Ranked[], max = 12): Candidate[] {
  const seen = new Set<string>();
  const ordered = [...ranked].sort((a, b) => Number(b.clearedBar ?? b.survived) - Number(a.clearedBar ?? a.survived) || b.total - a.total);
  const out: Candidate[] = [];
  for (const r of ordered) {
    if (seen.has(r.idea.id) || out.length >= max) continue;
    seen.add(r.idea.id);
    out.push({ ...candidateOf(r), rank: out.length + 1 });
  }
  return out;
}

export function readCandidates(runDir: string): CandidatesFile | null {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(runDir, CANDIDATES_FILE), "utf8")) as CandidatesFile;
    if (!data || !Array.isArray(data.candidates)) return null;
    return { ...data, candidates: data.candidates.filter((c) => c && typeof c.slug === "string" && c.idea && typeof c.idea === "object" && typeof c.idea.id === "string").map(withModel) };
  } catch {
    return null;
  }
}

/** "<run-id>/<idea-slug>" into its two parts; a slug may not climb out of the folder. */
export function parseBuildTarget(spec: string): { runId: string; slug: string } | null {
  const m = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(spec.trim());
  if (!m || m[1] === ".." || m[2] === ".." || m[1]!.startsWith(".") || m[2]!.startsWith(".")) return null;
  return { runId: m[1]!, slug: m[2]! };
}

/** Marks a candidate as built, in place, so the file says what became of it. */
export function markBuilt(runDir: string, slug: string, built: { folder: string; ok: boolean }): void {
  const data = readCandidates(runDir);
  if (!data) return;
  const c = data.candidates.find((x) => x.slug === slug);
  if (!c) return;
  c.built = { at: new Date().toISOString(), ...built };
  fs.writeFileSync(path.join(runDir, CANDIDATES_FILE), JSON.stringify(data, null, 2));
}

/**
 * A candidate saved before ideas declared how they earn money has no model. Its price was monthly, so it is a hosted subscription, and the
 * build is told to make the server-side value the brief describes real in the interface instead of an offline page.
 */
function withModel<T extends { idea: { monetizationModel?: unknown; valueMoat?: unknown } }>(c: T): T {
  const idea = c.idea as { monetizationModel?: unknown; valueMoat?: unknown };
  if (idea.monetizationModel === "saas" || idea.monetizationModel === "licensed_tool") return c;
  return { ...c, idea: { ...idea, monetizationModel: "saas", valueMoat: typeof idea.valueMoat === "string" && idea.valueMoat ? idea.valueMoat : "the hosted service the brief describes (rules kept current, submissions logged by the server)" } };
}
