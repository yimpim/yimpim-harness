/**
 * Images the agent hands to a vision comparison (compare_images): which files it may name, and what comes back.
 *
 * Its own rule, not the general file guard on purpose. The general guard keeps the agent out of folders such as `.agent/`, which is exactly where this harness writes its own
 * screenshots, the pictures a paired phone uploads and a background job's output; using it here would block the QA's own evidence. An image may be:
 *   - anywhere inside the project, `.agent/` included, with symlinks resolved first so a link cannot lead out of it;
 *   - or inside a folder the person listed in `verification.imageRoots` (a photo kept outside the project, a render folder).
 * Only picture files (png, jpg, jpeg, webp, gif), no larger than a few megabytes, and never a file whose name looks like a secret.
 * Nothing else is readable through this: it returns the picture as data for the model, never as text to the agent.
 */
import fs from "node:fs";
import path from "node:path";

import { MAX_FILE_BYTES } from "./attachments.js";
import { compileBlockedPatterns, DEFAULT_BLOCKED_FILE_PATTERNS, isSensitiveName } from "./sensitivePaths.js";

/** Up to three pictures to go by and the one being judged: the same shape the visual audit already sends. */
export const MAX_COMPARE_IMAGES = 4;

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

export type ImageLoad =
  | { ok: true; dataUrl: string; real: string; size: number; /** Set when the picture was too large to send as it was and was scaled down. */ scaledNote?: string }
  | { ok: false; reason: string };

