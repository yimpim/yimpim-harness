/**
 * The run's own usage ledger: `usage.json.sqlite` in the run folder, one row for every dollar the run spends, tagged with the stage
 * it belongs to and, for a build, the venture it was spent on.
 *
 *   discovery - finding the problem and judging the idea: the Scout, the Inventor (the Planner finding ideas), Brave Search and the
 *               viability judges. Capped by the discovery allowance.
 *   build     - turning one idea into a working site: the Editor and QA of the build, the reviewers of its code and design, and the
 *               launch-kit writer. Grouped by venture and capped per build.
 *
 * The two never mix: a build's cost is never counted as discovery and the reverse, so each can be read, and capped, alone.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export type Stage = "discovery" | "build";

export interface LedgerRow {
  id: number;
  ts: string;
  stage: Stage;
  ventureSlug: string | null;
  role: string;
  model: string | null;
  cost: number;
  tokens: number | null;
}

export interface Rollup {
  discovery: number;
  /** Build cost for each venture, by slug. */
  build: Record<string, number>;
  buildTotal: number;
  /** What each role cost inside each venture's build. */
  buildRoles: Record<string, Record<string, number>>;
  total: number;
  /** What each role cost inside each stage. */
  byRole: { discovery: Record<string, number>; build: Record<string, number> };
}

/** Which stage a budget scope belongs to, and the venture when it is a build or a launch kit: "diverge", "build:<slug>", "launch:<slug>". */
export function stageOfScope(scope: string | undefined): { stage: Stage; slug: string | null } {
  const m = /^(build|launch):(.+)$/.exec(scope ?? "");
  return m ? { stage: "build", slug: m[2]! } : { stage: "discovery", slug: null };
}

/** The name a role goes by in the ledger. The Planner, when it is finding ideas, is the Inventor. */
export function personaOf(role: string, stage: Stage): string {
  const r = role.toUpperCase();
  if (stage === "discovery" && r === "PLANNER") return "INVENTOR";
  return r;
}

export const LEDGER_FILE = "usage.json.sqlite";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS venture_usage (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT NOT NULL,
    stage         TEXT NOT NULL CHECK (stage IN ('discovery', 'build')),
    venture_slug  TEXT,
    role          TEXT NOT NULL,
    model         TEXT,
    cost          REAL NOT NULL DEFAULT 0,
    tokens        INTEGER,
    CHECK (stage = 'discovery' OR venture_slug IS NOT NULL)
  );
  CREATE INDEX IF NOT EXISTS venture_usage_stage ON venture_usage (stage, venture_slug);
`;

export class RunLedger {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(readonly file: string, opts: { readOnly?: boolean } = {}) {
    if (opts.readOnly) {
      this.db = new DatabaseSync(file, { readOnly: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(SCHEMA);
  }

  static forRun(runDir: string): RunLedger {
    return new RunLedger(path.join(runDir, LEDGER_FILE));
  }

  /** Never throws: keeping the books must not be able to stop a run. */
  record(r: { stage: Stage; slug?: string | null; role: string; model?: string | null; cost: number; tokens?: number | null; ts?: string }): void {
    if (this.closed || !(r.cost > 0)) return;
    try {
      const slug = r.stage === "build" ? r.slug ?? null : null;
      if (r.stage === "build" && !slug) return;
      this.db
        .prepare("INSERT INTO venture_usage (ts, stage, venture_slug, role, model, cost, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(r.ts ?? new Date().toISOString(), r.stage, slug, personaOf(r.role, r.stage), r.model ?? null, r.cost, r.tokens ?? null);
    } catch {
      // the next row is tried again
    }
  }

  rows(): LedgerRow[] {
    const all = this.db.prepare("SELECT id, ts, stage, venture_slug, role, model, cost, tokens FROM venture_usage ORDER BY id").all() as Record<string, unknown>[];
    return all.map((r) => ({ id: Number(r.id), ts: String(r.ts), stage: r.stage as Stage, ventureSlug: (r.venture_slug as string | null) ?? null, role: String(r.role), model: (r.model as string | null) ?? null, cost: Number(r.cost), tokens: r.tokens === null ? null : Number(r.tokens) }));
  }

  rollup(): Rollup {
    const out: Rollup = { discovery: 0, build: {}, buildRoles: {}, buildTotal: 0, total: 0, byRole: { discovery: {}, build: {} } };
    for (const r of this.rows()) {
      out.byRole[r.stage][r.role] = (out.byRole[r.stage][r.role] ?? 0) + r.cost;
      if (r.stage === "discovery") out.discovery += r.cost;
      else {
        out.build[r.ventureSlug!] = (out.build[r.ventureSlug!] ?? 0) + r.cost;
        const roles = (out.buildRoles[r.ventureSlug!] ??= {});
        roles[r.role] = (roles[r.role] ?? 0) + r.cost;
        out.buildTotal += r.cost;
      }
      out.total += r.cost;
    }
    return out;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }
}

/** Reads a finished run's ledger without touching it. Nothing when the folder has none. */
export function readRollup(runDir: string): Rollup | null {
  const file = path.join(runDir, LEDGER_FILE);
  if (!fs.existsSync(file)) return null;
  let ledger: RunLedger | undefined;
  try {
    ledger = new RunLedger(file, { readOnly: true });
    return ledger.rollup();
  } catch {
    return null;
  } finally {
    ledger?.close();
  }
}
