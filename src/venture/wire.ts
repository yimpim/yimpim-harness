/**
 * The venture run's feed (events.jsonl) as wire events: `venture.<type>` with exactly the fields the wire contract names, each checked,
 * and nothing else. A path, a prompt, a quote or any other field a feed line might carry is dropped here, so what leaves the machine
 * is the structured progress of the run and nothing the model or the disk added to it.
 */
import fs from "node:fs";
import path from "node:path";
import type { FeedEvent } from "./feed.js";
import { BOARD_FILE } from "./board.js";
import { readCandidates } from "./candidates.js";
import { ideaReportOf } from "./ideaReport.js";
import { FLOOR_KINDS, MAX_FLOOR_EVENT_BYTES } from "./floorStream.js";

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ROLES = new Set(["scout", "inventor", "judge", "builder", "launch_writer"]);
const STAGES = new Set(["discovery", "build", "launch", "done"]);

export const MAX_HANDOFF_BYTES = 10 * 1024 * 1024;

const num = (v: unknown, max = 1_000_000): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v * 1_000_000) / 1_000_000 : null);
const slug = (v: unknown): string | null => (typeof v === "string" && SLUG.test(v) ? v : null);
const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);
const texts = (v: unknown, n: number, max: number): string[] => (Array.isArray(v) ? v.map((x) => text(x, max)).filter((x): x is string => !!x).slice(0, n) : []);

/** The Inventor's report as the phone gets it: only text, each field and list cut to a size, nothing else carried over. */
function reportOf(r: unknown): Record<string, unknown> | undefined {
  if (!r || typeof r !== "object") return undefined;
  const o = r as Record<string, unknown>;
  const one = (k: string, max = 500): string => text(o[k], max) ?? "";
  return { pricing: one("pricing", 300), mvp: one("mvp", 600), demo: one("demo", 400), moat: one("moat", 400), buyer: one("buyer", 300), adjacent: one("adjacent"), scenario: one("scenario", 700), reach: one("reach", 400), economics: one("economics", 500), risks: one("risks", 400), firstTest: one("firstTest", 400), grounding: one("grounding", 120), quotes: texts(o.quotes, 3, 300), alternatives: texts(o.alternatives, 5, 240), costs: texts(o.costs, 6, 160), notes: texts(o.notes, 3, 300), domains: texts(o.domains, 6, 60) };
}

export interface WireEvent {
  kind: string;
  payload: Record<string, unknown>;
}