function within(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realOrUndefined(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

export interface ReadableOptions {
  repoRoot: string;
  extraRoots?: readonly string[];
  blockedFilePatterns?: readonly string[];
}

/** Where a file the agent named really is, if it may be read at all: inside the project (`.agent/` included) or an allowed folder, and not a secrets file. */
export function resolveReadable(raw: string, opts: ReadableOptions): { ok: true; real: string; size: number } | { ok: false; reason: string } {
  const name = raw.trim();
  if (!name) return { ok: false, reason: "no path was given" };
  const abs = path.resolve(opts.repoRoot, name);
  const real = realOrUndefined(abs);
  if (!real) return { ok: false, reason: `${name} does not exist` };
  const roots = [opts.repoRoot, ...(opts.extraRoots ?? [])].map(realOrUndefined).filter((r): r is string => r !== undefined);
  if (!roots.some((r) => within(r, real))) {
    return { ok: false, reason: `${name} is outside the project and the folders allowed for images (verification.imageRoots)` };
  }
  const patterns = compileBlockedPatterns([...(opts.blockedFilePatterns ?? DEFAULT_BLOCKED_FILE_PATTERNS)]);
  if (isSensitiveName(path.basename(real), patterns)) return { ok: false, reason: `${path.basename(name)} looks like a secrets file` };
  try {
    const st = fs.statSync(real);
    if (!st.isFile()) return { ok: false, reason: `${name} is not a file` };
    return { ok: true, real, size: st.size };
  } catch {
    return { ok: false, reason: `${name} could not be read` };
  }
}

/**
 * A picture too large to send is scaled down, never refused: judging it correctly is the point. "Too large" is the size attachments already stop at. The scaling is done with the
 * canvas library the PDF reader already brings; if it cannot be loaded or fails, the picture is sent as it is, and the note says so.
 */
async function fitForModel(buf: Buffer, mime: string): Promise<{ buf: Buffer; mime: string; note?: string }> {
  if (buf.length <= MAX_FILE_BYTES) return { buf, mime };
  const mb = (n: number): string => `${(n / 1048576).toFixed(1)} MB`;
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const img = await loadImage(buf);
    // bytes grow roughly with the area, so the first guess is the square root of how much too big it is; a few more steps if that was not enough
    let factor = Math.min(0.9, Math.sqrt(MAX_FILE_BYTES / buf.length) * 0.9);
    for (let attempt = 0; attempt < 6; attempt++) {
      const w = Math.max(1, Math.round(img.width * factor));
      const h = Math.max(1, Math.round(img.height * factor));
      const canvas = createCanvas(w, h);
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      for (const [kind, type] of [["png", "image/png"], ["jpeg", "image/jpeg"]] as const) {
        const out = kind === "png" ? await canvas.encode("png") : await canvas.encode("jpeg", 85);
        if (out.length <= MAX_FILE_BYTES) return { buf: out, mime: type, note: `scaled down from ${mb(buf.length)} (${img.width}×${img.height}) to ${w}×${h} so it fits` };
      }
      factor *= 0.7;
    }
  } catch {
    /* falls through to the picture as it is */
  }
  return { buf, mime, note: `${mb(buf.length)}, sent as it is: it could not be scaled down here` };
}

/** Reads one image the agent named, or says why it may not. `raw` is relative to the project root or absolute. */
export async function loadImageInput(raw: string, opts: ReadableOptions): Promise<ImageLoad> {
  const name = raw.trim();
  const mime = MIME[path.extname(name).toLowerCase()];
  if (name && !mime) return { ok: false, reason: `${path.basename(name)} is not a picture file (png, jpg, jpeg, webp or gif)` };
  const found = resolveReadable(name, opts);
  if (!found.ok) return found;
  const fitted = await fitForModel(fs.readFileSync(found.real), mime!);
  return { ok: true, dataUrl: `data:${fitted.mime};base64,${fitted.buf.toString("base64")}`, real: found.real, size: found.size, ...(fitted.note ? { scaledNote: fitted.note } : {}) };
}

/** One picture for the comparison, with the name the rubric refers to it by ("reference", "output", ...). */
export interface ImageCompareInput {
  label: string;
  dataUrl: string;
}

export interface ImageCompareRequest {
  /** What to judge, written by the agent for the task in hand. */
  rubric: string;
  images: ImageCompareInput[];
}

export interface ImageCompareCriterion {
  criterion: string;
  status: "PASS" | "FAIL" | "INCONCLUSIVE";
  note: string;
}

export interface ImageCompareResult {
  status: "PASS" | "FAIL" | "INCONCLUSIVE";
  summary: string;
  criteria: ImageCompareCriterion[];
}

/** Turns a vision model's reply into a result; anything unusable is INCONCLUSIVE, never a pass. */
export function parseImageCompare(text: string): ImageCompareResult {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return { status: "INCONCLUSIVE", summary: "the reply could not be read", criteria: [] };
  }
  const status = (v: unknown): ImageCompareResult["status"] => (v === "PASS" || v === "FAIL" ? v : "INCONCLUSIVE");
  const criteria: ImageCompareCriterion[] = Array.isArray(raw?.criteria)
    ? raw.criteria.slice(0, 20).map((c: any) => ({ criterion: String(c?.criterion ?? "").slice(0, 300), status: status(c?.status), note: String(c?.note ?? "").slice(0, 600) }))
    : [];
  // A pass is only as good as its criteria: one that failed or could not be judged stops an overall PASS.
  let overall = status(raw?.status);
  if (overall === "PASS" && criteria.some((c) => c.status === "FAIL")) overall = "FAIL";
  else if (overall === "PASS" && criteria.some((c) => c.status === "INCONCLUSIVE")) overall = "INCONCLUSIVE";
  return { status: overall, summary: String(raw?.summary ?? "").slice(0, 800), criteria };
}

/** The words the agent reads. Labelled as advisory, with the call count, so it is weighed and not looped on. */
export function formatImageCompare(r: ImageCompareResult, used: number, cap: number): string {
  const lines = [
    `[IMAGE COMPARISON — advisory: one vision model's reading of these images against your rubric, not proof. Weigh it; do not repeat the same comparison hoping for a different answer.]`,
    `Verdict: ${r.status}${r.summary ? ` — ${r.summary}` : ""}`,
    ...r.criteria.map((c) => `- [${c.status}] ${c.criterion}${c.note ? ` — ${c.note}` : ""}`),
    `(${used} of ${cap} comparisons used.)`,
  ];
  return lines.join("\n");
}
