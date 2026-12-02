/**
 * The Scout: a role that only finds real people's words. It asks OpenRouter's own search and fetch tools (run on OpenRouter's servers,
 * so nothing here reads reddit.com) and hands back what they retrieved. It never proposes an idea.
 *
 * What goes into the evidence pool is the TEXT THE TOOLS RETURNED, taken from the citations on the reply. The Scout's own prose is
 * never evidence, so the Planner can only quote words that a source really contained, and the same word-for-word check applies.
 */
import fs from "node:fs";
import path from "node:path";
import { redactOutbound } from "../outputRedaction.js";
import { plain, type Evidence } from "./evidence.js";

/** Where the Scout may look unless the person says otherwise. */
export const DEFAULT_DOMAINS = ["reddit.com", "news.ycombinator.com", "community.shopify.com"];

export const SEARCH_CAPS = { perSearch: 5, total: 15 };

/** The two server tools, declared exactly as OpenRouter expects them. Searches are limited to the given domains and capped in results. */
export function scoutTools(domains: readonly string[] = DEFAULT_DOMAINS, caps = SEARCH_CAPS): Record<string, unknown>[] {
  return [
    { type: "openrouter:web_search", parameters: { engine: "exa", allowed_domains: [...domains], max_results: caps.perSearch, max_total_results: caps.total } },
    { type: "openrouter:web_fetch", parameters: { engine: "exa" } },
  ];
}

export interface WebResult {
  url: string;
  title: string;
  content: string;
}

/**
 * Citations from a reply: `annotations` entries of type `url_citation`, whether the fields sit inside `url_citation` or beside it.
 * Anything without a link or without retrieved text is not a result.
 */
export function extractResults(message: unknown): WebResult[] {
  const notes = (message as { annotations?: unknown } | null)?.annotations;
  if (!Array.isArray(notes)) return [];
  const out: WebResult[] = [];
  for (const raw of notes) {
    const a = (raw ?? {}) as Record<string, unknown>;
    if (a.type !== undefined && a.type !== "url_citation") continue;
    const c = ((a.url_citation as Record<string, unknown> | undefined) ?? a) as Record<string, unknown>;
    const url = typeof c.url === "string" ? c.url : "";
    const content = typeof c.content === "string" ? c.content : "";
    if (url && content) out.push({ url, title: typeof c.title === "string" ? c.title : "", content });
  }
  return out;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Whether a link is on one of the allowed sites or one of their subdomains. */
export const onAllowedDomain = (url: string, domains: readonly string[]): boolean => {
  const host = hostOf(url);
  return host !== "" && domains.some((d) => host === d || host.endsWith(`.${d}`));
};

const WEB_TEXT = 700;

/**
 * Retrieved text as posts for the shared pool, numbered from `startAt`. A result off the allowed sites, a repeat, or one with too little
 * text is dropped. The text is cleaned of markup and of anything that looks like a credential before it is kept or shown to any model.
 */
export function normalizeWeb(results: readonly WebResult[], domains: readonly string[], startAt: number, seen: ReadonlySet<string> = new Set(), cap = 15): Evidence[] {
  const taken = new Set(seen);
  const out: Evidence[] = [];
  for (const r of results) {
    if (out.length >= cap) break;
    const url = r.url.split("#")[0]!;
    if (!onAllowedDomain(url, domains) || taken.has(url)) continue;
    const text = redactOutbound(plain(r.content)).slice(0, WEB_TEXT);
    if (text.length < 60) continue;
    taken.add(url);
    out.push({ id: `E${startAt + out.length}`, source: "web", url, title: redactOutbound(plain(r.title)).slice(0, 120), text, date: "" });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- what a turn costs

/** Assumed prices, in dollars, used only when OpenRouter reports less than these would come to: Exa search per result, and one fetch. */
export const SEARCH_FEE_PER_RESULT = 0.004;
export const FETCH_FEE = 0.005;
/** A turn is assumed to use at least a full search and one fetch, whatever came back. */
export const TURN_FLOOR = SEARCH_FEE_PER_RESULT * SEARCH_CAPS.perSearch + FETCH_FEE;
/** What a turn could cost at most: every result the caps allow, three fetches, and the model's own tokens. */
export const TURN_RESERVE = SEARCH_FEE_PER_RESULT * SEARCH_CAPS.total + FETCH_FEE * 3 + 0.04;

/** The least a turn is assumed to have cost, from what came back. */
export function estimateToolFees(resultsReturned: number): number {
  return TURN_FLOOR + Math.max(0, resultsReturned - SEARCH_CAPS.perSearch) * SEARCH_FEE_PER_RESULT;
}

/** What to add to the run on top of what OpenRouter reported for the turn: nothing when it already reported at least the estimate. */
export const topUp = (reported: number, resultsReturned: number): number => Math.max(0, estimateToolFees(resultsReturned) - Math.max(0, reported));

// ---------------------------------------------------------------------------------------------------------------- the person's own files

const TEXT_FILE = /\.(txt|md|markdown|csv|json|log)$/i;
const MAX_FILE = 300_000;

/**
 * Posts from a folder the person filled (saved threads, reviews, support emails, interview notes). Each file is split into posts at
 * a line of dashes or a blank line, and each post is cleaned of anything that looks like a credential. The link is the file and the
 * part, so the same word-for-word check applies.
 */
export function loadLocalEvidence(dir: string, startAt = 1, cap = 60): Evidence[] {
  const out: Evidence[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => TEXT_FILE.test(n)).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    let text = "";
    try {
      const full = path.join(dir, name);
      if (fs.statSync(full).size > MAX_FILE) continue;
      text = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const parts = text.split(/\r?\n\s*(?:-{3,}|={3,})\s*\r?\n|\r?\n\s*\r?\n/).map((p) => redactOutbound(p.replace(/\s+/g, " ").trim()));
    let part = 0;
    for (const p of parts) {
      if (p.length < 60) continue;
      part++;
      if (out.length >= cap) return out;
      out.push({ id: `E${startAt + out.length}`, source: "local", url: `file:${name}#${part}`, title: name, text: p.slice(0, WEB_TEXT), date: "" });
    }
  }
  return out;
}
