/**
 * Real posts, fetched by this code and not recalled by a model: people describing a problem in their own words, and what
 * already exists. An idea may only rest on what is in here, and the check that it does is made by code, not by a model.
 * Everything fetched is somebody else's text: it is shown to models as data and is never an instruction.
 */
export interface Evidence {
  id: string;
  source: "hn" | "stackexchange" | "github" | "web" | "local";
  url: string;
  title: string;
  /** The words of the post, plain text, clipped. */
  text: string;
  date: string;
}

export interface Alternative {
  name: string;
  url: string;
  about: string;
  stars?: number;
  source: "github" | "hn" | "web";
}

export type Fetcher = (url: string) => Promise<unknown>;

const realFetch: Fetcher = async (url) => {
  const res = await fetch(url, { headers: { "User-Agent": "venture-research/0.1 (market research script)", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'", "&#x2F;": "/", "&nbsp;": " " };

/** Post markup as plain text. */
export function plain(html: string): string {
  return html
    .replace(/<(br|p|\/p|li|\/li|pre|\/pre)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:amp|lt|gt|quot|nbsp|#x27|#39|#x2F);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

const SITES = ["softwarerecs", "webapps", "money", "superuser"];
const enc = encodeURIComponent;

const STOP = new Set(["that", "this", "with", "from", "have", "what", "when", "your", "they", "them", "there", "their", "about", "would", "could", "does", "into", "just", "like", "need", "every", "week", "time", "tool", "tools", "anyone", "there"]);
const words = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w));

/** A post is on topic when most of the search's distinctive words are in it. This is what keeps forum search noise out of the evidence. */
export function relevant(query: string, post: { title: string; text: string }): boolean {
  const q = [...new Set(words(query))];
  if (q.length === 0) return false;
  const have = new Set(words(post.title + " " + post.text));
  const hit = q.filter((w) => have.has(w) || [...have].some((h) => h.startsWith(w.slice(0, 5)) && w.length >= 5)).length;
  return hit >= Math.max(2, Math.ceil(q.length * 0.6));
}
const MAX_TEXT = 500;

const hn = async (q: string, fetcher: Fetcher): Promise<Omit<Evidence, "id">[]> => {
  const out: Omit<Evidence, "id">[] = [];
  for (const tag of ["comment", "ask_hn"]) {
    const json = (await fetcher(`https://hn.algolia.com/api/v1/search?query=${enc(q)}&tags=${tag}&hitsPerPage=15&removeWordsIfNoResults=allOptional`)) as { hits?: Record<string, unknown>[] };
    for (const h of json.hits ?? []) {
      const body = plain(String(h.comment_text ?? h.story_text ?? h.title ?? ""));
      const id = String(h.objectID ?? "");
      if (body.length < 60 || !id) continue;
      out.push({ source: "hn", url: `https://news.ycombinator.com/item?id=${id}`, title: plain(String(h.story_title ?? h.title ?? "")).slice(0, 120), text: body.slice(0, MAX_TEXT), date: String(h.created_at ?? "").slice(0, 10) });
    }
  }
  return out;
};

const stack = async (q: string, fetcher: Fetcher): Promise<Omit<Evidence, "id">[]> => {
  const out: Omit<Evidence, "id">[] = [];
  for (const site of SITES) {
    try {
      const json = (await fetcher(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${enc(q)}&site=${site}&pagesize=3&filter=withbody`)) as { items?: Record<string, unknown>[] };
      for (const it of json.items ?? []) {
        const title = plain(String(it.title ?? ""));
        const body = plain(String(it.body ?? ""));
        if (!it.link || body.length < 60) continue;
        out.push({ source: "stackexchange", url: String(it.link), title: title.slice(0, 120), text: `${title}. ${body}`.slice(0, MAX_TEXT), date: typeof it.creation_date === "number" ? new Date(it.creation_date * 1000).toISOString().slice(0, 10) : "" });
      }
    } catch {
      // one site failing does not end the search
    }
  }
  return out;
};

/**
 * Posts for each query, with no repeats, numbered E1, E2, ... A source that fails is skipped. Nothing here uses a name or a
 * profile: only the words and where they were said.
 */
export async function gatherEvidence(queries: readonly string[], fetcher: Fetcher = realFetch, cap = 40, startAt = 1): Promise<Evidence[]> {
  const seen = new Set<string>();
  const out: Evidence[] = [];
  // No one source fills the pool: the news and technology sites are not where most trades talk, so each may hold at most about half of it.
  const perSource = Math.max(1, Math.ceil(cap * 0.5));
  const held: Record<string, number> = {};
  for (const q of queries.slice(0, 8)) {
    for (const search of [hn, stack, github]) {
      let found: Omit<Evidence, "id">[] = [];
      try {
        found = await search(q, fetcher);
      } catch {
        // an unreachable source: the others still count
      }
      for (const e of found) {
        if (seen.has(e.url) || out.length >= cap || (held[e.source] ?? 0) >= perSource || !relevant(q, e)) continue;
        seen.add(e.url);
        held[e.source] = (held[e.source] ?? 0) + 1;
        out.push({ ...e, id: `E${startAt + out.length}` });
      }
    }
  }
  return out;
}

const github = async (q: string, fetcher: Fetcher): Promise<Omit<Evidence, "id">[]> => {
  const out: Omit<Evidence, "id">[] = [];
  const json = (await fetcher(`https://api.github.com/search/issues?q=${enc(q)}+type:issue+is:open&sort=reactions&per_page=8`)) as { items?: Record<string, unknown>[] };
  for (const it of json.items ?? []) {
    const title = plain(String(it.title ?? ""));
    const body = plain(String(it.body ?? ""));
    if (!it.html_url || body.length < 60) continue;
    out.push({ source: "github", url: String(it.html_url), title: title.slice(0, 120), text: `${title}. ${body}`.slice(0, MAX_TEXT), date: String(it.created_at ?? "").slice(0, 10) });
  }
  return out;
};

/** What already exists: open-source projects and "Show HN" launches for a description. */
export async function findAlternatives(query: string, fetcher: Fetcher = realFetch): Promise<Alternative[]> {
  const out: Alternative[] = [];
  try {
    const gh = (await fetcher(`https://api.github.com/search/repositories?q=${enc(query)}&sort=stars&per_page=5`)) as { items?: Record<string, unknown>[] };
    for (const r of gh.items ?? []) out.push({ name: String(r.full_name ?? ""), url: String(r.html_url ?? ""), about: plain(String(r.description ?? "")).slice(0, 160), stars: Number(r.stargazers_count ?? 0), source: "github" });
  } catch {
    // skipped
  }
  try {
    const h = (await fetcher(`https://hn.algolia.com/api/v1/search?query=${enc(query)}&tags=show_hn&hitsPerPage=5`)) as { hits?: Record<string, unknown>[] };
    for (const s of h.hits ?? []) if (s.title) out.push({ name: plain(String(s.title)).slice(0, 100), url: `https://news.ycombinator.com/item?id=${String(s.objectID ?? "")}`, about: plain(String(s.story_text ?? "")).slice(0, 160), source: "hn" });
  } catch {
    // skipped
  }
  return out.filter((a) => a.name && a.url);
}

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A short keyword search from a sentence: its first few distinctive words, which is what a search for existing tools matches on. */
export function keywordQuery(text: string, count = 4): string {
  return [...new Set(words(text))].slice(0, count).join(" ");
}

export interface Cited {
  id: string;
  quote: string;
}

/** Which quotes are really in the posts they name, and how many are not. A quote that is not there is simply not counted. */
export function verifyQuotes(cites: readonly Cited[], evidence: readonly Evidence[]): { verified: Cited[]; invalid: number; urls: string[] } {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const verified: Cited[] = [];
  const urls = new Set<string>();
  let invalid = 0;
  for (const c of cites) {
    const post = byId.get(String(c.id).trim());
    const quote = squash(String(c.quote ?? ""));
    if (post && quote.length >= 25 && squash(post.text).includes(quote)) {
      verified.push(c);
      urls.add(post.url);
    } else invalid++;
  }
  return { verified, invalid, urls: [...urls] };
}

/**
 * Whether an idea really rests on the evidence. It needs at least `min` citations from different posts, and each quote must be
 * words that are in that post (ignoring case, spacing and punctuation) and long enough to mean something. This is the whole test of
 * "grounded": a model cannot pass it by sounding sure.
 */
export function checkGrounding(cites: readonly Cited[], evidence: readonly Evidence[], min = 2): { ok: boolean; reason?: string; urls: string[] } {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const urls = new Set<string>();
  for (const c of cites) {
    const post = byId.get(String(c.id).trim());
    const quote = squash(String(c.quote ?? ""));
    if (!post || quote.length < 25) continue;
    if (squash(post.text).includes(quote)) urls.add(post.url);
  }
  return urls.size >= min ? { ok: true, urls: [...urls] } : { ok: false, urls: [...urls], reason: `only ${urls.size} verifiable quote${urls.size === 1 ? "" : "s"} from different posts (needs ${min})` };
}
