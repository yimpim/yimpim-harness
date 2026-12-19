/**
 * `python3` on Windows, `python` on a machine that only has `python3`, `pip3` against `pip`: the same program under the other name. When the name an agent used is not on PATH but its
 * twin is (and, for Python, really is Python 3), the twin is run instead and nobody is asked to install anything.
 */
import { execFileSync, execSync } from "node:child_process";
import { versionSatisfies } from "./interpreterMismatch.js";
import { versionedPythonNames } from "./pythonNames.js";

const TWIN: Record<string, string> = { python3: "python", python: "python3", pip3: "pip", pip: "pip3" };

type Resolve = (name: string) => string | undefined;
type Version = (bin: string) => string | undefined;

const defaultVersion: Version = (bin) => {
  try {
    // a .cmd or .bat shim (a version manager's) cannot be started directly on Windows; it goes through the command interpreter
    if (process.platform === "win32" && /[.](cmd|bat)$/i.test(bin)) {
      return execSync(`"${bin}" --version`, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000, windowsHide: true });
    }
    return execFileSync(bin, ["--version"], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000, windowsHide: true });
  } catch {
    return undefined;
  }
};

/** `python3.N` stands for N, `python3` for 3: the version a name like that stands for, as a MINIMUM (a project's requires-python is a lower bound, not an exact pick). */
export function minimumPython(name: string): string | undefined {
  return /^python(\d+(?:\.\d+)?)$/i.exec(name.toLowerCase().replace(/\.(exe|cmd|bat)$/, ""))?.[1];
}

/**
 * Any Python on the machine whose version is at least `min` (a version a project asked for as a lower bound): the one named python (the only name on Windows), python3, the py
 * launcher, or a versioned program found on PATH (python3.N, newest first, whatever versions exist when this runs). `extra` are those versioned names.
 */
export function satisfyingPython(min: string, resolve: Resolve, version: Version = defaultVersion, extra: string[] = versionedPythonNames()): { bin: string; name: string; version: string } | undefined {
  for (const name of ["python", "python3", "py", ...extra]) {
    const bin = resolve(name);
    if (!bin) continue;
    const found = /^Python\s+(\d+(?:\.\d+)+)/i.exec((version(bin) ?? "").trim())?.[1];
    if (found && versionSatisfies(found, `>=${min}`)) return { bin, name, version: found };
  }
  return undefined;
}

/**
 * The program to run instead of `name` (a bare program name), if it has a working twin; undefined when it has none or the twin is not Python 3. A versioned name
 * (python3.11) is a minimum: any Python at or above it will do, so it is not asked of a person to install that exact one.
 */
export function twinOf(name: string, resolve: Resolve, version: Version = defaultVersion): { bin: string; name: string; version?: string } | undefined {
  const min = minimumPython(name);
  if (min) return satisfyingPython(min, resolve, version);
  const twin = TWIN[name.toLowerCase().replace(/\.(exe|cmd|bat)$/, "")];
  if (!twin) return undefined;
  const bin = resolve(twin);
  if (!bin) return undefined;
  // a Python must be Python 3 (not Python 2, and not the Windows Store stub that prints nothing); pip reports which Python it belongs to
  const out = version(bin) ?? "";
  if (twin.startsWith("python") && !/^Python\s+3\./i.test(out.trim())) return undefined;
  if (twin.startsWith("pip") && !/\(python 3\./i.test(out)) return undefined;
  return { bin, name: twin };
}
