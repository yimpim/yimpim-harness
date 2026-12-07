/**
 * `yimpim venture board <run-id>/<slug> [--no-screenshot]`: writes a built idea's hand-off board again (HANDOFF_BOARD.json), from what the run saved and what the build folder holds now:
 * the whole-page pictures at desktop and mobile size, the palette and fonts, the Build Judge's checklist, the spend, and the Inventor's report. It is for a build made before those
 * were part of the board. It changes nothing but that one file, and it does not build anything or call a model.
 */
import fs from "node:fs";
import path from "node:path";
import { writeBoard, type Shots } from "./board.js";
import { parseBuildTarget, readCandidates } from "./candidates.js";
import { readRollup } from "./ledger.js";

export interface BoardCommandDeps {
  /** How pictures are taken; the real browser by default. */
  capture?: (dir: string) => Promise<Shots>;
}

export async function boardCommand(args: string[], outDir: string, deps: BoardCommandDeps = {}): Promise<number> {
  const spec = args.find((a) => !a.startsWith("--"));
  const target = spec ? parseBuildTarget(spec) : null;
  if (!target) {
    console.error("Usage: yimpim venture board <run-id>/<slug> [--no-screenshot]   (see the ideas with: yimpim venture shelf --all)");
    return 2;
  }
  const runDir = path.join(outDir, target.runId);
  const dir = path.join(runDir, target.slug);
  const saved = readCandidates(runDir);
  if (!saved) {
    console.error(`There is no saved run "${target.runId}" in ${outDir}.`);
    return 1;
  }
  const candidate = saved.candidates.find((c) => c.slug === target.slug);
  if (!candidate) {
    console.error(`There is no idea "${target.slug}" in run ${target.runId}. It has: ${saved.candidates.map((c) => c.slug).join(", ") || "none"}.`);
    return 1;
  }
  if (!fs.existsSync(path.join(dir, "index.html"))) {
    console.error(`${target.slug} has not been built in that run (there is no index.html in ${dir}).`);
    return 1;
  }
  const made = await writeBoard({ candidate, dir, rollup: readRollup(runDir), runId: target.runId, screenshot: !args.includes("--no-screenshot"), ...(deps.capture ? { capture: deps.capture } : {}) });
  const pictures = made.board.screens.map((s) => `${s.viewport} ${s.width}x${s.height}`).join(", ");
  console.log(`Wrote ${made.file} (${Math.round(made.bytes / 1024)} KB): ${pictures || "no pictures"}${made.board.screensNote ? ` (${made.board.screensNote})` : ""}.`);
  return 0;
}
