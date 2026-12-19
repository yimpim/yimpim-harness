/**
 * The output check: for work with no screen to look at (a command-line tool, a data or media script, a converter), QA does not read the diff and stop. The builder says how to run what it
 * built on its default input, which files come out, and what the output should be like; QA runs it, reads what came out and has a model judge it against those expectations.
 *
 * What this file holds is general: the shape of that statement, how it travels with the builder's how-to-verify note, and how the output files are read for the judge. Nothing in it
 * knows what is being built. How much of a file is read is not decided here: the limits are the ones the file reader already has (readLimits.ts), and a picture goes through the same
 * loader the image comparison uses (imageInputs.ts), which scales a large one down rather than refusing it.
 */
import fs from "node:fs";
import path from "node:path";

import type { Prerequisite } from "./capabilities.js";
import { loadImageInput, MAX_COMPARE_IMAGES, resolveReadable, type ReadableOptions } from "./imageInputs.js";
import { batchBudgetBytes, BINARY_PROBE_BYTES, clampLongLines, DEFAULT_MAX_FILE_BYTES, looksBinary, MAX_BATCH_FILES } from "./readLimits.js";

/**
 * "fixture": the check runs on the default, self-contained input (a stored sample, a stand-in for anything external), so it can always be run.
 * "live": it needs the real thing, programs or services that may not be installed or running; when they are not there it is reported as not checked, never as a pass or a failure.
 */
export type OutputCheckMode = "fixture" | "live";

export interface OutputCheck {
  /** One command line that runs what was built on its default input. Optional: the files may already be there. */
  command?: string;
  /** Files the run writes (relative to the project), read after it. */
  files: string[];
  /** What the output should be like, as concrete, checkable expectations in plain text. */
  expect: string;
  mode: OutputCheckMode;
  /** For "live": the programs and local services it needs. */
  requires: Prerequisite[];
}

const PROGRAM_NAME = /^[A-Za-z0-9._+-]{1,64}$/;

/** What the builder passed, made safe to use; undefined when it says nothing that could be checked. */
/**
 * What a failed command printed, cut to size without losing the part that says why. A test runner prints what passed first and what failed LAST, so keeping the start of its
 * output hands a repair a list of passing tests and nothing to fix. Short output is returned as it is; long output keeps a little of the start, the lines that name a failure or
 * an error from anywhere in it, and the end.
 */
export function failureExcerpt(output: string, max = 6000): string {
  const text = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "").trim();
  if (text.length <= max) return text;
  const head = text.slice(0, 300);
  const tail = text.slice(-Math.floor(max * 0.65));
  // failure lines that the end does not already show (the first traceback of several is often in the middle)
  const named = [...new Set(text.slice(300, text.length - tail.length).split("\n").filter((l) => /^(E |E$|FAILED |ERROR |Traceback |[A-Za-z_.]*(Error|Exception)\b)/.test(l)))]
    .join("\n")
    .slice(0, Math.floor(max * 0.25));
  return `${head}\n… (${text.length - head.length - tail.length} characters left out)${named ? ` Failure lines from the part left out:\n${named}\n…` : ""}\n${tail}`;
}

export function sanitizeOutputCheck(raw: unknown): OutputCheck | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const expect = typeof r.expect === "string" ? r.expect.trim() : "";
  const command = typeof r.command === "string" && r.command.trim() ? r.command.trim() : undefined;
  const files = (Array.isArray(r.files) ? r.files : []).filter((f): f is string => typeof f === "string" && f.trim() !== "").map((f) => f.trim()).slice(0, MAX_BATCH_FILES);
  // without expectations there is nothing to judge against; without a command or a file there is nothing to judge
  if (!expect || (!command && files.length === 0)) return undefined;
  const requires: Prerequisite[] = [];
  for (const item of Array.isArray(r.requires) ? r.requires : []) {
    const i = item as Record<string, unknown>;
    if (typeof i?.program === "string" && PROGRAM_NAME.test(i.program.trim())) requires.push({ kind: "program", name: i.program.trim() });
    else if (typeof i?.port === "number" && Number.isInteger(i.port) && i.port >= 1 && i.port <= 65535) requires.push({ kind: "tcp", port: i.port });
  }
  const mode: OutputCheckMode = r.mode === "live" || (r.mode === undefined && requires.length > 0) ? "live" : "fixture";
  return { ...(command ? { command } : {}), files, expect, mode, requires };
}

