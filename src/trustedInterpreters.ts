/**
 * A virtual environment the agent makes in the project (`python -m venv .venv-verify`) holds a copy of the interpreter. That copy is a compiled program inside the project, which
 * the command policy asks about every time, and a build that installs and tests through it asks again at every step. The harness saw the environment being made by a command that
 * was approved, so it remembers the interpreter's SHA-256 from that moment: the same file, unchanged, is trusted for the rest of the run like the Python it came from. A file
 * that differs (replaced, rebuilt, tampered with) is not, and is asked about like any other compiled program.
 *
 * The same record answers "did this run make that folder": a reviewer is told so when a command deletes a folder the run itself created.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const isPython = (exe: string): boolean => /^py(thon[\d.]*)?$/i.test(exe);
const base = (arg0: string): string => (arg0.split(/[\/]/).pop() ?? arg0).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");

/** The folder a command creates as a virtual environment: python -m venv DIR, virtualenv DIR, uv venv [DIR] (the last defaults to .venv). Absolute, or undefined. */
export function venvCreationDir(argv: string[], cwd: string): string | undefined {
  const exe = base(argv[0] ?? "");
  const rest = argv.slice(1);
  const lastPositional = (args: string[]): string | undefined => {
    const positional = args.filter((a) => !a.startsWith("-"));
    return positional[positional.length - 1];
  };
  let dir: string | undefined;
  if (isPython(exe) && rest[0] === "-m" && rest[1] === "venv") dir = lastPositional(rest.slice(2));
  else if (exe === "virtualenv") dir = lastPositional(rest);
  else if (exe === "uv" && rest[0] === "venv") dir = lastPositional(rest.slice(1)) ?? ".venv";
  return dir ? path.resolve(cwd, dir) : undefined;
}

/** The interpreter inside an environment folder, if there is one. */
export function interpreterIn(dir: string): string | undefined {
  for (const rel of [path.join("Scripts", "python.exe"), path.join("bin", "python"), path.join("bin", "python3")]) {
    const abs = path.join(dir, rel);
    try {
      if (fs.statSync(abs).isFile()) return abs;
    } catch {
      /* not here */
    }
  }
  return undefined;
}

function sha256(file: string): string | undefined {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return undefined;
  }
}

const key = (abs: string): string => path.resolve(abs).toLowerCase();

export class TrustedInterpreters {
  private readonly hashes = new Map<string, string>();
  private readonly folders = new Map<string, string>();

  /** Remember the interpreter of an environment a command has just made. Returns whether there was one to remember. */
  recordVenv(dir: string): boolean {
    this.folders.set(key(dir), path.resolve(dir));
    const exe = interpreterIn(dir);
    const hash = exe ? sha256(exe) : undefined;
    if (!exe || !hash) return false;
    this.hashes.set(key(exe), hash);
    return true;
  }

  /** True only for an interpreter recorded at creation whose bytes are still exactly what they were. */
  trusts(abs: string): boolean {
    const was = this.hashes.get(key(abs));
    return was !== undefined && sha256(abs) === was;
  }

  /** True for a folder (or something inside it) that a command of this run created. */
  madeByThisRun(abs: string): boolean {
    const k = key(abs);
    return [...this.folders.keys()].some((f) => k === f || k.startsWith(f + path.sep));
  }

  /** The repo-relative folders this run made, for telling a reviewer. */
  foldersRelativeTo(root: string): string[] {
    return [...this.folders.values()].map((f) => path.relative(path.resolve(root), f).replace(/\\/g, "/")).filter((r) => r && !r.startsWith(".."));
  }
}
