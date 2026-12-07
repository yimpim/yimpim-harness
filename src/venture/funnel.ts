/**
 * The shape of a venture run, with no model and no disk: what an idea is, how model replies become ideas and scores, and who survives.
 */
import type { NameCheck } from "./domains.js";
import type { Alternative, Cited } from "./evidence.js";

/**
 * Why it could be a business, in plain claims a judge can check. What the posts show is quoted and verified by code; what is
 * only reasoned (the arithmetic, the reach) is labelled as an assumption and judged as one.
 */
/** One line of what it costs to keep the product running, in dollars a month for 10 paying users and for 100. */
export interface RunningCost {
  service: string;
  /** The plan used: a free tier, pay-as-you-go, or a fixed monthly plan. */
  plan: string;
  at10: number;
  at100: number;
  /** Where the figure comes from: a price a search found, or the Planner's own knowledge, not checked. */
  basis: "searched" | "from memory";
}

export interface BusinessCase {
  /** Who pays, and what they pay for today. */
  buyer: string;
  /** Verbatim quotes showing money: a person paying, a price they name, a budget, a paid tool they use. */
  payEvidence: Cited[];
  /** Set by code: at least one pay quote is really in a post. */
  payVerified: boolean;
  /** The nearest paid tools and what they charge, and what that suggests here. Reasoning, not a quote. */
  adjacent: string;
  /** Verbatim quotes about those like tools or neighbouring trades (their price, what their users complain about, how often the chore comes up). Only quotes that check out are kept. */
  adjacentEvidence: Cited[];
  /** One concrete working month of the buyer, with the arithmetic, every number an assumption. */
  scenario: string;
  /** Where this small audience can be found. */
  reach: string;
  /** Price times a stated, modest number of customers, with every number labelled as an assumption. */
  economics: string;
  /** Running costs line by line, for 10 and for 100 paying users. Empty when the Planner gave none. */
  runningCosts?: RunningCost[];
  /** What could make it fail. */
  risks: string;
  /** The cheapest test to run before building anything. */
  firstTest: string;
}

/**
 * How an idea earns money, which decides what may be built for it.
 *  - saas: a recurring subscription, which needs ongoing value that lives on a server and cannot be had by copying a page.
 *  - licensed_tool: a paid local or offline utility sold as a one-time or yearly license, which needs a gate against sharing it.
 */
export type MonetizationModel = "saas" | "licensed_tool";

export interface Idea {
  id: string;
  /** How it earns money. Declared by the Inventor, checked by the judges, and the build must not contradict it. */
  monetizationModel: MonetizationModel;
  /**
   * saas: the server-side value a copied page cannot replicate (live rule or schema updates, filing through someone else's API, team
   * permissions, an audit trail kept over time). licensed_tool: how sharing is stopped (a capped free preview and a license key tied to an
   * organisation or dealer ID).
   */
  valueMoat: string;
  /** Where it is used: a desktop browser, a tablet, a phone, or all of them (the usual answer, and the default when the Inventor does not say). */
  surface?: "web" | "tablet" | "mobile" | "responsive";
  /** Set when a judge moved it from saas to a licensed tool because it had no server-side moat. */
  reclassifiedFrom?: MonetizationModel;
  name: string;
  oneLiner: string;
  audience: string;
  painPoint: string;
  /** Verbatim quotes from fetched posts, kept only when verified. An idea may have none and rest on reasoning, and says so. */
  evidence: Cited[];
  businessCase: BusinessCase;
  /** The posts those quotes came from, once checked. */
  sources: string[];
  /** direct: two or more quotes verified in different posts; partial: one; reasoned: none, so the case rests on adjacent tools and a scenario. */
  grounding: "direct" | "partial" | "reasoned";
  /** Paying users needed to earn about 500 dollars a month at the stated price, or null when the price cannot be read. */
  usersFor500: number | null;
  /** What already exists, found by searching, shown to the judges. */
  alternatives: Alternative[];
  /** What the Scout was sent to check for this idea, and how many posts each check brought back. */
  research?: string[];
  pricing: string;
  mvpScope: string;
  demo: string;
  /** Other names the Inventor offered, in case the first one is not usable (its domain is taken, or it breaks the naming rules). Gone once a name is chosen. */
  nameAlternatives?: string[];
  /** How the name was chosen: the names weighed and which domains were free. */
  nameCheck?: NameCheck;
}

