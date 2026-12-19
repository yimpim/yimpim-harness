/**
 * `python3` on Windows, `python` on a machine that only has `python3`, `pip3` against `pip`: the same program under the other name. When the name an agent used is not on PATH but its
 * twin is (and, for Python, really is Python 3), the twin is run instead and nobody is asked to install anything.
 */
import { execFileSync, execSync } from "node:child_process";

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

/** The program to run instead of `name` (a bare program name), if it has a working twin; undefined when it has none or the twin is not Python 3. */
export function twinOf(name: string, resolve: Resolve, version: Version = defaultVersion): { bin: string; name: string } | undefined {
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
