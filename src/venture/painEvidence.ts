/**
 * What counts as pain evidence. A cited post must be a real person or operator describing their own friction, a workaround or a missing workflow. A vendor's price or
 * services page, an agency landing page, a freelancer listing or a generic comparison article describes a market, not a person's problem, so it is kept out of the pool
 * the ideas are quoted from. Of what an idea cites, at least one post must show money or time being spent or complained about (not every post: a sparse niche still passes).
 */
import type { Evidence } from "./evidence.js";

export type SourceKind = "first_hand" | "vendor" | "listing" | "seo";

const LISTING_HOSTS = /(^|\.)(upwork|fiverr|freelancer|peopleperhour|guru|toptal|99designs|thumbtack|bark|angi|angieslist|taskrabbit|designcrowd|contra|workana)\.[a-z.]+$/i;
const COMMUNITY_HOSTS = /(^|\.)(reddit|stackexchange|stackoverflow|quora|news\.ycombinator|ycombinator|superuser|serverfault|askubuntu|mathoverflow|discourse|discuss|community|forum|forums|boards|bbs)\.|(^|[.-])(forum|forums|community|discuss)s?[.-]/i;
const COMMUNITY_PATH = /\/(comments|r\/[^/]+\/comments|threads?|topic|topics|viewtopic|forum|forums|questions?|discussion|discussions|t\/[^/]+)\b/i;
const VENDOR_PATH = /\/(pricing|prices?|cost|costs|rates?|services?|hire|quote|get-a-quote|order|plans?|solutions?|products?|vendors?)(\/|$|-|\.)/i;
const SEO_PATH = /(\/(blog|guide|guides|learn|resources|articles?|compare|comparison)\/|-vs-|\/best-|\/top-\d+|how-much-(does|do|should))/i;
const SEO_TITLE = /^(the )?(\d+ )?(best|top \d+|top ten|how much (does|do|should)|what is the cost|cost of|pricing for|\w+ vs\.? \w+)/i;
const VENDOR_TEXT = /(request a (free )?quote|get a (free )?quote|free quote|our (team|services|experts|designers|artists|specialists)|starting (at|from) \$|we (offer|provide|specialize|deliver)|contact us|order now|turnaround time|satisfaction guarantee|book a (call|demo)|price list|rate card|our pricing|per (design|file|logo|page)\b[^.]{0,40}\$)/i;
const FIRST_PERSON = /\b(i|i'm|i've|i'd|my|we|we're|we've|our|me)\b[^.?!]{0,80}\b(had|have|has|spend|spent|pay|paid|paying|use|used|using|tried|hate|wish|need|needed|do|did|does|manually|struggle|struggling|waste|wasted|charge|charged|quote|quoted|lose|lost)\b/i;

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
};

type Post = Pick<Evidence, "url" | "title" | "text" | "source">;

export function classifySource(p: Post): { kind: SourceKind; reason: string } {
  // the searches of public question sites and issue trackers return people talking
  if (p.source === "hn" || p.source === "stackexchange" || p.source === "github" || p.source === "local") return { kind: "first_hand", reason: "a person's own post" };
  const host = hostOf(p.url);
  const path = pathOf(p.url);
  if (LISTING_HOSTS.test(host)) return { kind: "listing", reason: `a freelancer or contractor listing (${host})` };
  if (COMMUNITY_HOSTS.test(host) || COMMUNITY_PATH.test(path)) return { kind: "first_hand", reason: "a community thread" };
  const talking = FIRST_PERSON.test(p.text);
  if (SEO_PATH.test(path) || SEO_TITLE.test(p.title.trim())) return { kind: "seo", reason: "a general article or comparison" };
  if (VENDOR_PATH.test(path) || VENDOR_TEXT.test(p.text)) return { kind: "vendor", reason: `a vendor's own price or services page (${host})` };
  if (talking) return { kind: "first_hand", reason: "someone describing what they do" };
  return { kind: "seo", reason: "not a person describing their own problem" };
}

export interface PainFilter<T> {
  kept: T[];
  dropped: { url: string; kind: SourceKind; reason: string }[];
}

/** Posts a person or operator wrote about their own work. Too few left and nothing is dropped (a sparse niche must still be searched), said so by `starved`. */
export function filterPainPosts<T extends Post>(posts: readonly T[], minKept = 3): PainFilter<T> & { starved: boolean } {
  const kept: T[] = [];
  const dropped: PainFilter<T>["dropped"] = [];
  for (const p of posts) {
    const c = classifySource(p);
    if (c.kind === "first_hand") kept.push(p);
    else dropped.push({ url: p.url, kind: c.kind, reason: c.reason });
  }
  if (kept.length < minKept) return { kept: [...posts], dropped: [], starved: dropped.length > 0 };
  return { kept, dropped, starved: false };
}

/** Money or time spent, paid or complained about: a figure, a price word, an hours complaint. */
const MONEY = /(\$\s?\d|\b\d+\s?(usd|dollars|bucks|eur|gbp)\b|\b(pay|pays|paid|paying|charge|charges|charged|charging|cost|costs|costing|price|prices|priced|pricing|expensive|cheap|afford|budget|fee|fees|subscription|license|licence|invoice|quote|quoted|rate|salary|worth it|overpriced)\b|\b\d+(\.\d+)?\s?(hours?|hrs?|minutes?|mins?|days?)\b[^.]{0,60}\b(a|per|each|every)\b|\b(hours?|days?|weeks?) (a|per|each|every) (week|month|day|job|file|client|order)\b)/i;

export const showsMoney = (text: string): boolean => MONEY.test(text);

/** Whether at least one of the posts an idea cites shows money or time being spent. */
export function citedPostShowsMoney(cited: readonly { id: string }[], posts: readonly Pick<Evidence, "id" | "text">[]): boolean {
  const byId = new Map(posts.map((p) => [p.id, p]));
  return cited.some((c) => {
    const post = byId.get(String(c.id).trim());
    return post !== undefined && showsMoney(post.text);
  });
}