export interface Score {
  feasibility: number;
  willingnessToPay: number;
  differentiation: number;
  note: string;
  /** Existing products the judge says already cover this idea. */
  incumbents?: string[];
  /** What the willingness-to-pay score rests on. */
  basis?: "evidence" | "analogy" | "scenario";
  /** A saas idea: whether it has server-side value a copied page cannot replicate. */
  moat?: "real" | "none";
  /** The model the judge thinks it should be (a saas idea with no moat is a licensed tool). */
  modelVerdict?: MonetizationModel;
  /** The one-time or yearly price the judge proposes when it moves an idea to a licensed tool. */
  licensePricing?: string;
}

export interface Ranked {
  idea: Idea;
  /** Whether the scores reach the bar, whether or not a place was left for it (only a few are kept to build). */
  clearedBar?: boolean;
  scores: Score[];
  total: number;
  average: Score;
  rank: number;
  survived: boolean;
  killReason?: string;
}

export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "idea";

/** Running-cost lines from a model reply: only lines with a service and two usable monthly figures. */
export function parseRunningCosts(v: unknown): RunningCost[] {
  if (!Array.isArray(v)) return [];
  const money = (x: unknown): number | null => {
    const digits = typeof x === "string" ? x.replace(/[^0-9.]/g, "") : "";
    const n = typeof x === "number" ? x : digits !== "" ? Number(digits) : NaN;
    return Number.isFinite(n) && n >= 0 && n < 100000 ? Math.round(n * 100) / 100 : null;
  };
  const out: RunningCost[] = [];
  for (const row of v.slice(0, 12)) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const service = str(r.service, 80);
    const at10 = money(r.at10 ?? r.at_10);
    const at100 = money(r.at100 ?? r.at_100);
    if (!service || at10 === null || at100 === null) continue;
    out.push({ service, plan: str(r.plan, 80), at10, at100, basis: /search|found|post/i.test(String(r.basis ?? "")) ? "searched" : "from memory" });
  }
  return out;
}

export const runningTotals = (lines: readonly RunningCost[]): { at10: number; at100: number } => ({ at10: Math.round(lines.reduce((a, l) => a + l.at10, 0) * 100) / 100, at100: Math.round(lines.reduce((a, l) => a + l.at100, 0) * 100) / 100 });

const MONTHLY = /(\/\s*(mo|month)\b|per month|monthly|a month|each month)/i;
const YEARLY = /(\/\s*(yr|year)\b|per year|annual|annually|yearly|a year|each year)/i;
const ONE_TIME = /(one[- ]?time|lifetime|once\b|per license|single payment)/i;

export type PriceShape = "monthly" | "yearly" | "one_time" | "unclear";

/** What kind of price a pricing line states. */
export function priceShape(pricing: string): PriceShape {
  if (MONTHLY.test(pricing)) return "monthly";
  if (YEARLY.test(pricing)) return "yearly";
  if (ONE_TIME.test(pricing)) return "one_time";
  return "unclear";
}

/** Whether a price suits the model: a subscription is monthly or yearly, a license is one-time or yearly and never monthly. */
export function pricingFits(model: MonetizationModel, pricing: string): { ok: true } | { ok: false; reason: string } {
  const shape = priceShape(pricing);
  if (model === "saas") return shape === "monthly" || shape === "yearly" ? { ok: true } : { ok: false, reason: "a subscription needs a monthly or yearly price" };
  return shape === "one_time" || shape === "yearly" ? { ok: true } : { ok: false, reason: "a licensed tool is priced as a one-time or yearly license, not a monthly subscription" };
}

