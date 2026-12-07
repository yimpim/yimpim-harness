/**
 * One idea's isolated workspace: its own folder, its own git history, and its own usage file, so the cost of a build is read from
 * that file alone. The build is the normal yimpim run in a child process, stopped when it has spent its share.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { auditText } from "../securityLint.js";
import { scrubbedEnv } from "../sandboxRunTest.js";
import { usageSnapshot, type BuildUsage } from "./buildProgress.js";

const KILL_AT = 0.9;
/** How much of its share a build has used when the person is asked whether to put more in. */
const NEAR_AT = 0.75;
const POLL_MS = 3000;

export interface BuildResult {
  ok: boolean;
  /** Dollars the child spent, from its own usage file. */
  spent: number;
  exitCode: number | null;
  /** Why the build was stopped by the runner, when it was. */
  stopped?: string;
  /** What the Build Judge still found after the repairs: the build works and is kept, with these notes. */
  notes?: string[];
  /** Which of the notes the builder says it already fixed and the judge still fails unchanged: a person decides those. */
  needsEyes?: string[];
  /** The unit tests node --test ran at the end of the build. */
  tests?: { passed: number; failed: number };
  /** What the child spent on each of its roles (Editor, QA, reviewers), from its own ledger. */
  byRole?: Record<string, number>;
}

/** The harness entry the child runs: the compiled file when this is compiled code, else the source through tsx. */
export function harnessEntry(here = fileURLToPath(import.meta.url)): { args: string[] } {
  const dir = path.dirname(here);
  const built = path.join(dir, "..", "index.js");
  if (here.endsWith(".js") && fs.existsSync(built)) return { args: [built] };
  return { args: ["--import", "tsx", path.join(dir, "..", "index.ts")] };
}

/**
 * What the child has spent, from its own usage ledger. The ledger keeps its totals in a SQLite file beside the path it was given
 * (usage.json -> usage.json.sqlite); a plain JSON ledger is read too. Read-only, so the child is never blocked. Anything unreadable is 0.
 */
export function spentIn(usageFile: string): number {
  const db = usageFile.endsWith(".db") || usageFile.endsWith(".sqlite") ? usageFile : `${usageFile}.sqlite`;
  if (fs.existsSync(db)) {
    let handle: DatabaseSync | undefined;
    try {
      handle = new DatabaseSync(db, { readOnly: true });
      const row = handle.prepare("SELECT totals_json FROM usage_meta WHERE id = 1").get() as { totals_json?: string } | undefined;
      const cost = row?.totals_json ? JSON.parse(row.totals_json)?.cost : undefined;
      if (typeof cost === "number" && Number.isFinite(cost)) return cost;
    } catch {
      // fall through to the JSON file
    } finally {
      try {
        handle?.close();
      } catch {
        // already closed
      }
    }
  }
  try {
    const cost = JSON.parse(fs.readFileSync(usageFile, "utf8"))?.totals?.cost;
    return typeof cost === "number" && Number.isFinite(cost) ? cost : 0;
  } catch {
    return 0;
  }
}

/** What the child spent on each role, from the same ledger. Empty when it cannot be read. */
export function spentByRole(usageFile: string): Record<string, number> {
  const db = usageFile.endsWith(".db") || usageFile.endsWith(".sqlite") ? usageFile : `${usageFile}.sqlite`;
  const out: Record<string, number> = {};
  if (!fs.existsSync(db)) return out;
  let handle: DatabaseSync | undefined;
  try {
    handle = new DatabaseSync(db, { readOnly: true });
    for (const r of handle.prepare("SELECT key, cost FROM usage_buckets WHERE kind = 'agent'").all() as { key: string; cost: number }[]) if (r.cost > 0) out[r.key] = r.cost;
  } catch {
    // unreadable: no breakdown
  } finally {
    try {
      handle?.close();
    } catch {
      // already closed
    }
  }
  return out;
}

