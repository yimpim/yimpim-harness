/**
 * How much of a file is read for a model, and what is not read at all. These were written inline in the file reader; they live here so everything that puts a file in front of a model
 * (the file reader, a batch of files, the output check) uses the same ones, and none invents its own.
 */

/** How many bytes at the start of a file are looked at to tell whether it is text: a NUL byte means it is not. */
export const BINARY_PROBE_BYTES = 4096;
/** The most one file may give a model when the configuration (limits.maxFileBytes) does not say. */
export const DEFAULT_MAX_FILE_BYTES = 60_000;
/** A line longer than this is a minified bundle, an inline SVG path or a base64 blob: nobody can reason over it, so it is clamped. */
export const MAX_LINE_CHARS = 2000;
/** How many files one batch read returns. */
export const MAX_BATCH_FILES = 12;

/** Whether the start of a file says it is not text. */
export const looksBinary = (probe: Buffer): boolean => probe.includes(0);

/** The most a batch of files may add up to: a few files' worth, scaled with the per-file cap. */
export function batchBudgetBytes(maxFileBytes?: number): number {
  return Math.max(maxFileBytes ?? 50_000, 50_000) * 3;
}

/** Shortens every line that is too long to be read, and says how many were. */
export function clampLongLines(raw: string): { content: string; clamped: number } {
  let clamped = 0;
  const content =
    raw.includes("\n") || raw.length <= MAX_LINE_CHARS
      ? raw
          .split("\n")
          .map((l) => {
            if (l.length <= MAX_LINE_CHARS) return l;
            clamped++;
            return `${l.slice(0, 200)}...[line truncated, ${l.length} chars]`;
          })
          .join("\n")
      : (clamped++, `${raw.slice(0, 200)}...[line truncated, ${raw.length} chars]`);
  return { content, clamped };
}
