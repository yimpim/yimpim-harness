/**
 * Brave Search, used by the Scout to check an idea's business case wherever the Planner says that case could be checked: a
 * marketplace's seller forum, a trade forum, an app store's reviews, a competitor's pricing page. It returns each result's snippets,
 * and those snippets (not anything a model says about them) are the posts the quote check runs on.
 *
 * The key is read from the environment (BRAVE_API_KEY) and is sent to api.search.brave.com only. It is never written anywhere.
 */
import { redactOutbound } from "../outputRedaction.js";
import { plain, type Evidence } from "./evidence.js";
import type { WebResult } from "./scout.js";

const ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const CONTEXT_ENDPOINT = "https://api.search.brave.com/res/v1/llm/context";

/** `context` (the default): Brave's LLM Context, the relevant text pulled out of each page. `search`: the usual results with short snippets. */
export type BraveMode = "search" | "context";

export type BraveFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export interface BraveOptions {
  key: string;
  /** Results per search (Brave's maximum is 20). */
  count?: number;
  /** Left out, `context`. */
  mode?: BraveMode;
  fetcher?: BraveFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/** A site the Planner named, as a bare host, or null when it is not one. Whatever else it wrote (a path, a scheme, an operator) is dropped. */
export function cleanSite(site: unknown): string | null {
  if (typeof site !== "string") return null;
  const host = site.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#\s]/)[0] ?? "";
  return HOST.test(host) ? host : null;
}

/** The text of a search: the Planner's words, limited to a site when it named one. The operators are ours, never the model's. */
export function buildQuery(query: string, site?: string | null): string {
  const words = query.replace(/[":()]|\bsite\b|\binurl\b|\bintitle\b/gi, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  const host = cleanSite(site);
  return host ? `site:${host} ${words}` : words;
}

/** Brave's results as retrieved text: the description and the extra snippets, with Brave's own markup removed. */
export function toResults(json: unknown): WebResult[] {
  const rows = ((json as { web?: { results?: unknown[] } } | null)?.web?.results ?? []) as Record<string, unknown>[];
  const out: WebResult[] = [];
  for (const r of rows) {
    const url = typeof r.url === "string" ? r.url : "";
    const parts = [r.description, ...(Array.isArray(r.extra_snippets) ? r.extra_snippets : [])].filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => plain(p));
    const age = typeof r.age === "string" ? r.age : "";
    if (url && parts.length) out.push({ url, title: typeof r.title === "string" ? plain(r.title) : "", content: parts.join(" ... "), ...(age ? { date: age } : {}) } as WebResult);
  }
  return out;
}

/** Brave's LLM Context as retrieved text: for each page, the passages it picked as relevant to the query, joined. */
export function toContextResults(json: unknown): WebResult[] {
  const rows = ((json as { grounding?: { generic?: unknown[] } } | null)?.grounding?.generic ?? []) as Record<string, unknown>[];
  const out: WebResult[] = [];
  for (const r of rows) {
    const url = typeof r.url === "string" ? r.url : "";
    const parts = (Array.isArray(r.snippets) ? r.snippets : []).filter((p): p is string => typeof p === "string" && p.trim().length > 0);
    if (url && parts.length) out.push({ url, title: typeof r.title === "string" ? plain(r.title) : "", content: parts.join(" ... ") });
  }
  return out;
}

/** One search at a time, a pause between them so the plan's rate limit is never passed, and one retry when told to slow down. */
export function braveSearcher(o: BraveOptions): (query: string, site?: string | null) => Promise<WebResult[]> {
  const fetcher: BraveFetch = o.fetcher ?? ((url, init) => fetch(url, init) as never);
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  let last = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const once = async (query: string, site?: string | null): Promise<WebResult[]> => {
    const wait = last + 1100 - now();
    if (wait > 0) await sleep(wait);
    for (let attempt = 0; attempt < 2; attempt++) {
      last = now();
      const q = encodeURIComponent(buildQuery(query, site));
      const url = o.mode !== "search" ? `${CONTEXT_ENDPOINT}?q=${q}&count=${o.count ?? 10}&maximum_number_of_urls=6&maximum_number_of_tokens=4096&maximum_number_of_tokens_per_url=1024&context_threshold_mode=balanced` : `${ENDPOINT}?q=${q}&count=${o.count ?? 10}&extra_snippets=true&safesearch=moderate`;
      const res = await fetcher(url, { headers: { Accept: "application/json", "X-Subscription-Token": o.key }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 429 && attempt === 0) {
        await sleep(Math.min(5000, Math.max(1000, Number(res.headers.get("retry-after") ?? "1") * 1000)));
        continue;
      }
      if (res.status !== 200) throw new Error(`Brave Search answered ${res.status}`);
      const body = await res.json();
      return o.mode !== "search" ? toContextResults(body) : toResults(body);
    }
    return [];
  };
  return (query, site) => {
    const run = queue.then(() => once(query, site));
    queue = run.catch(() => undefined);
    return run;
  };
}

/** Search results as posts for the pool, cleaned and numbered like every other source. Never from an address that is not a web page. */
export function braveToEvidence(results: readonly WebResult[], startAt: number, seen: ReadonlySet<string> = new Set(), cap = 12, maxText = 700): Evidence[] {
  const taken = new Set(seen);
  const out: Evidence[] = [];
  for (const r of results) {
    if (out.length >= cap) break;
    const url = r.url.split("#")[0]!;
    if (!/^https:\/\//i.test(url) || taken.has(url)) continue;
    const text = redactOutbound(plain(r.content)).slice(0, maxText);
    if (text.length < 60) continue;
    taken.add(url);
    out.push({ id: `E${startAt + out.length}`, source: "web", url, title: redactOutbound(plain(r.title)).slice(0, 120), text, date: ((r as { date?: string }).date ?? "").slice(0, 20) });
  }
  return out;
}
