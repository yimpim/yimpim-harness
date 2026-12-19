/**
 * When an install fails because the machine's Python is not the version the project asks for, the mistake is the machine's, not the project's, and the fix is a different
 * Python, never a different promise in the manifest. Left alone, the agent reads "requires a different Python: 3.9.21 not in '>=3.11'" and edits `requires-python` until the
 * install passes: the build then goes green against a constraint nobody chose, and the spec is quietly broken.
 *
 * This recognises that failure (pip, poetry and uv word it differently), looks for a Python on the machine that does satisfy the project, and when there is none stops and asks the
 * person to install one and tap Retry, the same pause a missing program gets. If one is found (or installed meanwhile) the install is run again with it first on PATH. If the person
 * skips, the failure goes back to the agent marked as the machine's, with the instruction not to touch the version constraint.
 *
 * Nothing here knows what the project is for.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

import { refreshedEnv, which } from "./capabilities.js";
import { awaitPrerequisite, type AskPerson } from "./prerequisites.js";
import { versionedPythonNames } from "./pythonNames.js";

/** Put at the end of a failure that is the machine's. The code that hands failures to a repair agent looks for it and does not ask the agent to fix a manifest. */
export const ENVIRONMENT_FAILURE_MARKER = "[ENVIRONMENT — NOT A CODE DEFECT]";

export interface InterpreterMismatch {
  language: "python";
  /** What the project asks for, as it wrote it (">=3.11", "^3.11"). */
  spec: string;
  /** The version the failing interpreter reported, when the message said. */
  found?: string;
}

/** The mismatch an install's output describes, if it describes one. */
export function parseInterpreterMismatch(output: string): InterpreterMismatch | undefined {
  // pip: ERROR: Package 'x' requires a different Python: 3.9.21 not in '>=3.11'
  const pip = /requires a different Python:\s*([\d.]+)\s+not in\s+['"]([^'"]+)['"]/i.exec(output);
  if (pip) return { language: "python", found: pip[1]!, spec: pip[2]!.trim() };
  // poetry: The currently activated Python version 3.9.21 is not supported by the project (^3.11).
  const poetry = /currently activated Python version\s+([\d.]+)\s+is not supported by the project\s*\(([^)]+)\)/i.exec(output);
  if (poetry) return { language: "python", found: poetry[1]!, spec: poetry[2]!.trim() };
  // uv: No interpreter found for Python >=3.11 in managed installations or search path
  const uv = /No interpreter found for Python\s+([<>=!~^][^\s,]*(?:\s*,\s*[<>=!~^][^\s,]*)*)/i.exec(output);
  if (uv) return { language: "python", spec: uv[1]!.replace(/\s+/g, "") };
  return undefined;
}

const parts = (v: string): number[] => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Whether a version meets a Python version spec: PEP 440 (>=3.11, <3.13, ==3.11.*, ~=3.11, !=3.12.1) and the poetry forms (^3.11, ~3.11), comma-separated clauses all required. */
export function versionSatisfies(version: string, spec: string): boolean {
  const v = parts(version);
  for (const raw of spec.split(",")) {
    const clause = raw.trim();
    if (!clause) continue;
    const m = /^(~=|==|!=|>=|<=|>|<|\^|~)?\s*(\d+(?:\.\d+)*)(\.\*)?$/.exec(clause);
    if (!m) continue; // a clause that cannot be read does not block
    const op = m[1] ?? "==";
    const want = parts(m[2]!);
    const wild = m[3] !== undefined;
    const upTo = (digits: number, bump: number): number[] => [...want.slice(0, digits - 1), (want[digits - 1] ?? 0) + bump];
    let ok: boolean;
    switch (op) {
      case ">=": ok = compare(v, want) >= 0; break;
      case ">": ok = compare(v, want) > 0; break;
      case "<=": ok = compare(v, want) <= 0 || (wild && compare(v.slice(0, want.length), want) === 0); break;
      case "<": ok = compare(v, want) < 0; break;
      case "!=": ok = wild ? compare(v.slice(0, want.length), want) !== 0 : compare(v, want) !== 0; break;
      case "~=": ok = compare(v, want) >= 0 && compare(v, upTo(Math.max(1, want.length - 1), 1)) < 0; break; // >= X.Y, < X+1 (or X.Y.Z, < X.Y+1)
      case "^": ok = compare(v, want) >= 0 && compare(v, want[0]! > 0 ? [want[0]! + 1] : upTo(2, 1)) < 0; break;
      case "~": ok = compare(v, want) >= 0 && compare(v, want.length >= 2 ? upTo(2, 1) : [want[0]! + 1]) < 0; break;
      default: ok = wild ? compare(v.slice(0, want.length), want) === 0 : compare(v, want) === 0;
    }
    if (!ok) return false;
  }
  return true;
}

export interface Interpreter {
  bin: string;
  version: string;
}

export interface FoundInterpreters {
  /** The highest version that meets the spec, if any. */
  satisfying?: Interpreter;
  /** The highest version found at all, for saying what the machine has. */
  newest?: Interpreter;
}

type Run = (bin: string, args: string[], env: NodeJS.ProcessEnv) => string | undefined;
const defaultRun: Run = (bin, args, env) => {
  try {
    return execFileSync(bin, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000, windowsHide: true, env });
  } catch {
    return undefined;
  }
};

