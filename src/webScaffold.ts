/**
 * Two facts a first scaffold needs and would otherwise get wrong: the library versions already checked against the registries
 * (written to YIMPIM.md), and, for a web page, an icon link so the browser does not request a favicon that does not exist yet
 * (Chromium logs that 404 as a console error, which the runtime gate blocks on).
 */
import fs from "node:fs";
import path from "node:path";

const PINNED_HEADING = "Pre-verified libraries (use exactly these versions):";

/** The pinned `ecosystem:name version` lines from YIMPIM.md, as a Planner prompt section; "" when there are none. */
export function pinnedLibrariesSection(contextText: string | undefined): string {
  if (!contextText) return "";
  const lines = contextText.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === PINNED_HEADING);
  if (at < 0) return "";
  const pins: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!/^\s*- \S/.test(line)) break;
    pins.push(line.trim());
  }
  if (pins.length === 0) return "";
  return `\n\nPre-verified libraries from YIMPIM.md. Use exactly these versions in manifests (no ^ or ~ ranges, no older versions from memory):\n${pins.join("\n")}`;
}

const WEB_WORDS = /\b(vite|index\.html|web ?app|web ?site|landing page|web ?page)\b/i;
const WEB_DEPENDENCIES = ["vite", "react-dom", "next", "astro", "svelte", "vue"];

/** A browser project: the files say so, or (for an empty folder) the request does. */
export function isWebProject(repoRoot: string, request: string): boolean {
  if (["index.html", "vite.config.ts", "vite.config.js", "vite.config.mjs"].some((f) => fs.existsSync(path.join(repoRoot, f)))) return true;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (WEB_DEPENDENCIES.some((d) => d in deps)) return true;
  } catch {
    // no manifest yet
  }
  return WEB_WORDS.test(request);
}

/** What the Planner and the Editor are told while a web project's index.html has no icon link yet; "" otherwise. */
export function faviconNote(repoRoot: string, request: string): string {
  if (!isWebProject(repoRoot, request)) return "";
  try {
    if (/rel=["'](?:shortcut )?icon["']/i.test(fs.readFileSync(path.join(repoRoot, "index.html"), "utf8"))) return "";
  } catch {
    // not created yet
  }
  return `\n\nWeb scaffold rule: when you create or edit index.html and there is no real favicon yet, include <link rel="icon" href="data:," /> in its <head>, so the browser does not request a missing /favicon.ico (that 404 fails the runtime check).`;
}
