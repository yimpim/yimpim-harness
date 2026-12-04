/**
 * What a build that is still running can say about itself, without waiting for it to end: how much it has used so far, which part of the work it is in, and which of
 * the files that tell the story of the build exist yet. The build is a child harness with a usage database and a log of its own; these read them as they are.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface BuildUsage {
  /** Dollars spent so far by the build. */
  cost: number;
  /** Tokens used so far. */
  tokens: number;
  /** What each agent has used so far, by the name it is known by in the build's usage. */
  byAgent: Record<string, { cost: number; tokens: number }>;
}

const EMPTY: BuildUsage = { cost: 0, tokens: 0, byAgent: {} };

/** The build's usage database as it stands, or nothing yet. Never throws: a build that has not started its ledger has used nothing. */
export function usageSnapshot(usageFile: string): BuildUsage {
  const db = usageFile.endsWith(".db") || usageFile.endsWith(".sqlite") ? usageFile : `${usageFile}.sqlite`;
  if (!fs.existsSync(db)) return { ...EMPTY, byAgent: {} };
  let handle: DatabaseSync | undefined;
  try {
    handle = new DatabaseSync(db, { readOnly: true });
    const meta = handle.prepare("SELECT totals_json FROM usage_meta WHERE id = 1").get() as { totals_json?: string } | undefined;
    const totals = meta?.totals_json ? (JSON.parse(meta.totals_json) as { cost?: number; total?: number }) : {};
    const byAgent: BuildUsage["byAgent"] = {};
    for (const r of handle.prepare("SELECT key, total, cost FROM usage_buckets WHERE kind = 'agent'").all() as { key: string; total: number; cost: number }[]) {
      byAgent[r.key] = { cost: Number.isFinite(r.cost) ? r.cost : 0, tokens: Number.isFinite(r.total) ? r.total : 0 };
    }
    return {
      cost: typeof totals.cost === "number" && Number.isFinite(totals.cost) ? totals.cost : 0,
      tokens: typeof totals.total === "number" && Number.isFinite(totals.total) ? totals.total : 0,
      byAgent,
    };
  } catch {
    return { ...EMPTY, byAgent: {} };
  } finally {
    try {
      handle?.close();
    } catch {
      // already closed
    }
  }
}

/** What the checking part of a build has spent (QA and the verifier), apart from the writing. */
export function qaCost(u: BuildUsage): number {
  return Object.entries(u.byAgent).reduce((n, [agent, v]) => (/^(QA|VERIFIER)/i.test(agent) ? n + v.cost : n), 0);
}

export type BuildPhase = "plan" | "code" | "qa";

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/**
 * Which part of the work a line of the build's output says it is in: writing code (the Editor, Repair, the Designer) or checking it (the verifier and QA).
 * Lines carry both the progress frames of a call in flight and the worker's own lines, so the last mention on a line is the one that counts. Nothing when the
 * line says neither.
 */
export function phaseOfLine(line: string): BuildPhase | null {
  const text = line.replace(ANSI, "");
  let found: { at: number; phase: BuildPhase } | null = null;
  const note = (re: RegExp, phase: BuildPhase): void => {
    for (const m of text.matchAll(re)) if (!found || m.index! >= found.at) found = { at: m.index!, phase };
  };
  note(/\[(?:EDITOR|REPAIR|REPAIR_PLANNER|DESIGNER|PLANNER|TESTABILITY_PLANNER|SETUP)\]/g, "code");
  note(/\((?:EDITOR|REPAIR|DESIGNER)\)/g, "code");
  note(/\[(?:VERIFIER|QA)(?: [A-Z]+)?\]/g, "qa");
  note(/\((?:VERIFIER|QA)\)/g, "qa");
  return found ? (found as { phase: BuildPhase }).phase : null;
}

/** The files of a build worth showing on a desk: the brief and the notes the Editor works from and keeps, and what QA wrote. Fixed, so nothing else is ever listed. */
export const BUILD_FILES: { path: string; role: "planner" | "builder" | "qa" | "launch" }[] = [
  { path: "BUILD_SPEC.md", role: "planner" },
  { path: "BRIEF.md", role: "builder" },
  { path: "design-system/MASTER.md", role: "builder" },
  { path: "PROGRESS.md", role: "builder" },
  { path: "YIMPIM.md", role: "builder" },
  { path: "QA_REVIEW.md", role: "qa" },
  { path: "LAUNCH_KIT.md", role: "launch" },
];

export interface BuildArtifact {
  path: string;
  role: "planner" | "builder" | "qa" | "launch";
  bytes: number;
}

/** Which of those files exist in a build folder now, and how big they are. */
export function listArtifacts(dir: string): BuildArtifact[] {
  const out: BuildArtifact[] = [];
  for (const f of BUILD_FILES) {
    try {
      const st = fs.statSync(path.join(dir, f.path));
      if (st.isFile()) out.push({ path: f.path, role: f.role, bytes: st.size });
    } catch {
      // not written yet
    }
  }
  return out;
}