/** The model an idea declared, from the spellings a model might use. Null when it did not say. */
export function readModel(v: unknown): MonetizationModel | null {
  const t = String(v ?? "").toLowerCase().replace(/[\s-]+/g, "_").trim();
  if (t === "saas") return "saas";
  if (t === "licensed_tool" || t === "licensed" || t === "license" || t === "licence") return "licensed_tool";
  return null;
}

/** The surface an idea named, from the spellings a model might use. Undefined when it did not say or said something else. */
export function readSurface(v: unknown): "web" | "tablet" | "mobile" | "responsive" | undefined {
  const t = String(v ?? "").toLowerCase().trim();
  if (t === "web" || t === "desktop") return "web";
  if (t === "tablet" || t === "ipad") return "tablet";
  if (t === "mobile" || t === "phone") return "mobile";
  if (t === "responsive" || t === "all") return "responsive";
  return undefined;
}

/** What a licensed tool's anti-sharing description has to mention: a gate, a license, a key. */
const GATE_WORDS = /(licen[sc]e|key|unlock|gate)/i;

const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The first JSON object or array in a reply, whatever surrounds it. Null when there is none that parses. */
export function firstJson(text: string): unknown {
  for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
    const a = text.indexOf(open);
    const b = text.lastIndexOf(close);
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(text.slice(a, b + 1));
      } catch {
        // try the other shape
      }
    }
  }
  return null;
}

export interface ResearchCheck {
  purpose: "pay" | "alternatives" | "reach" | "adjacent";
  site: string | null;
  query: string;
}

/**
 * An idea with little or no direct evidence is too niche to be checked on its own words, so at least one check must be about like tools or a
 * neighbouring trade. When the Planner left that out, one is added from the idea itself: what software for this job costs.
 */
export function ensureAdjacent(checks: ResearchCheck[], idea: { name: string; oneLiner: string; grounding: "direct" | "partial" | "reasoned" }, max = 4): ResearchCheck[] {
  if (idea.grounding === "direct" || checks.some((c) => c.purpose === "adjacent")) return checks;
  const words = (idea.oneLiner || idea.name).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length >= 4).slice(0, 3).join(" ");
  const fallback: ResearchCheck = { purpose: "adjacent", site: null, query: `${words || idea.name.toLowerCase()} software pricing` };
  return [...checks.slice(0, Math.max(0, max - 1)), fallback];
}

/** The checks the Planner asked the Scout to run for one idea. A check with no usable search words is dropped. */
export function parseChecks(reply: string, max = 4): ResearchCheck[] {
  const out: ResearchCheck[] = [];
  for (const raw of listOf(firstJson(reply), "checks")) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const query = str(r.query, 120);
    const purpose = r.purpose === "alternatives" || r.purpose === "reach" || r.purpose === "adjacent" ? r.purpose : "pay";
    const site = typeof r.site === "string" && r.site.trim() ? str(r.site, 80) : null;
    if (query.split(" ").length >= 2) out.push({ purpose, site, query });
  }
  return out.slice(0, max);
}

const citesOf = (v: unknown): Cited[] => (Array.isArray(v) ? v : []).map((c) => ({ id: str((c as Record<string, unknown>)?.id, 12), quote: str((c as Record<string, unknown>)?.quote, 400) })).filter((c) => c.id && c.quote);

