/**
 * What earlier runs found, kept across runs. Every run used to start from nothing and from the same first corner, so it re-found the same ventures again and again. This keeps
 * a ledger of every venture a run judged out, built or failed to build (`ventures-history.json` in the folder the runs live in), seeds it from the run folders that are already
 * there, and gives each new run three things to work with: where not to look again (the do-not-repeat list), a starting angle that has not been used lately, and a check that
 * marks down or rejects a pitch that repeats something already built.
 */
import fs from "node:fs";
import path from "node:path";
import { readCandidates } from "./candidates.js";
import type { Blacklist } from "./funnel.js";

export const HISTORY_FILE = "ventures-history.json";

export interface HistoryEntry {
  name: string;
  audience: string;
  /** The industry and kind of work, as one short plain tag: two ventures with the same tag are in the same corner. */
  verticalTag: string;
  problemSummary: string;
  outcome: "built" | "rejected" | "failed";
  runId: string;
  /** The idea's folder name inside its run. */
  slug: string;
  at: string;
}

export interface HistoryFile {
  version: 1;
  entries: HistoryEntry[];
  /** The angle each run started from when it was not given a topic, so the next one starts elsewhere. */
  angles: { angle: string; runId: string; at: string }[];
}

/** How many runs back "recently built" reaches. */
export const RECENT_RUNS = 5;
/** How many runs back an exact repeat of an earlier name is still caught, built or not. */
const NAME_RUNS = 10;
/** The most entries told to a prompt, newest first. */
const MAX_TOLD = 40;

const empty = (): HistoryFile => ({ version: 1, entries: [], angles: [] });

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// which corner a venture is in
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

/** Keyword groups for the corners ventures keep landing in and the ones to steer towards. The first group that matches names the corner. */
const VERTICALS: [string, RegExp][] = [
  ["construction-payroll", /wh-?347|certified payroll|prevailing wage|davis[- ]?bacon|dol payroll|payroll xml|prevail/i],
  ["septic-wastewater", /septic|wastewater|onsite sewage|drain ?field|manifest/i],
  ["backflow-plumbing", /backflow|cross[- ]connection|plumb|irrigation (test|system)/i],
  ["ag-pesticide-logs", /pesticide|spray ?log|wps\b|agricult|farm|crop|herbicide|fertili[sz]er|cedts|ag ?spray/i],
  ["food-safety-logs", /haccp|food safety|temp(erature)? ?log|health inspection|grease|kitchen|restaurant/i],
  ["refrigerant-hvac", /refrigerant|epa ?608|hvac|reflog/i],
  ["trucking-compliance", /ifta|\beld\b|dot physical|trucking|freight|cdl|driver log/i],
  ["permits-inspections", /permit|inspection|licen[cs]e|county|zoning|code enforcement/i],
  ["supplier-quotes", /supplier|vendor|quote compar|rfq|purchase order/i],
  ["inventory-reorder", /inventory|reorder|stock level|stockout|forecast/i],
  ["job-estimating", /estimat|job quot|field quot|takeoff|bid\b/i],
  ["client-intake-scheduling", /intake|schedul|appointment|booking|calendar/i],
  ["maintenance-dispatch", /maintenance|dispatch|work order|equipment|fleet/i],
  ["ecommerce-ops", /return|shopify|etsy|amazon seller|marketplace|fulfil/i],
  ["agency-scoping", /freelanc|agency|scoping|proposal|retainer/i],
  ["invoicing-billing", /invoice|billing|payment reminder|chasing|late payment/i],
  ["property-management", /landlord|tenant|rental|property manag|lease/i],
  ["healthcare-admin", /clinic|patient|dental|therapy|practice manag/i],
  ["education-tutoring", /tutor|student|lesson|classroom|teacher/i],
  ["events-crews", /event|wedding|crew|catering|venue/i],
];

/** The corner a venture is in, from what it is called and who it is for and what it solves. */
export function verticalOf(v: { name?: string; audience?: string; problem?: string; oneLiner?: string }): string {
  // the audience and the problem say the industry; the name alone can mislead, so it counts last
  for (const text of [`${v.audience ?? ""} ${v.problem ?? ""}`, `${v.oneLiner ?? ""} ${v.name ?? ""}`]) {
    for (const [tag, re] of VERTICALS) if (re.test(text)) return tag;
  }
  const words = (v.audience ?? v.name ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
  return words.slice(0, 3).join("-") || "general";
}

const STOP = new Set(["the", "and", "for", "with", "small", "local", "owners", "business", "businesses", "that", "who", "their", "from", "into", "every", "each", "which", "using", "use", "tool", "app"]);

const tokens = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3 && !STOP.has(w))
  );