/** One feed line as a wire event, or null when it is not one the wire carries or a field is not usable. */
export function toWire(runId: string, e: FeedEvent): WireEvent | null {
  if (!RUN_ID.test(runId)) return null;
  const base = { runId };
  switch (e.type) {
    case "run_started": {
      const budget = num(e.budget);
      if (budget === null || (e.mode !== "discovery" && e.mode !== "build")) return null;
      const buildBudget = e.buildBudget === undefined ? null : num(e.buildBudget);
      return { kind: "venture.run_started", payload: { ...base, budget, ...(buildBudget !== null ? { buildBudget } : {}), mode: e.mode } };
    }
    case "stage":
      return STAGES.has(e.stage) ? { kind: "venture.stage", payload: { ...base, stage: e.stage } } : null;
    case "role": {
      const idea = e.idea === undefined ? undefined : slug(e.idea);
      if (!ROLES.has(e.role) || (e.state !== "start" && e.state !== "end") || idea === null) return null;
      return { kind: "venture.role", payload: { ...base, role: e.role, state: e.state, ...(idea ? { idea } : {}) } };
    }
    case "judge_scored": {
      const [f, w, d, idea, judge] = [num(e.feasibility, 10), num(e.willingnessToPay, 10), num(e.differentiation, 10), slug(e.idea), text(e.judge, 40)];
      const round = num(e.round, 100);
      if (f === null || w === null || d === null || !idea || !judge || round === null) return null;
      return { kind: "venture.judge_scored", payload: { ...base, round, judge, idea, feasibility: f, willingnessToPay: w, differentiation: d } };
    }
    case "idea_cleared_bar": {
      const idea = slug(e.idea);
      const name = text(e.name, 80);
      const round = num(e.round, 100);
      return idea && name && round !== null ? { kind: "venture.idea_cleared_bar", payload: { ...base, idea, name, round } } : null;
    }
    case "build_started": {
      const idea = slug(e.idea);
      const floor = num(e.floor, 99);
      const allowance = num(e.allowance);
      return idea && floor !== null && allowance !== null ? { kind: "venture.build_started", payload: { ...base, idea, floor, allowance } } : null;
    }
    case "build_finished": {
      const idea = slug(e.idea);
      const floor = num(e.floor, 99);
      const cost = num(e.cost);
      return idea && floor !== null && cost !== null && typeof e.ok === "boolean" ? { kind: "venture.build_finished", payload: { ...base, idea, floor, ok: e.ok, cost } } : null;
    }
    case "cost": {
      const discovery = num(e.discovery);
      if (discovery === null || !e.build || typeof e.build !== "object") return null;
      const build: Record<string, number> = {};
      for (const [k, v] of Object.entries(e.build).slice(0, 12)) {
        const n = num(v);
        if (SLUG.test(k) && n !== null) build[k] = n;
      }
      const roles: Record<string, number> = {};
      if (e.roles && typeof e.roles === "object") for (const [k, v] of Object.entries(e.roles)) if (ROLES.has(k) && num(v) !== null) roles[k] = num(v)!;
      const bySlug = (m: unknown, max: number): Record<string, number> => {
        const out: Record<string, number> = {};
        if (m && typeof m === "object") for (const [k, v] of Object.entries(m).slice(0, 12)) if (SLUG.test(k) && num(v, max) !== null) out[k] = num(v, max)!;
        return out;
      };
      const buildTokens = bySlug(e.buildTokens, 1_000_000_000);
      const buildQa = bySlug(e.buildQa, 1_000_000);
      const buildPlan = bySlug(e.buildPlan, 1_000_000);
      return { kind: "venture.cost", payload: { ...base, discovery, build, ...(Object.keys(roles).length ? { roles } : {}), ...(Object.keys(buildTokens).length ? { buildTokens } : {}), ...(Object.keys(buildQa).length ? { buildQa } : {}), ...(Object.keys(buildPlan).length ? { buildPlan } : {}) } };
    }
    case "build_phase": {
      const idea = slug(e.idea);
      return idea && (e.phase === "plan" || e.phase === "code" || e.phase === "qa" || e.phase === "repair" || e.phase === "recheck") ? { kind: "venture.build_phase", payload: { ...base, idea, phase: e.phase, ...(num(e.pass, 9) !== null ? { pass: num(e.pass, 9)! } : {}) } } : null;
    }
    case "artifact": {
      const idea = slug(e.idea);
      const file = typeof e.path === "string" && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){0,2}$/.test(e.path) && !e.path.includes("..") ? e.path : null;
      const bytes = num(e.bytes, 100_000_000);
      return idea && file && bytes !== null && (e.role === "planner" || e.role === "builder" || e.role === "qa" || e.role === "launch") ? { kind: "venture.artifact", payload: { ...base, idea, role: e.role, path: file, bytes } } : null;
    }
    case "floor_event": {
      const idea = slug(e.idea);
      if (!idea || typeof e.kind !== "string" || !FLOOR_KINDS.has(e.kind) || !e.payload || typeof e.payload !== "object" || Array.isArray(e.payload)) return null;
      let size = 0;
      try {
        size = JSON.stringify(e.payload).length;
      } catch {
        return null;
      }
      return size <= MAX_FLOOR_EVENT_BYTES ? { kind: "venture.floor_event", payload: { ...base, idea, event: { kind: e.kind, payload: e.payload } } } : null;
    }
    case "build_judged": {
      const idea = slug(e.idea);
      const issues = num(e.issues, 1000);
      const found = Array.isArray(e.found) ? e.found.map((f) => text(f, 320)).filter((f): f is string => !!f).slice(0, 6) : [];
      return idea && typeof e.ok === "boolean" && issues !== null ? { kind: "venture.build_judged", payload: { ...base, idea, ok: e.ok, issues, ...(found.length ? { found } : {}), ...(e.needsEyes === true ? { needsEyes: true } : {}) } } : null;
    }
    case "funnel": {
      const round = num(e.round, 100);
      const bar = num(e.bar, 10);
      const posts = num(e.posts, 100_000);
      const proposed = num(e.proposed, 1000);
      if (round === null || bar === null || posts === null || proposed === null || !Array.isArray(e.ideas)) return null;
      const ideas = [];
      for (const i of e.ideas.slice(0, 12)) {
        const idea = slug(i?.idea);
        const name = text(i?.name, 80);
        const [f, w, d, mean] = [num(i?.feasibility, 10), num(i?.willingnessToPay, 10), num(i?.differentiation, 10), num(i?.mean, 10)];
        if (!idea || !name || f === null || w === null || d === null || mean === null || typeof i?.survived !== "boolean") continue;
        ideas.push({ idea, name, oneLiner: text(i.oneLiner, 240) ?? "", audience: text(i.audience, 160) ?? "", pain: text(i.pain, 240) ?? "", model: i.model === "licensed_tool" ? "licensed_tool" : "saas", feasibility: f, willingnessToPay: w, differentiation: d, mean, survived: i.survived, reason: text(i.reason, 320) ?? "", ...(i.survived && reportOf(i.report) ? { report: reportOf(i.report) } : {}) });
      }
      return { kind: "venture.funnel", payload: { ...base, round, bar, posts, proposed, ideas } };
    }
    case "activity": {
      const role = typeof e.role === "string" && ROLES.has(e.role) ? e.role : null;
      const line = text(e.text, 200);
      const idea = e.idea === undefined ? undefined : slug(e.idea);
      return role && line && idea !== null ? { kind: "venture.activity", payload: { ...base, role, text: line, ...(idea ? { idea } : {}) } } : null;
    }
    case "handoff_ready": {
      const idea = slug(e.idea);
      const bytes = num(e.bytes, MAX_HANDOFF_BYTES * 4);
      return idea && bytes !== null ? { kind: "venture.handoff_ready", payload: { ...base, idea, bytes } } : null;
    }
    default:
      return null;
  }
}