/** The child's environment: no keys but the one the harness itself needs, and nothing shared with the person's own history or approvals. */
export function childEnv(dir: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = scrubbedEnv(source);
  delete env.YIMPIM_AGENT_CONTEXT;
  if (source.OPENROUTER_API_KEY) env.OPENROUTER_API_KEY = source.OPENROUTER_API_KEY;
  env.YIMPIM_USAGE_FILE = path.join(dir, ".venture", "usage.json");
  env.YIMPIM_HISTORY_DB = path.join(dir, ".venture", "history.db");
  env.YIMPIM_APPROVALS_FILE = path.join(dir, ".venture", "approvals.json");
  return env;
}

const git = (dir: string, ...args: string[]): void => {
  spawnSync("git", args, { cwd: dir, stdio: "ignore", windowsHide: true });
};

/** The workspace: a folder with a brief, its own git history, and the state folder kept out of it. */
export function prepareWorkspace(dir: string, brief: string, look?: { files: Record<string, string>; brief: string }): void {
  fs.mkdirSync(path.join(dir, ".venture"), { recursive: true });
  fs.writeFileSync(path.join(dir, "BRIEF.md"), brief + (look?.brief ?? ""));
  if (look) {
    // The pinned look goes where the design step reads it (design-system/), and its brief line where the builder reads first.
    const root = path.resolve(dir, "design-system");
    for (const [rel, data] of Object.entries(look.files)) {
      const target = path.resolve(root, rel);
      if (!target.startsWith(root + path.sep)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
    fs.writeFileSync(path.join(root, "BRIEF.md"), look.brief.trim() + "\n");
  }
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n.env\n.env.*\n!.env.example\n.venture/\n");
  git(dir, "init", "-q");
  git(dir, "-c", "user.name=venture", "-c", "user.email=venture@localhost", "add", "-A");
  git(dir, "-c", "user.name=venture", "-c", "user.email=venture@localhost", "commit", "-q", "-m", "brief");
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
}

/** Runs the harness in the workspace until it finishes, spends 90% of its share, or `shouldStop` says the whole run must. */
export function buildPrototype(o: {
  dir: string;
  task: string;
  limitUsd: number;
  shouldStop: (spentHere: number) => string | undefined;
  onLine?: (line: string) => void;
  /** The build's own events, one at a time as it prints them. Given, the build is run with `--json`: its events come here and its text still comes to `onLine`. */
  onEvent?: (event: Record<string, unknown>) => void;
  /** What the build has used so far, every time the usage is looked at while it runs (and once more when it ends). */
  onUsage?: (usage: BuildUsage) => void;
  /** Money added to `limitUsd` while the build runs (a person put more in). Read every time the limit is checked. */
  extra?: () => number;
  /** Told once, when the build has used three quarters of its limit, and again if the limit is raised and three quarters of the new one is reached. Must not block. */
  onNearLimit?: (u: { spent: number; limit: number }) => void;
  entry?: { args: string[] };
  env?: NodeJS.ProcessEnv;
  pollMs?: number;
}): Promise<BuildResult> {
  const usageFile = path.join(o.dir, ".venture", "usage.json");
  const entry = o.entry ?? harnessEntry();
  // A repair or a resumed build runs in the same folder, whose usage file keeps adding up. What a pass spent is what the file gained since the pass began: measured against what
  // was already there, so one pass is never charged for another, and its own limit is kept against its own spending.
  const before = { cost: spentIn(usageFile), byRole: spentByRole(usageFile), snap: usageSnapshot(usageFile) };
  const gained = (snap: BuildUsage): BuildUsage => ({
    cost: Math.max(0, snap.cost - before.snap.cost),
    tokens: Math.max(0, snap.tokens - before.snap.tokens),
    byAgent: Object.fromEntries(Object.entries(snap.byAgent).map(([k, v]) => [k, { cost: Math.max(0, v.cost - (before.snap.byAgent[k]?.cost ?? 0)), tokens: Math.max(0, v.tokens - (before.snap.byAgent[k]?.tokens ?? 0)) }])),
  });
  const spentNow = (): number => Math.max(0, spentIn(usageFile) - before.cost);
  const byRoleNow = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(spentByRole(usageFile))) if (v - (before.byRole[k] ?? 0) > 1e-9) out[k] = v - (before.byRole[k] ?? 0);
    return out;
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--max-old-space-size=1536", ...entry.args, "run", "--repo", o.dir, "--yes", ...(o.onEvent ? ["--json"] : []), "--set", "interaction.autonomous=true", "--set", "limits.repairPlannerUsesRepairModel=true", "--task", o.task], {
      cwd: o.dir,
      env: o.env ?? childEnv(o.dir),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let stopped: string | undefined;
    let buffer = "";
    const feed = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const l of lines) {
        // an event line (only printed under --json) is the build's own event, not text for the log
        if (l.startsWith('{"v":')) {
          try {
            o.onEvent?.(JSON.parse(l) as Record<string, unknown>);
            continue;
          } catch {
            // not an event after all: it is text
          }
        }
        o.onLine?.(l);
      }
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    let warnedAt = -1;
    const timer = setInterval(() => {
      const limit = o.limitUsd + Math.max(0, o.extra?.() ?? 0);
      let spent: number;
      if (o.onUsage) {
        const snap = gained(usageSnapshot(usageFile));
        spent = snap.cost;
        o.onUsage(snap);
      } else spent = spentNow();
      if (o.onNearLimit && spent >= limit * NEAR_AT && warnedAt !== limit) {
        warnedAt = limit;
        try {
          o.onNearLimit({ spent, limit });
        } catch {
          // a question that cannot be asked is no reason to stop the build
        }
      }
      const why = spent >= limit * KILL_AT ? `its $${limit.toFixed(2)} share was nearly used ($${spent.toFixed(2)})` : o.shouldStop(spent);
      if (why && !stopped) {
        stopped = why;
        killTree(child.pid);
      }
    }, o.pollMs ?? POLL_MS);
    child.on("close", (code) => {
      clearInterval(timer);
      if (buffer) o.onLine?.(buffer);
      o.onUsage?.(gained(usageSnapshot(usageFile)));
      resolve({ ok: code === 0 && !stopped, spent: spentNow(), exitCode: code, byRole: byRoleNow(), ...(stopped ? { stopped } : {}) });
    });
    child.on("error", () => {
      clearInterval(timer);
      resolve({ ok: false, spent: spentNow(), exitCode: null, stopped: "the harness could not be started" });
    });
  });
}