/** Every Python the machine has that can be told apart by name or by the Windows launcher, with its version. */
export function findInterpreter(spec: string, opts: { env?: NodeJS.ProcessEnv; run?: Run; platform?: NodeJS.Platform } = {}): FoundInterpreters {
  const env = opts.env ?? refreshedEnv();
  const run = opts.run ?? defaultRun;
  const platform = opts.platform ?? process.platform;
  const names = ["python", "python3", ...versionedPythonNames(env)];
  const candidates = new Map<string, string>(); // bin -> label
  for (const name of names) candidates.set(name, name);
  if (platform === "win32") {
    // the launcher lists every install it knows: "-V:3.11 *  C:\Python311\python.exe"
    for (const line of (run("py", ["-0p"], env) ?? "").split(/\r?\n/)) {
      const m = /([A-Za-z]:\\[^\r\n]*python[^\\\r\n]*\.exe)\s*$/i.exec(line.trim());
      if (m) candidates.set(m[1]!, m[1]!);
    }
  }
  const found: Interpreter[] = [];
  const seen = new Set<string>();
  for (const bin of candidates.keys()) {
    const out = run(bin, ["--version"], env);
    const m = out ? /Python\s+(\d+(?:\.\d+)+)/i.exec(out) : undefined;
    if (!m) continue;
    const real = path.isAbsolute(bin) ? bin : (which(bin, env) ?? bin);
    const key = `${m[1]}|${real.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ bin: real, version: m[1]! });
  }
  found.sort((a, b) => compare(parts(b.version), parts(a.version)));
  const satisfying = found.find((i) => versionSatisfies(i.version, spec));
  return { ...(satisfying ? { satisfying } : {}), ...(found[0] ? { newest: found[0] } : {}) };
}

/** The environment with this interpreter (and its Scripts folder, where pip lives on Windows) first on PATH. */
export function pathWithInterpreter(env: NodeJS.ProcessEnv, bin: string): NodeJS.ProcessEnv {
  const dir = path.dirname(bin);
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const first = [dir, path.join(dir, "Scripts"), path.join(dir, "bin")];
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() !== "PATH") out[k] = v;
  out[key] = [...first, env[key] ?? ""].join(path.delimiter);
  return out;
}

export interface InstallResult {
  ok: boolean;
  output: string;
}
type Install = (command: string, cwd: string, env?: NodeJS.ProcessEnv) => Promise<InstallResult>;

/** What goes back to the agent when the machine cannot meet the project's Python: it is the machine's, and the constraint is not to be edited. */
export function environmentFailure(output: string, m: InterpreterMismatch, newest?: Interpreter): string {
  const have = m.found ?? newest?.version;
  return (
    `${output}\n\n${ENVIRONMENT_FAILURE_MARKER} The install failed because this machine's Python${have ? ` is ${have}` : " does not meet the project's requirement"} and the project requires Python ${m.spec}. ` +
    `That is the machine, not the project: do NOT change requires-python or any other version constraint to make the install pass, and do not rewrite the manifest. ` +
    `Use flag_manual_step to tell the person to install Python ${m.spec} (or to start from an environment that has it), and carry on with whatever does not need the install.`
  );
}

/**
 * Wraps an install runner. A failure that is a Python version mismatch is handled here: a satisfying interpreter that already exists is used at once; otherwise the person is
 * asked to install one and tap Retry (checked afresh, with a refreshed PATH, each time); and a skip hands the failure back marked as the machine's.
 */
export function withInterpreterGuard(
  run: Install,
  deps: { ask: AskPerson; baseEnv?: () => NodeJS.ProcessEnv; find?: typeof findInterpreter },
): (command: string, cwd: string) => Promise<InstallResult> {
  const find = deps.find ?? findInterpreter;
  const base = deps.baseEnv ?? (() => process.env);
  const skipped = new Set<string>();
  return async (command, cwd) => {
    const first = await run(command, cwd);
    if (first.ok) return first;
    const mismatch = parseInterpreterMismatch(first.output);
    if (!mismatch) return first;
    if (skipped.has(mismatch.spec)) return { ok: false, output: environmentFailure(first.output, mismatch) };

    let located = find(mismatch.spec).satisfying;
    if (!located) {
      let newest: Interpreter | undefined;
      const outcome = await awaitPrerequisite(
        { kind: "program", name: `Python ${mismatch.spec}` },
        {
          ask: deps.ask,
          purpose: "installing this project's dependencies",
          check: async () => {
            const now = find(mismatch.spec, { env: refreshedEnv(base()) });
            newest = now.newest ?? newest;
            if (now.satisfying) {
              located = now.satisfying;
              return { ok: true, detail: `Python ${now.satisfying.version} found at ${now.satisfying.bin}` };
            }
            return { ok: false, detail: `the newest Python found is ${newest?.version ?? mismatch.found ?? "unknown"}, and the project needs ${mismatch.spec}` };
          },
        },
      );
      if (!outcome.available || !located) {
        skipped.add(mismatch.spec);
        return { ok: false, output: environmentFailure(first.output, mismatch, newest) };
      }
    }
    console.log(`[DEPENDENCIES] Python ${located.version} satisfies ${mismatch.spec}: running the install with ${located.bin}`);
    return run(command, cwd, pathWithInterpreter(refreshedEnv(base()), located.bin));
  };
}