const overlap = (a: string, b: string): number => {
  const x = tokens(a);
  const y = tokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / (x.size + y.size - shared);
};

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "");

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// the ledger on disk
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

export function readHistory(outDir: string): HistoryFile {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(outDir, HISTORY_FILE), "utf8")) as Partial<HistoryFile>;
    return {
      version: 1,
      entries: Array.isArray(data.entries) ? data.entries.filter((e): e is HistoryEntry => !!e && typeof e.name === "string" && typeof e.runId === "string") : [],
      angles: Array.isArray(data.angles) ? data.angles.filter((a) => !!a && typeof a.angle === "string" && typeof a.runId === "string") : [],
    };
  } catch {
    return empty();
  }
}

function writeHistory(outDir: string, history: HistoryFile): void {
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, HISTORY_FILE), JSON.stringify(history, null, 2));
  } catch {
    // a run is not stopped because its memory could not be saved
  }
}

const entryKey = (e: Pick<HistoryEntry, "runId" | "slug">): string => `${e.runId}/${e.slug}`;

/** The angle every run before rotation started from, so the runs already on disk count as having used it. */
export const LEGACY_FIRST_ANGLE = "paperwork that a specific local trade or small business must file by hand under local rules (permits, inspections, licences, county, state or provincial forms)";

/**
 * Reads the ledger, first adding any run folder that is not in it yet (from its `candidates.json`): a venture a run judged out is `rejected`, one it built is `built` (or `failed`
 * if the build did not finish), and one that cleared the bar and was never built is left out, because it was never pitched as a business. Never throws.
 */