/**
 * The hand-off page a phone asked for, or why it cannot be had. Only a run this terminal is itself running, and a build folder inside
 * it, can be named; the path is built from two checked names and the file must be the hand-off page itself, small enough to send.
 */
/** A board written before the Inventor's report was part of it: the report is read from the run's saved candidates and added, so an older build shows it too. Anything unreadable leaves the board as it was. */
function withReport(text: string, runDir: string, slug: string): string {
  try {
    const board = JSON.parse(text) as Record<string, unknown>;
    // only a real board (it names its idea) is added to
    if (board.report || board.idea !== slug) return text;
    const cand = readCandidates(runDir)?.candidates.find((c) => c.slug === slug);
    if (!cand) return text;
    return JSON.stringify({ ...board, report: ideaReportOf(cand.idea) });
  } catch {
    return text;
  }
}

export function readHandoff(outDir: string, knownRuns: ReadonlySet<string>, runId: string, idea: string): { board: string } | { reason: string } {
  if (!RUN_ID.test(runId) || !knownRuns.has(runId)) return { reason: "That is not a run this terminal is running." };
  if (!SLUG.test(idea)) return { reason: "That is not the name of a build." };
  const root = path.resolve(outDir);
  const file = path.resolve(root, runId, idea, BOARD_FILE);
  if (!file.startsWith(root + path.sep)) return { reason: "That is not the name of a build." };
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { reason: "No hand-off board has been written for that build." };
    if (stat.size > MAX_HANDOFF_BYTES) return { reason: `The hand-off board is ${(stat.size / 1024 / 1024).toFixed(1)} MB, more than can be sent.` };
    const text = fs.readFileSync(file, "utf8");
    return { board: withReport(text, path.resolve(root, runId), idea) };
  } catch {
    return { reason: "No hand-off board has been written for that build." };
  }
}
