/**
 * The shelf: ideas that a run found and the judges passed (they cleared the bar), kept with the run that found them, across every run in the output folder. Nothing is copied: a run's
 * `candidates.json` already holds each idea with its full business case, and says when one was built. The shelf is the view that lists them, so an idea you did not build that night can be
 * read and built later (`--build <run-id>/<slug>`, or from the phone) without remembering its name or which run it came from.
 */
import fs from "node:fs";
import path from "node:path";
import { readCandidates } from "./candidates.js";
import type { IdeaReport } from "./feed.js";
import { ideaReportOf } from "./ideaReport.js";

export interface ShelfItem {
  runId: string;
  slug: string;
  name: string;
  oneLiner: string;
  audience: string;
  pain: string;
  model: "saas" | "licensed_tool";
  pricing: string;
  scores: { feasibility: number; willingnessToPay: number; differentiation: number };
  /** The average of the three scores, out of 10. */
  mean: number;
  /** When the run that found it saved it. */
  foundAt: string;
  /** shelf: not built; built: a build exists. */
  status: "shelf" | "built";
  /** The Inventor's report, for an idea still on the shelf. */
  report?: IdeaReport;
}

const MAX_SHELF = 30;
const MAX_BUILT = 20;

/** Every passed idea in every run folder, newest run first: the ones on the shelf, then the ones already built. */
export function scanShelf(outDir: string): ShelfItem[] {
  let runs: string[];
  try {
    runs = fs.readdirSync(outDir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort().reverse();
  } catch {
    return [];
  }
  const shelf: ShelfItem[] = [];
  const built: ShelfItem[] = [];
  for (const runId of runs) {
    const runDir = path.join(outDir, runId);
    let saved;
    try {
      saved = readCandidates(runDir);
    } catch {
      continue;
    }
    if (!saved) continue;
    for (const c of saved.candidates) {
      if (!c.clearedBar) continue;
      const isBuilt = Boolean(c.built?.ok) || fs.existsSync(path.join(runDir, c.slug, "index.html"));
      const { feasibility, willingnessToPay, differentiation } = c.scores;
      const item: ShelfItem = {
        runId,
        slug: c.slug,
        name: c.name,
        oneLiner: c.oneLiner ?? "",
        audience: c.audience ?? "",
        pain: c.pain ?? "",
        model: c.idea?.monetizationModel ?? "saas",
        pricing: c.pricing ?? "",
        scores: { feasibility, willingnessToPay, differentiation },
        mean: Math.round(((feasibility + willingnessToPay + differentiation) / 3) * 10) / 10,
        foundAt: saved.createdAt ?? "",
        status: isBuilt ? "built" : "shelf",
      };
      if (isBuilt) built.push(item);
      else shelf.push({ ...item, report: ideaReportOf(c.idea, c.killReason ? [c.killReason] : []) });
    }
  }
  return [...shelf.slice(0, MAX_SHELF), ...built.slice(0, MAX_BUILT)];
}

/** `yimpim venture shelf [--all] [--json]`: the ideas on the shelf (and with --all the built ones too). */
export function shelfCommand(args: string[], outDir: string): number {
  const json = args.includes("--json");
  const all = args.includes("--all");
  const items = scanShelf(outDir).filter((i) => all || i.status === "shelf");
  if (json) {
    console.log(JSON.stringify({ ok: true, outDir, items: items.map(({ report: _r, ...rest }) => rest) }));
    return 0;
  }
  if (items.length === 0) {
    console.log("The shelf is empty: no run has an idea that cleared the judges and is not built. Find some with: yimpim venture run --ideas-only");
    return 0;
  }
  for (const i of items) console.log(`${i.runId}/${i.slug}  ${i.mean.toFixed(1)}/10  ${i.status === "built" ? "built " : "shelf "} ${i.name}: ${i.oneLiner.slice(0, 90)}`);
  console.log("\nBuild one with: yimpim venture run --build <run-id>/<slug>");
  return 0;
}