export function loadHistory(outDir: string): HistoryFile {
  const history = readHistory(outDir);
  const have = new Set(history.entries.map((e) => e.runId));
  const haveAngle = new Set(history.angles.map((a) => a.runId));
  let changed = false;
  let dirs: fs.Dirent[] = [];
  try {
    dirs = fs.readdirSync(outDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return history;
  }
  for (const d of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
    if (have.has(d.name)) continue;
    const file = readCandidates(path.join(outDir, d.name));
    if (!file) continue;
    for (const c of file.candidates) {
      const outcome: HistoryEntry["outcome"] | null = c.built ? (c.built.ok ? "built" : "failed") : c.clearedBar ? null : "rejected";
      if (!outcome) continue;
      history.entries.push(entryOf({ name: c.name, audience: c.audience, problem: c.pain || c.oneLiner, oneLiner: c.oneLiner }, outcome, d.name, c.slug, c.built?.at ?? file.createdAt));
      changed = true;
    }
    // a run with no topic started from the one angle there was
    if (!file.topic && !haveAngle.has(d.name) && file.candidates.length > 0) {
      history.angles.push({ angle: LEGACY_FIRST_ANGLE, runId: d.name, at: file.createdAt });
      changed = true;
    }
  }
  if (changed) writeHistory(outDir, history);
  return history;
}

export function entryOf(v: { name: string; audience: string; problem: string; oneLiner?: string }, outcome: HistoryEntry["outcome"], runId: string, slug: string, at = new Date().toISOString()): HistoryEntry {
  return {
    name: v.name.slice(0, 80),
    audience: v.audience.slice(0, 160),
    verticalTag: verticalOf({ name: v.name, audience: v.audience, problem: v.problem, ...(v.oneLiner ? { oneLiner: v.oneLiner } : {}) }),
    problemSummary: v.problem.replace(/\s+/g, " ").trim().slice(0, 240),
    outcome,
    runId,
    slug,
    at,
  };
}

/** Adds ventures to the ledger, or updates the ones already there for the same run and idea (a rejected venture later built is one entry, not two). */
export function recordHistory(outDir: string, entries: readonly HistoryEntry[]): void {
  if (entries.length === 0) return;
  const history = readHistory(outDir);
  for (const e of entries) {
    const at = history.entries.findIndex((x) => entryKey(x) === entryKey(e));
    if (at >= 0) history.entries[at] = e;
    else history.entries.push(e);
  }
  writeHistory(outDir, history);
}

/** Notes the angle a run started from. */
export function recordAngle(outDir: string, angle: string, runId: string): void {
  const history = readHistory(outDir);
  if (history.angles.some((a) => a.runId === runId)) return;
  history.angles.push({ angle, runId, at: new Date().toISOString() });
  writeHistory(outDir, history);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// what a new run does with it
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

/** The run ids that are the newest `n`, newest first, by the latest thing recorded in each. */
export function recentRunIds(history: HistoryFile, n: number): string[] {
  const latest = new Map<string, string>();
  for (const e of history.entries) if ((latest.get(e.runId) ?? "") < e.at) latest.set(e.runId, e.at);
  return [...latest.entries()].sort((a, b) => b[1].localeCompare(a[1])).slice(0, n).map(([id]) => id);
}

/** Ventures a recent run built, or tried to: what a new pitch must not repeat. */
export function recentlyBuilt(history: HistoryFile, runs = RECENT_RUNS): HistoryEntry[] {
  const ids = new Set(recentRunIds(history, runs));
  return history.entries.filter((e) => ids.has(e.runId) && e.outcome !== "rejected");
}

/** The first angle of a run: one that has not been used lately, chosen from the run's own id so the choice is repeatable. */
export function pickAngle(angles: readonly string[], history: HistoryFile, seed: string): string {
  const recent = history.angles.slice(-Math.min(Math.max(1, angles.length - 1), 8)).map((a) => a.angle);
  const fresh = angles.filter((a) => !recent.includes(a));
  const pool = fresh.length > 0 ? fresh : angles;
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length]!;
}

/** Puts what earlier runs found on the do-not-repeat list: each venture, and each corner already built in. */
export function seedBlacklist(list: Blacklist, history: HistoryFile): void {
  const newest = [...history.entries].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_TOLD);
  for (const e of newest) {
    const line = `${e.name}: ${e.problemSummary}`.slice(0, 200);
    if (!list.ideas.some((x) => x.toLowerCase() === line.toLowerCase())) list.ideas.push(line);
  }
  const byTag = new Map<string, string[]>();
  for (const e of recentlyBuilt(history)) byTag.set(e.verticalTag, [...(byTag.get(e.verticalTag) ?? []), e.name]);
  for (const [tag, names] of byTag) {
    const line = `${tag.replace(/-/g, " ")} (already built: ${[...new Set(names)].slice(0, 4).join(", ")})`;
    if (!list.verticals.includes(line)) list.verticals.push(line);
  }
}

/** The recent builds as lines a prompt can show: the name and the corner. */
export function recentBuildLines(history: HistoryFile): string[] {
  return recentlyBuilt(history).map((e) => `${e.name} (${e.verticalTag.replace(/-/g, " ")}): ${e.problemSummary}`.slice(0, 220));
}

export type Novelty = { kind: "duplicate" | "vertical"; of: HistoryEntry } | null;

/**
 * Whether a pitch repeats something already done. A duplicate is the same name as any venture of the last ten runs, or the same corner and mostly the same problem as one
 * built in the last five. The same corner alone, with a different problem, is a repeat of the industry and not of the venture.
 */
export function noveltyOf(pitch: { name: string; audience: string; problem: string; oneLiner?: string }, history: HistoryFile): Novelty {
  const tag = verticalOf({ name: pitch.name, audience: pitch.audience, problem: pitch.problem, ...(pitch.oneLiner ? { oneLiner: pitch.oneLiner } : {}) });
  const wide = new Set(recentRunIds(history, NAME_RUNS));
  const named = history.entries.find((e) => wide.has(e.runId) && plain(e.name) === plain(pitch.name));
  if (named) return { kind: "duplicate", of: named };
  const built = recentlyBuilt(history);
  for (const e of built) if (e.verticalTag === tag && overlap(`${e.name} ${e.problemSummary}`, `${pitch.name} ${pitch.problem}`) >= 0.35) return { kind: "duplicate", of: e };
  const sameCorner = built.find((e) => e.verticalTag === tag);
  return sameCorner ? { kind: "vertical", of: sameCorner } : null;
}
