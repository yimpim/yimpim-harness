/**
 * A finding the builder has already answered. While it builds, the Build Judge's early looks leave JUDGE_NOTES.md; the builder fixes what it can and, for what it believes it
 * has fixed, writes it under a "Resolved" heading. If the judge then fails the very same line again, nothing a repair is told will change the answer: the same instruction
 * has been given and answered. That finding is contested, and a person decides it instead of a repair pass being spent on it.
 */
import fs from "node:fs";
import path from "node:path";

export const NOTES_FILE = "JUDGE_NOTES.md";

/** What the builder wrote under "Resolved", whole, or "" when it wrote nothing. */
export function resolvedClaim(notes: string): string {
  const m = /^#{1,4}\s*resolved\b[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|\s*$(?![\s\S]))/im.exec(notes);
  return m ? m[1]!.trim() : "";
}

/** The lines the judge raised, as listed in the notes. */
function raised(notes: string): string[] {
  const head = notes.split(/^#{1,4}\s*resolved\b/im)[0] ?? "";
  return [...head.matchAll(/^\s*[-*]\s+(.+?)\s*$/gm)].map((m) => m[1]!);
}

/** Which of these findings the builder already answered as resolved, and what it said. */
export function contestedFindings(dir: string, issues: readonly string[]): { contested: string[]; claim: string } {
  let notes = "";
  try {
    notes = fs.readFileSync(path.join(dir, NOTES_FILE), "utf8");
  } catch {
    return { contested: [], claim: "" };
  }
  const claim = resolvedClaim(notes);
  if (!claim) return { contested: [], claim: "" };
  const before = new Set(raised(notes));
  return { contested: issues.filter((i) => before.has(i)), claim };
}

/** The scratch file does not ship in the build. */
export function removeNotes(dir: string): void {
  try {
    fs.rmSync(path.join(dir, NOTES_FILE), { force: true });
  } catch {
    // a leftover scratch file is harmless
  }
}
