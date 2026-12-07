/**
 * Domain availability by RDAP, through the gateway (so it is logged and the kill switch stops it). IANA publishes which RDAP server answers for each ending
 * (https://data.iana.org/rdap/dns.json); that file is kept in the person's home folder for a week. A lookup answers 200 = registered, 404 = available, and anything else
 * (an ending with no RDAP server, a rate limit, a network or server error) = unknown, so an offline or throttled run never fails. Only https is used, and only to IANA's file and
 * to the servers that file names.
 */
import fs from "node:fs";
import path from "node:path";
import type { Provider } from "./gateway.js";

export const IANA_BOOTSTRAP = "https://data.iana.org/rdap/dns.json";
export type DomainStatus = "registered" | "available" | "unknown";
export interface DomainAnswer {
  domain: string;
  status: DomainStatus;
  /** Why the answer is unknown, or which server answered. */
  note?: string;
}

interface Bootstrap {
  fetchedAt: number;
  services: [string[], string[]][];
}

const WEEK = 7 * 24 * 3600 * 1000;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.][a-z]{2,24}$/;

export interface RdapOptions {
  /** Where the IANA file is kept. */
  cacheFile: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export function rdapProvider(o: RdapOptions): Provider {
  const doFetch = o.fetchFn ?? fetch;
  const now = o.now ?? Date.now;
  const timeout = o.timeoutMs ?? 8000;
  const get = (url: string): Promise<Response> => doFetch(url, { redirect: "manual", headers: { accept: "application/rdap+json, application/json" }, signal: AbortSignal.timeout(timeout) });

  const bootstrap = async (): Promise<Bootstrap | null> => {
    let cached: Bootstrap | null = null;
    try {
      const c = JSON.parse(fs.readFileSync(o.cacheFile, "utf8")) as Bootstrap;
      if (Array.isArray(c.services) && typeof c.fetchedAt === "number") cached = c;
    } catch {
      cached = null;
    }
    if (cached && now() - cached.fetchedAt < WEEK) return cached;
    try {
      const res = await get(IANA_BOOTSTRAP);
      if (!res.ok) return cached;
      const body = (await res.json()) as { services?: unknown };
      const services = (Array.isArray(body.services) ? body.services : []).filter((s): s is [string[], string[]] => Array.isArray(s) && Array.isArray(s[0]) && Array.isArray(s[1]));
      if (services.length === 0) return cached;
      const fresh: Bootstrap = { fetchedAt: now(), services };
      fs.mkdirSync(path.dirname(o.cacheFile), { recursive: true });
      fs.writeFileSync(o.cacheFile, JSON.stringify(fresh));
      return fresh;
    } catch {
      // offline: an old copy still says which server to ask
      return cached;
    }
  };

  return {
    id: "rdap",
    noCredentials: true,
    ops: {
      lookup: {
        mutating: false,
        costUsd: 0,
        async run(args) {
          const domain = String(args.domain ?? "").toLowerCase();
          const unknown = (note: string): { result: DomainAnswer } => ({ result: { domain, status: "unknown", note } });
          if (!DOMAIN.test(domain)) return unknown("not a domain name");
          const tld = domain.slice(domain.lastIndexOf(".") + 1);
          const boot = await bootstrap();
          if (!boot) return unknown("the IANA list of RDAP servers could not be read");
          const bases = boot.services.find(([tlds]) => tlds.map((t) => t.toLowerCase()).includes(tld))?.[1].filter((u) => /^https:\/\//i.test(u));
          if (!bases?.length) return unknown(`.${tld} has no RDAP server (unsupported ending)`);
          const hosts = new Set(boot.services.flatMap(([, urls]) => urls.map((u) => { try { return new URL(u).host; } catch { return ""; } })));
          let url = `${bases[0]!.replace(/\/?$/, "/")}domain/${domain}`;
          try {
            for (let hop = 0; hop < 3; hop++) {
              const res = await get(url);
              if (res.status === 200) return { result: { domain, status: "registered", note: new URL(url).host } };
              if (res.status === 404) return { result: { domain, status: "available", note: new URL(url).host } };
              const to = res.headers.get("location");
              if (res.status >= 300 && res.status < 400 && to) {
                const next = new URL(to, url);
                if (next.protocol !== "https:" || !hosts.has(next.host)) return unknown(`redirected to ${next.host}, which is not an RDAP server from the IANA list`);
                url = next.toString();
                continue;
              }
              return unknown(res.status === 429 ? "rate limited (429)" : `HTTP ${res.status}`);
            }
            return unknown("too many redirects");
          } catch (err) {
            return unknown(`network error: ${(err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message.slice(0, 80)}`);
          }
        },
      },
    },
  };
}
