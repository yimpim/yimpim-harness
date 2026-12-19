/**
 * The versioned Python programs that exist on this machine (python3.12, python3.15, whatever a later year brings), found by looking at what is on PATH, not from a list of
 * versions written into the harness: a list goes out of date the first time a new Python is released.
 */
import fs from "node:fs";
import path from "node:path";

/** python3.N names on PATH, newest first. Only file names are read; nothing is run. */
export function versionedPythonNames(env: NodeJS.ProcessEnv = process.env): string[] {
  const minors = new Set<number>();
  const keys = Object.keys(env).filter((k) => k.toUpperCase() === "PATH");
  for (const key of keys) {
    for (const dir of (env[key] ?? "").split(path.delimiter)) {
      if (!dir.trim()) continue;
      let names: string[];
      try {
        names = fs.readdirSync(dir.trim());
      } catch {
        continue;
      }
      for (const name of names) {
        const m = /^python3[.](\d+)(?:[.]exe)?$/i.exec(name);
        if (m) minors.add(Number(m[1]));
      }
    }
  }
  return [...minors].sort((a, b) => b - a).map((minor) => `python3.${minor}`);
}