/** A business case, and the paid tools the research showed, from the Planner's second look. Quotes are checked by the caller, not here. */
export function parseCaseReply(reply: string): { businessCase: BusinessCase; paid: { name: string; price: string; id: string; quote: string }[] } | null {
  const json = firstJson(reply) as Record<string, unknown> | null;
  const bc = (json?.businessCase ?? json?.business_case) as Record<string, unknown> | undefined;
  if (!bc || typeof bc !== "object") return null;
  const paid = (Array.isArray(json?.paidAlternatives) ? (json!.paidAlternatives as unknown[]) : [])
    .map((p) => ({ name: str((p as Record<string, unknown>)?.name, 80), price: str((p as Record<string, unknown>)?.price, 60), id: str((p as Record<string, unknown>)?.id, 12), quote: str((p as Record<string, unknown>)?.quote, 400) }))
    .filter((p) => p.name && p.id && p.quote);
  return {
    businessCase: { buyer: str(bc.buyer, 240), payEvidence: citesOf(bc.payEvidence ?? bc.pay_evidence), payVerified: false, adjacent: str(bc.adjacent, 400), adjacentEvidence: citesOf(bc.adjacentEvidence ?? bc.adjacent_evidence), scenario: str(bc.scenario, 500), reach: str(bc.reach, 300), economics: str(bc.economics, 900), runningCosts: parseRunningCosts(bc.runningCosts ?? bc.running_costs), risks: str(bc.risks, 300), firstTest: str(bc.firstTest ?? bc.first_test, 300) },
    paid,
  };
}

export type RawIdea = Omit<Idea, "id" | "sources" | "alternatives" | "grounding" | "usersFor500">;

const listOf = (json: unknown, key: string): unknown[] => (Array.isArray(json) ? json : Array.isArray((json as Record<string, unknown> | null)?.[key]) ? ((json as Record<string, unknown[]>)[key] as unknown[]) : []);

/** Search phrases from a scout's reply: how real people would put the problem, not a description of a product. */
export function parseQueries(reply: string): string[] {
  const out = listOf(firstJson(reply), "queries").map((q) => str(q, 80)).filter((q) => q.length >= 6);
  return [...new Set(out)].slice(0, 8);
}

/** Ideas from one reply. An entry without a name, a pain point, an audience and at least one cited quote is not an idea and is dropped. */
export function parseIdeas(reply: string): RawIdea[] {
  return parseIdeasChecked(reply).ideas;
}

/**
 * Ideas from a reply, with the ones that did not say how they earn money, why a copy cannot replace them, or that priced themselves in a way
 * that fits, set aside with the reason. A subscription with nothing on a server, or a license sold by the month, is not an idea to judge.
 */
