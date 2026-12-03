/**
 * Checking a Brave Search key without ever showing it: its shape, a masked form, and one live search to see whether Brave accepts it.
 * Every message that could carry the key is cleaned before anyone sees it.
 */
import { scrubCredentials } from "../redact.js";

export const BRAVE_SEARCH_URL = "https://api.search.brave.com/res/v1/web/search";

/** Brave keys start with BS. Used only for a warning: formats change, so it never blocks. */
export const looksLikeBraveKey = (key: string): boolean => /^BS[A-Za-z0-9_-]{20,}$/.test(key.trim());

/** BS••••1234. Short or odd input shows no characters at all. */
export function maskBraveKey(key: string): string {
  const k = key.trim();
  return k.length < 12 ? "••••" : `${k.startsWith("BS") ? "BS" : ""}••••${k.slice(-4)}`;
}

/** Removes the key itself, and anything else credential-shaped, from text meant for a person. */
export function sanitizeBrave(text: string, key?: string): string {
  let out = String(text ?? "");
  const k = key?.trim();
  if (k && k.length >= 6) out = out.split(k).join(maskBraveKey(k));
  return scrubCredentials(out).text;
}

export type BraveCheck =
  | { status: "ok" }
  /** The key is real but this month's searches are used up. */
  | { status: "quota"; reason: string }
  | { status: "rejected"; reason: string }
  /** Brave could not be reached, so nothing is known about the key. */
  | { status: "unreachable"; reason: string };

/** One real search ("test", one result): it counts as a search on the plan. Never throws, never returns text containing the key. */
export async function checkBraveKey(key: string, fetcher: typeof fetch = fetch, timeoutMs = 12_000): Promise<BraveCheck> {
  const k = key.trim();
  try {
    const res = await fetcher(`${BRAVE_SEARCH_URL}?q=test&count=1`, {
      headers: { Accept: "application/json", "X-Subscription-Token": k },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return { status: "ok" };
    const body = (await res.text().catch(() => "")).slice(0, 400);
    if (res.status === 429) {
      return /quota|limit/i.test(body) ? { status: "quota", reason: "Brave accepts this key, but its searches for this period are used up." } : { status: "ok" };
    }
    if (res.status === 401 || res.status === 403 || res.status === 422 || /SUBSCRIPTION_TOKEN_INVALID/i.test(body)) {
      return { status: "rejected", reason: "Brave did not accept this key. Check that it is the Search API key from your Brave dashboard." };
    }
    return { status: "unreachable", reason: sanitizeBrave(`Brave answered ${res.status}.`, k) };
  } catch (err) {
    return { status: "unreachable", reason: sanitizeBrave(`Could not reach Brave: ${(err as Error).message}`, k) };
  }
}
