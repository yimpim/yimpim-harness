/**
 * What QA passed a phase without having checked. A point it could not check is neither a pass nor a failure, so it never blocks;
 * it must not read as "verified" either: it is named in the verdict and listed for the person to look at.
 */
export interface Unchecked {
  /** The assertion's id, e.g. "A4". */
  id: string;
  why: string;
}

interface Entry {
  gate: string;
  status: string;
  detail: string;
}

export function uncheckedPoints(entries: readonly Entry[], unreachable: readonly string[] = []): Unchecked[] {
  const found = new Map<string, string>();
  for (const e of entries) {
    const id = /^assertion (A\d+)$/i.exec(e.gate)?.[1];
    // "inconclusive" for a change the Editor reported is a difference to weigh, not something left unchecked.
    if (id && (e.status === "inconclusive" || e.status === "skipped") && !/Editor reported changing/i.test(e.detail)) found.set(id.toUpperCase(), e.detail);
  }
  // An investigation can clear an assertion from the source and still say it never saw it on screen.
  for (const line of unreachable) {
    const hit = /could not verify:\s*(A\d+)\b\s*[:\-—]?\s*(.*)$/i.exec(line);
    if (hit && !found.has(hit[1].toUpperCase())) found.set(hit[1].toUpperCase(), hit[2] || line);
  }
  return [...found].map(([id, why]) => ({ id, why: why.replace(/\s+/g, " ").trim().slice(0, 220) }));
}

/** The verdict's headline, naming what it passed without checking. */
export function labelUnchecked(summary: string, unchecked: readonly Unchecked[]): string {
  if (unchecked.length === 0) return summary;
  const note = `${unchecked.length} point${unchecked.length === 1 ? "" : "s"} not checked: ${unchecked.map((u) => u.id).join(", ")}`;
  return summary.replace(/\(confidence: ([^)]+)\)/, (_m, confidence) => `(confidence: ${confidence}; ${note})`);
}