export function parseIdeasChecked(reply: string): { ideas: RawIdea[]; rejected: { name: string; reason: string }[] } {
  const out: RawIdea[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const raw of listOf(firstJson(reply), "ideas")) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const cites = (v: unknown): Cited[] => (Array.isArray(v) ? v : []).map((c) => ({ id: str((c as Record<string, unknown>)?.id, 12), quote: str((c as Record<string, unknown>)?.quote, 400) })).filter((c) => c.id && c.quote);
    const evidence = cites(r.evidence);
    const bc = (r.businessCase ?? r.business_case ?? {}) as Record<string, unknown>;
    const idea: RawIdea = {
      name: str(r.name, 60),
      ...(Array.isArray(r.nameAlternatives) ? { nameAlternatives: r.nameAlternatives.map((n) => str(n, 60)).filter(Boolean).slice(0, 3) } : {}),
      oneLiner: str(r.oneLiner ?? r.one_liner, 160),
      audience: str(r.audience ?? r.targetAudience),
      painPoint: str(r.painPoint ?? r.pain_point ?? r.pain),
      evidence,
      businessCase: { buyer: str(bc.buyer, 240), payEvidence: cites(bc.payEvidence ?? bc.pay_evidence), payVerified: false, adjacent: str(bc.adjacent, 400), adjacentEvidence: cites(bc.adjacentEvidence ?? bc.adjacent_evidence), scenario: str(bc.scenario, 500), reach: str(bc.reach, 300), economics: str(bc.economics, 900), runningCosts: parseRunningCosts(bc.runningCosts ?? bc.running_costs), risks: str(bc.risks, 300), firstTest: str(bc.firstTest ?? bc.first_test, 300) },
      pricing: str(r.pricing ?? r.pricingModel ?? r.pricing_model),
      mvpScope: str(r.mvpScope ?? r.mvp_scope ?? r.mvp, 600),
      demo: str(r.demo ?? r.interactiveDemo ?? r.interactive_demo, 400),
      monetizationModel: readModel(r.monetizationModel ?? r.monetization_model ?? r.model) ?? "saas",
      valueMoat: str(r.valueMoat ?? r.value_moat ?? r.moat, 400),
      ...(readSurface(r.surface) ? { surface: readSurface(r.surface)! } : {}),
    };
    if (!(idea.name && idea.painPoint && idea.audience)) continue;
    const declared = readModel(r.monetizationModel ?? r.monetization_model ?? r.model);
    if (!declared) {
      rejected.push({ name: idea.name, reason: 'it did not say how it makes money (monetizationModel must be "saas" or "licensed_tool")' });
      continue;
    }
    if (!idea.valueMoat) {
      rejected.push({ name: idea.name, reason: declared === "saas" ? "it did not say what server-side value a copied page cannot replicate" : "it did not say how sharing is stopped (a capped preview and a license key)" });
      continue;
    }
    if (declared === "licensed_tool" && !GATE_WORDS.test(idea.valueMoat)) {
      rejected.push({ name: idea.name, reason: "a licensed tool must describe its license gate (a capped free preview, a key tied to an organisation or dealer ID)" });
      continue;
    }
    const fit = pricingFits(declared, idea.pricing);
    if (!fit.ok) {
      rejected.push({ name: idea.name, reason: `${fit.reason} (it said "${idea.pricing}")` });
      continue;
    }
    out.push(idea);
  }
  return { ideas: out, rejected };
}

/** Each idea gets a folder-safe id. A repeat, or a name already used in an earlier round, is dropped. */
export function numberIdeas(batches: RawIdea[][], limit: number, used: ReadonlySet<string> = new Set()): Idea[] {
  const seen = new Set(used);
  const out: Idea[] = [];
  for (const idea of batches.flat()) {
    const slug = slugify(idea.name);
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push({ ...idea, id: slug, sources: [], alternatives: [], grounding: "reasoned", usersFor500: null });
    if (out.length >= limit) break;
  }
  return out;
}

const clamp = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? Math.max(1, Math.min(10, n)) : 0);

/** One judge's scores, by idea id. An idea the judge left out, or scored without a usable number, has no entry. */
export function parseScores(reply: string, ids: readonly string[]): Map<string, Score> {
  const out = new Map<string, Score>();
  for (const raw of listOf(firstJson(reply), "scores")) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const id = str(r.id, 60);
    const score: Score = {
      feasibility: clamp(r.feasibility),
      willingnessToPay: clamp(r.willingnessToPay ?? r.willingness_to_pay),
      differentiation: clamp(r.differentiation),
      note: str(r.note ?? r.reason, 240),
      basis: r.basis === "evidence" || r.basis === "analogy" || r.basis === "scenario" ? r.basis : undefined,
      moat: r.moat === "real" || r.moat === "none" ? r.moat : undefined,
      modelVerdict: readModel(r.modelVerdict ?? r.model_verdict) ?? undefined,
      licensePricing: str(r.licensePricing ?? r.license_pricing, 120) || undefined,
      incumbents: (Array.isArray(r.incumbents) ? r.incumbents : []).map((n) => str(n, 40)).filter((n) => n.length >= 2).slice(0, 6),
    };
    if (ids.includes(id) && score.feasibility && score.willingnessToPay && score.differentiation) out.set(id, score);
  }
  return out;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/**
 * What a failed round teaches the next one. Everything here is a "do not go back" list: ideas already rejected, the products the judges
 * said already cover them, and what the judges said about each.
 */