/** The block that rides inside the how-to-verify text, so it is saved and resumed with it. One line, so it can be found again wherever the text is put. */
export const OUTPUT_CHECK_MARKER = "[OUTPUT CHECK]";

export function encodeOutputCheck(check: OutputCheck): string {
  return `\n\n${OUTPUT_CHECK_MARKER}\n${JSON.stringify(check)}`;
}

export function extractOutputCheck(text: string): OutputCheck | undefined {
  const at = text.indexOf(`${OUTPUT_CHECK_MARKER}\n`);
  if (at === -1) return undefined;
  const line = text.slice(at + OUTPUT_CHECK_MARKER.length + 1).split("\n", 1)[0] ?? "";
  try {
    return sanitizeOutputCheck(JSON.parse(line));
  } catch {
    return undefined;
  }
}

export interface OutputFile {
  path: string;
  kind: "text" | "image" | "binary" | "missing" | "refused" | "skipped";
  /** The file as the judge is shown it (text only). */
  text?: string;
  /** The picture, ready to send (images only). */
  dataUrl?: string;
  /** What to tell the judge about it. */
  note: string;
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const kb = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * Reads the files a run wrote, for the judge, without ever putting more in front of it than the file reader would. A text or data file is cut at the per-file limit (with a note, and the
 * file's real size) and the lot at the batch budget; a binary file (a mesh, an archive, a model) is not read at all, only its existence, size and type are reported; a picture is passed on
 * for the vision comparison. A file that is missing, outside the project or a secret is reported as such, never read.
 */
export async function readOutputFiles(files: readonly string[], opts: ReadableOptions & { maxFileBytes?: number }): Promise<OutputFile[]> {
  const perFile = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  let budget = batchBudgetBytes(opts.maxFileBytes);
  let images = 0;
  const out: OutputFile[] = [];
  for (const name of files.slice(0, MAX_BATCH_FILES)) {
    const ext = path.extname(name).toLowerCase();
    if (IMAGE_EXT.has(ext)) {
      if (images >= MAX_COMPARE_IMAGES) {
        out.push({ path: name, kind: "skipped", note: "not shown: only a few pictures can be compared at once" });
        continue;
      }
      const img = await loadImageInput(name, opts);
      if (!img.ok) {
        out.push({ path: name, kind: img.reason.includes("does not exist") ? "missing" : "refused", note: img.reason });
        continue;
      }
      images += 1;
      out.push({ path: name, kind: "image", dataUrl: img.dataUrl, note: `a picture, ${kb(img.size)}${img.scaledNote ? `, ${img.scaledNote}` : ""}` });
      continue;
    }
    const found = resolveReadable(name, opts);
    if (!found.ok) {
      out.push({ path: name, kind: found.reason.includes("does not exist") ? "missing" : "refused", note: found.reason });
      continue;
    }
    const fd = fs.openSync(found.real, "r");
    try {
      const probe = Buffer.alloc(Math.min(BINARY_PROBE_BYTES, found.size));
      if (probe.length > 0) fs.readSync(fd, probe, 0, probe.length, 0);
      if (looksBinary(probe)) {
        out.push({ path: name, kind: "binary", note: `a binary ${ext || "file"} (${kb(found.size)}): not read, only that it exists and its size${found.size === 0 ? " (it is empty)" : ""}` });
        continue;
      }
      if (found.size === 0) {
        out.push({ path: name, kind: "text", text: "", note: "an empty file" });
        continue;
      }
      const room = Math.min(perFile, budget);
      if (room <= 0) {
        out.push({ path: name, kind: "skipped", note: "not shown: the combined size limit was reached" });
        continue;
      }
      const buf = Buffer.alloc(Math.min(room, found.size));
      fs.readSync(fd, buf, 0, buf.length, 0);
      const { content, clamped } = clampLongLines(buf.toString("utf-8"));
      budget -= buf.length;
      const cut = found.size > buf.length;
      out.push({
        path: name,
        kind: "text",
        text: content,
        note: `${kb(found.size)}${cut ? `, only the first ${kb(buf.length)} is shown` : ""}${clamped > 0 ? `, ${clamped} very long line(s) were shortened` : ""}`,
      });
    } finally {
      fs.closeSync(fd);
    }
  }
  if (files.length > MAX_BATCH_FILES) out.push({ path: "", kind: "skipped", note: `${files.length - MAX_BATCH_FILES} more file(s) were not read: at most ${MAX_BATCH_FILES} per check` });
  return out;
}