const TEXT = /\.(js|jsx|ts|tsx|mjs|cjs|html?|css|json|md|txt|svg|env|ya?ml)$/i;

export interface SweepResult {
  removed: string[];
  findings: { file: string; id: string }[];
  previews: string[];
}

/**
 * After a build: a real .env is taken out of the workspace, every text file is checked for a key, and the ways to look at the result are found.
 * Files are never rewritten here, so a prototype is not damaged; a finding is reported for the person to fix.
 */
export function sweepWorkspace(dir: string): SweepResult {
  const out: SweepResult = { removed: [], findings: [], previews: [] };
  const walk = (d: string, depth: number): void => {
    if (depth > 6) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git" || e.name === ".venture") continue;
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).split(path.sep).join("/");
      if (e.isDirectory()) walk(full, depth + 1);
      else if (/^\.env(\..+)?$/i.test(e.name) && !/\.(example|sample|template)$/i.test(e.name)) {
        try {
          fs.rmSync(full);
          out.removed.push(rel);
        } catch {
          // left in place; reported by the finding below
        }
      } else if (TEXT.test(e.name)) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > 400_000) continue;
          for (const hit of auditText(rel, fs.readFileSync(full, "utf8"))) if (hit.id.startsWith("secret-") || hit.id === "db-url-password") out.findings.push({ file: rel, id: hit.id });
        } catch {
          // unreadable: nothing to say about it
        }
      }
    }
  };
  walk(dir, 0);
  const pkg = path.join(dir, "package.json");
  try {
    const scripts = JSON.parse(fs.readFileSync(pkg, "utf8"))?.scripts ?? {};
    for (const name of ["dev", "start", "preview"]) if (scripts[name]) out.previews.push(`cd "${dir}" && npm run ${name}`);
  } catch {
    // no package.json: a plain page
  }
  if (fs.existsSync(path.join(dir, "index.html"))) out.previews.push(`Open "${path.join(dir, "index.html")}" in a browser`);
  return out;
}