export interface Blacklist {
  ideas: string[];
  incumbents: string[];
  critiques: string[];
  /** Kinds of work already built in recent runs: an exclusion list for the search, never an example of what to look for. */
  verticals: string[];
}

export const emptyBlacklist = (): Blacklist => ({ ideas: [], incumbents: [], critiques: [], verticals: [] });

const known = (list: string[], name: string): boolean => list.some((x) => x.toLowerCase() === name.toLowerCase());

/** Adds a rejected round to the blacklist: each idea, the incumbents named by the judges or found with a price in the research, and the critiques. */
export function addToBlacklist(list: Blacklist, ranked: readonly Ranked[]): void {
  for (const r of ranked) {
    const line = `${r.idea.name}: ${r.idea.oneLiner || r.idea.painPoint}`.slice(0, 200);
    if (!known(list.ideas, line)) list.ideas.push(line);
    const names = [...r.scores.flatMap((s) => s.incumbents ?? []), ...r.idea.alternatives.filter((a) => a.source === "web").map((a) => a.name)];
    for (const n of names) if (n.length >= 3 && n.length <= 40 && !known(list.incumbents, n)) list.incumbents.push(n);
    const why = (r.killReason ?? r.average.note ?? "").slice(0, 260);
    if (why && !known(list.critiques, why)) list.critiques.push(why);
  }
  list.ideas.splice(0, Math.max(0, list.ideas.length - 12));
  list.incumbents.splice(0, Math.max(0, list.incumbents.length - 24));
  list.critiques.splice(0, Math.max(0, list.critiques.length - 8));
}

