/**
 * What a worker achieved, for the event stream. Some results are only known after the model calls that produced them have ended
 * (files the design stage writes, the verdicts of the already-built check): they are reported as a worker of their own that used
 * nothing, carrying the files and a short summary.
 */
import fs from "node:fs";
import path from "node:path";
import { events } from "./events.js";

export const SUMMARY_CHARS = 900;
const MAX_FILES = 20;

export const clipSummary = (text: string, max: number = SUMMARY_CHARS): string => {
  const tidy = text.replace(/\n{3,}/g, "\n\n").trim();
  return tidy.length > max ? `${tidy.slice(0, max - 1)}…` : tidy;
};

/**
 * A short summary from an agent's final answer. Discovery answers mostly in JSON notes: its prose is used when there is any,
 * else the notes' own one-line description.
 */
export function answerSummary(agent: string, answer: string | undefined): string | undefined {
  let text = (answer ?? "").trim();
  if (!text) return undefined;
  if (agent === "DISCOVERY") {
    const prose = text.replace(/```[\s\S]*?```/g, "").trim();
    const described = /"shortDescription"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1]?.replace(/\\"/g, '"').replace(/\\n/g, " ");
    text = [described, prose.startsWith("{") ? "" : prose].filter(Boolean).join("\n\n");
  }
  return text ? clipSummary(text) : undefined;
}

/** Report a result: the files written (paths inside the repo) and a summary. */
export function reportWork(repoRoot: string, agent: string, summary: string, files: string[] = [], reason = "Result"): void {
  events.emit({ type: "agent.start", agent, models: [], reason });
  for (const file of files.slice(0, MAX_FILES)) {
    const full = path.resolve(repoRoot, file);
    const relative = path.relative(repoRoot, full).replace(/\\/g, "/");
    if (relative.startsWith("..")) continue;
    let lines = 0;
    try {
      if (!fs.statSync(full).isFile()) continue;
      lines = fs.readFileSync(full, "utf8").split("\n").length;
    } catch {
      continue;
    }
    events.emit({ type: "file.write", agent, path: relative, created: true, added: lines, removed: 0 } as any);
  }
  events.emit({ type: "agent.end", agent, rounds: 0, outcome: "completed", summary: clipSummary(summary) });
}

/** The files directly inside a folder the work wrote to. */
export function filesIn(dir: string | undefined): string[] {
  if (!dir) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/** What the already-built check found, in a few lines. */
export function existenceSummary(items: { verdict: string; req: { text: string } }[]): string {
  const count = (verdict: string) => items.filter((i) => i.verdict === verdict).length;
  const open = items.filter((i) => i.verdict !== "built" && i.verdict !== "manual");
  const head = `Already built check: ${count("built")} of ${items.length - count("manual")} already in the code, ${open.length} still to do.`;
  const list = open.slice(0, 6).map((i) => `- ${i.verdict}: ${i.req.text}`);
  return clipSummary([head, ...list].join("\n"));
}
