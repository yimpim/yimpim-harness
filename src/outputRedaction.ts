/**
 * What a command printed, with credentials taken out before it is shown to a model. A model provider is a third party: a key
 * that reaches it may be logged. Three layers: the exact value of any secret in this process's environment, known key formats,
 * and the value of a NAME=value line whose name reads like a secret.
 */
import { redactSecrets } from "./securityLint.js";
import { scrubbedEnv } from "./sandboxRunTest.js";

/**
 * What stands where a value was taken out, for text a model reads. Deliberately not the plain "[REDACTED]" an application's own masking prints: a model must be able to tell
 * "the harness hid this on the way to me" from "the program under test hid it", or a sanitizer's test output becomes unreadable. See HARNESS_MARKER_NOTE.
 */
export const MARK = "[HIDDEN BY HARNESS]";
/** Standing instruction for every model that reads what this file or redact.ts has touched. */
export const HARNESS_MARKER_NOTE =
  "HIDDEN VALUES: a marker like [HIDDEN BY HARNESS] or [HIDDEN BY HARNESS: OpenRouter key] means the harness removed a credential from the text before showing it to you. " +
  "The real file or output still holds the value and is fine. Never treat a marker as missing or broken data, never copy one into a file or into a patch's search text, " +
  "and never \"fix\" a file because it shows one. Build key-shaped test values at run time (for example \"sk-or-\" + \"v1-\" + \"a1b2\" * 8) so no complete key-shaped literal sits in a file. " +
  "A plain [REDACTED] is different: that is text the program itself printed.";
const SECRET_LINE = /\b((?:export\s+)?[A-Za-z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE)[A-Za-z0-9_.-]*)(\s*[=:]\s*)(["']?)([^\s"']{8,})\3/gi;
const EVENT_LINE = /\b((?:export\s+)?[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE)[A-Z0-9_]*)(\s*[=:]\s*)(["']?)([^\s"']{8,})\3/g;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+\/-]{20,}=*/g;
const OPENROUTER_KEY = /\bsk-or-v1-[A-Za-z0-9]{16,}\b/g;
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/** The secrets this process holds, as exact strings: every environment value the scrubbed environment would have dropped. */
function heldSecrets(source: NodeJS.ProcessEnv, allow: readonly string[]): string[] {
  const kept = scrubbedEnv(source, allow);
  const out = new Set<string>();
  for (const [k, v] of Object.entries(source)) {
    if (v && v.length >= 8 && kept[k] === undefined) out.add(v);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** `allow` names variables the person said may be seen; their values are left in the output. */
export function redactForModel(text: string, source: NodeJS.ProcessEnv = process.env, allow: readonly string[] = allowed): string {
  let out = text;
  for (const secret of heldSecrets(source, allow)) out = out.split(secret).join(MARK);
  out = out.replace(PRIVATE_KEY_BLOCK, MARK).replace(OPENROUTER_KEY, MARK);
  out = redactSecrets(out, MARK).replace(BEARER, `$1${MARK}`);
  return out.replace(SECRET_LINE, (_m, name: string, sep: string, q: string) => `${name}${sep}${q}${MARK}${q}`);
}

let allowed: readonly string[] = [];
/** Variable names the person allowed (safety.passEnv): their values are not hidden anywhere. */
export function allowEnvNames(names: readonly string[]): void {
  allowed = names;
}

const MAX_TEXT = 200_000; // below this size anything is searched; above it, only media is skipped
/** A picture or other binary sent as text: a data URL, or a long run of base64 with no spaces. Only this is left unsearched, however large. */
const looksLikeMedia = (text: string): boolean => /^data:[\w.+-]+\/[\w.+-]+(;[^,]*)?,/i.test(text) || /^[A-Za-z0-9+/=\r\n]{2000,}$/.test(text.slice(0, 4000)) && !/\s[A-Za-z]{2,}\s/.test(text.slice(0, 4000));

/**
 * Text going to a person's other device, the relay or a file on disk. Known key formats, Bearer tokens, private keys, the secrets
 * this process holds, and the value of an UPPER_CASE name that reads like a secret. A sentence that mentions a password is left
 * alone. Very large text (a picture) is not searched.
 */
export function redactOutbound(text: string, source: NodeJS.ProcessEnv = process.env): string {
  if (text.length > MAX_TEXT && looksLikeMedia(text)) return text;
  let out = text;
  for (const secret of heldSecrets(source, allowed)) out = out.split(secret).join(MARK);
  out = out.replace(PRIVATE_KEY_BLOCK, MARK).replace(OPENROUTER_KEY, MARK);
  out = redactSecrets(out).replace(BEARER, `$1${MARK}`);
  return out.replace(EVENT_LINE, (_m, name: string, sep: string, q: string) => `${name}${sep}${q}${MARK}${q}`);
}

/** The same, through every string in an event or log record. Anything that is not a string is passed on as it is. */
export function redactDeep<T>(value: T, source: NodeJS.ProcessEnv = process.env): T {
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redactOutbound(v, source);
    if (depth > 12 || v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((i) => walk(i, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, i] of Object.entries(v as Record<string, unknown>)) out[k] = walk(i, depth + 1);
    return out;
  };
  return walk(value, 0) as T;
}