/** The first blacklisted product an idea names in its own words, or null. Whole words only, so a short name does not match inside another. */
export function namesIncumbent(idea: { name: string; oneLiner: string; painPoint: string }, incumbents: readonly string[]): string | null {
  const text = ` ${[idea.name, idea.oneLiner, idea.painPoint].join(" ").toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  for (const n of incumbents) {
    const w = n.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (w.length >= 3 && text.includes(` ${w} `)) return n;
  }
  return null;
}

/** A new angle from the Planner, or null when the reply has none. */
export function parseAngle(reply: string): { angle: string; pattern: string } | null {
  const j = firstJson(reply) as Record<string, unknown> | null;
  const angle = str(j?.angle, 300);
  return angle.length >= 12 ? { angle, pattern: str(j?.pattern, 20) } : null;
}

/** The monthly income aimed at: a few hundred dollars, from a small number of paying users. */
export const GOAL_PER_MONTH = 500;
/** An idea that needs more paying users than this to reach the goal is a different kind of business, and is not what is being looked for. */
export const MAX_USERS_FOR_GOAL = 150;
/** Without a verified quote showing money, willingness to pay cannot score above this. Reasoning can carry an idea to the bar, but not beyond it. */
export const UNPROVEN_WTP_CAP = 6;

/**
 * Paying users needed to earn the goal each month at a price like "$9/month" or "$99 a year". Null when no monthly or yearly price can be read
 * (a one-off price says nothing about how many customers there will be each month).
 */
export function usersForGoal(pricing: string, goal = GOAL_PER_MONTH): number | null {
  // A one-time license: how many are sold each month to reach the goal.
  const once = /\$\s?(\d+(?:\.\d+)?)\s*(?:usd)?\s*(?:one[- ]?time|lifetime|per license|once)/i.exec(pricing);
  if (once && !MONTHLY.test(pricing) && !YEARLY.test(pricing)) return Number(once[1]) > 0 ? Math.ceil(goal / Number(once[1])) : null;
  const m = /\$\s?(\d+(?:\.\d+)?)\s*(?:usd)?\s*(?:\/|per|a|each)?\s*(month|mo\b|monthly|year|yr\b|annual|yearly)/i.exec(pricing);
  if (!m) return null;
  const amount = Number(m[1]);
  const monthly = /^(year|yr|annual|yearly)/i.test(m[2]!) ? amount / 12 : amount;
  return monthly > 0 ? Math.ceil(goal / monthly) : null;
}

/** What an idea must reach to be built: the mean of its three averages, and neither paying nor difference far behind it. */
export function clearsBar(average: Score, bar: number): boolean {
  const m = (average.feasibility + average.willingnessToPay + average.differentiation) / 3;
  return m >= bar && average.willingnessToPay >= bar - 1 && average.differentiation >= bar - 1;
}

/**
 * Ranks every idea by the judges' average of the three criteria. At most `keep` survive, and only those that clear the bar. Ties go to
 * willingness to pay, then to differentiation, then to the name, so the order never depends on how the replies arrived. An idea no judge
 * scored cannot survive.
 */
/** The words a judge's licensed-tool proposal falls back on when it names no gate of its own. */
const DEFAULT_GATE = "A free preview capped at a few rows; the full batch export unlocks only with a license key tied to the organisation or dealer ID.";

/**
 * What the judges' verdicts on how an idea earns money do to it. A subscription needs a server-side moat: when the judges say it has none
 * (or no judge assessed it) it is moved to a licensed tool with the price a judge proposed, or, with no usable proposal, it fails the bar.
 * A licensed tool has to carry a real price and a described gate. Nothing here depends on a model's tone: it reads fields.
 */
export function enforceModel(idea: Idea, scores: readonly Score[]): { idea: Idea; failure?: string } {
  if (scores.length === 0) return { idea };
  if (idea.monetizationModel === "licensed_tool") {
    const fit = pricingFits("licensed_tool", idea.pricing);
    if (!fit.ok) return { idea, failure: `Its price contradicts its model: ${fit.reason}.` };
    if (!GATE_WORDS.test(idea.valueMoat)) return { idea, failure: "A licensed tool needs an anti-sharing gate: a capped free preview and a license key tied to an organisation or dealer ID." };
    return { idea };
  }
  const assessed = scores.filter((s) => s.moat !== undefined);
  const none = assessed.filter((s) => s.moat === "none").length;
  if (assessed.length === 0) return { idea, failure: "No judge said whether it has server-side value a copied page cannot replicate, which a subscription needs." };
  if (none * 2 < assessed.length) return { idea };
  // No moat: a judge may have proposed it as a licensed tool with a one-time or yearly price.
  const proposal = scores.find((s) => s.modelVerdict === "licensed_tool" && s.licensePricing && pricingFits("licensed_tool", s.licensePricing).ok);
  if (proposal?.licensePricing) {
    return { idea: { ...idea, monetizationModel: "licensed_tool", reclassifiedFrom: "saas", pricing: proposal.licensePricing, valueMoat: GATE_WORDS.test(idea.valueMoat) ? idea.valueMoat : DEFAULT_GATE } };
  }
  return { idea, failure: "A subscription with no server-side value a copied page cannot replicate. Sell it as a licensed tool (a one-time or yearly price with an anti-sharing gate) or find a real reason to subscribe." };
}

export function rankIdeas(ideas: readonly Idea[], byJudge: readonly Map<string, Score>[], keep: number, bar = 0): Ranked[] {
  const rows = ideas.map((original) => {
    const scores = byJudge.map((m) => m.get(original.id)).filter((s): s is Score => !!s);
    const { idea, failure: modelFailure } = enforceModel(original, scores);
    const average: Score = {
      feasibility: mean(scores.map((s) => s.feasibility)),
      willingnessToPay: mean(scores.map((s) => s.willingnessToPay)),
      differentiation: mean(scores.map((s) => s.differentiation)),
      note: scores.map((s) => s.note).filter(Boolean)[0] ?? "",
    };
    // No verified quote showing money: reasoning can get an idea to the bar, but willingness to pay cannot score above the cap.
    if (scores.length > 0 && !idea.businessCase.payVerified) average.willingnessToPay = Math.min(average.willingnessToPay, UNPROVEN_WTP_CAP);
    return { idea, scores, average, modelFailure, total: average.feasibility + average.willingnessToPay + average.differentiation };
  });
  rows.sort((a, b) => b.total - a.total || b.average.willingnessToPay - a.average.willingnessToPay || b.average.differentiation - a.average.differentiation || a.idea.name.localeCompare(b.idea.name));
  let kept = 0;
  return rows.map((r, i) => {
    const passes = r.scores.length > 0 && !r.modelFailure && clearsBar(r.average, bar);
    const unpaid = !r.idea.businessCase.payVerified;
    const survived = passes && kept < keep;
    if (survived) kept++;
    const weakest = (["feasibility", "willingnessToPay", "differentiation"] as const).reduce((w, k) => (r.average[k] < r.average[w] ? k : w), "feasibility");
    const label = { feasibility: "feasibility", willingnessToPay: "willingness to pay", differentiation: "differentiation" }[weakest];
    const why = r.scores.length === 0 ? "No judge could score it." : r.modelFailure ? r.modelFailure : !passes ? `Below the bar of ${bar}; weakest on ${label} (${r.average[weakest].toFixed(1)}/10).${r.average.note ? ` ${r.average.note}` : ""}${unpaid ? ` No verified quote shows anyone paying, so willingness to pay is held at ${UNPROVEN_WTP_CAP}.` : ""}` : `Passed, but ${keep} better idea${keep === 1 ? " was" : "s were"} kept.`;
    const { modelFailure: _unused, ...shown } = r;
    void _unused;
    return { ...shown, rank: i + 1, survived, clearedBar: passes, ...(survived ? {} : { killReason: why }) };
  });
}

/** What a stage may spend. The ideas come first because a bad idea makes the rest a waste; building is secondary. */
export const DEFAULT_BUILD_BUDGET = 5;
/** The default whole-run cap: the build allowance plus a dollar for research, judging and the launch kit. */
export const DEFAULT_RUN_BUDGET = DEFAULT_BUILD_BUDGET + 1;
/** Research, judging and the launch kit always keep at least this much beside a fixed build allowance. */
export const MIN_OUTSIDE_BUILD = 1;

/**
 * With a fixed build allowance, building gets exactly that and research and judging never eat into it: what is left over is split
 * between the ideas (three quarters) and the launch kit (a quarter, at most 60 cents). Without one, the split is proportional.
 */
/** What one round of the search costs on our own runs: three rounds came to $0.28 to $0.34. Rounded up a little. */
export const ROUND_COST = 0.12;
export const MIN_AUTO_ROUNDS = 3;
export const MAX_ROUNDS = 8;

/**
 * How many rounds the search may run when --rounds is not given: as many as the discovery budget pays for at about ROUND_COST each, at least 3 and at most 8. A higher discovery cap
 * therefore buys a deeper search (the search still stops at the first round whose ideas clear the bar, and the budget's own cap stops it before it could overspend).
 */
export function autoRounds(diverge: number): number {
  if (!Number.isFinite(diverge) || diverge <= 0) return MIN_AUTO_ROUNDS;
  return Math.max(MIN_AUTO_ROUNDS, Math.min(MAX_ROUNDS, Math.floor(diverge / ROUND_COST)));
}

export function stageLimits(cap: number, buildBudget?: number): { diverge: number; build: number; launch: number } {
  if (buildBudget !== undefined && buildBudget > 0 && cap - buildBudget >= MIN_OUTSIDE_BUILD) {
    const rest = cap - buildBudget;
    const launch = Math.min(0.6, rest * 0.25);
    return { diverge: rest - launch, build: buildBudget, launch };
  }
  return { diverge: cap * 0.4, build: cap * 0.4, launch: cap * 0.2 };
}
