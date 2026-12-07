/**
 * Picking a name by its domains. Each idea comes with the Inventor's name and two alternatives. Names that follow the naming conventions are looked up (RDAP, through the
 * studio gateway); the one whose primary domain is free comes first, then one whose answer is unknown, and a taken one last, with the Inventor's own order breaking ties.
 * The result is kept with the idea (so it reaches candidates.json, SUMMARY.md and the idea's identity file). It is all plain code: no model is asked again.
 */
import os from "node:os";
import path from "node:path";
import { AuditLog } from "../studio/audit.js";
import { Gateway } from "../studio/gateway.js";
import { KillSwitch } from "../studio/killSwitch.js";
import { rdapProvider, type DomainStatus } from "../studio/rdap.js";
import { SecretStore } from "../studio/secrets.js";
import { domainLabel, namingProblems, type Conventions } from "./naming.js";

export type { DomainStatus };

export interface DomainResult {
  domain: string;
  status: DomainStatus;
  note?: string;
}

/** What was looked up for an idea's name, kept with it. */
export interface NameCheck {
  name: string;
  /** The primary domain's answer for each name that was weighed, in the Inventor's order. */
  considered: { name: string; status: DomainStatus | "not checked"; problems: string[] }[];
  domains: DomainResult[];
  checkedAt: string;
}

export type DomainLookup = (domain: string) => Promise<{ status: DomainStatus; note?: string }>;

/** A lookup through the gateway at ~/.yimpim (the same audit log and kill switch the studio uses). Anything that goes wrong is "unknown". */
export function gatewayLookup(home: string = process.env.YIMPIM_HOME || os.homedir()): DomainLookup {
  const dir = path.join(home, ".yimpim");
  let gw: Gateway | undefined;
  const open = (): Gateway => {
    if (gw) return gw;
    const store = new SecretStore(path.join(dir, "secrets.json"));
    const audit = new AuditLog(path.join(dir, "audit.log"), () => store.values());
    gw = new Gateway({ providers: [rdapProvider({ cacheFile: path.join(dir, "rdap-dns.json") })], store, audit, kill: new KillSwitch(path.join(dir, "KILL")) });
    return gw;
  };
  return async (domain) => {
    try {
      const r = await open().call("rdap", "lookup", { domain });
      if (!r.ok) return { status: "unknown", note: r.reason.slice(0, 100) };
      const a = r.result as { status?: DomainStatus; note?: string };
      return { status: a.status === "available" || a.status === "registered" ? a.status : "unknown", ...(a.note ? { note: a.note } : {}) };
    } catch (err) {
      return { status: "unknown", note: (err as Error).message.slice(0, 100) };
    }
  };
}

const RANK: Record<DomainStatus, number> = { available: 0, unknown: 1, registered: 2 };

/** Looks a name up on each ending. */
export async function checkDomains(name: string, c: Conventions, lookup: DomainLookup): Promise<DomainResult[]> {
  const label = domainLabel(name);
  if (label.length < 2) return c.tlds.map((t) => ({ domain: `${label}${t}`, status: "unknown" as const, note: "too short to look up" }));
  return Promise.all(
    c.tlds.map(async (t) => {
      const r = await lookup(`${label}${t}`);
      return { domain: `${label}${t}`, status: r.status, ...(r.note ? { note: r.note } : {}) };
    })
  );
}

export interface Nameable {
  name: string;
  nameAlternatives?: string[];
  nameCheck?: NameCheck;
}

/**
 * Chooses each idea's name from its own and its alternatives. Without a lookup (offline, or not wired) only the conventions are applied. A name that breaks the conventions is
 * used only when none of the idea's names follow them, and `log` says so.
 */
export async function chooseNames<T extends Nameable>(ideas: T[], c: Conventions, lookup: DomainLookup | undefined, log: (line: string) => void = () => undefined): Promise<T[]> {
  const out: T[] = [];
  for (const idea of ideas) {
    const seen = new Set<string>();
    const names = [idea.name, ...(idea.nameAlternatives ?? [])].map((n) => n.replace(/\s+/g, " ").trim()).filter((n) => n && !seen.has(domainLabel(n)) && seen.add(domainLabel(n)));
    const weighed = names.map((n) => ({ name: n, problems: namingProblems(n, c) }));
    const fine = weighed.filter((w) => w.problems.length === 0);
    if (fine.length === 0) log(`[VENTURE] "${idea.name}" breaks the naming rules (${weighed[0]?.problems.join("; ")}) and no alternative follows them, so it keeps that name.`);
    const pool = fine.length ? fine : weighed.slice(0, 1);
    let status = new Map<string, DomainStatus>();
    if (lookup && domainLabel(pool[0]!.name).length >= 2) {
      const first = await Promise.all(pool.map(async (p) => [p.name, (await lookup(`${domainLabel(p.name)}${c.tlds[0]}`)).status] as const));
      status = new Map(first);
    }
    const best = [...pool].sort((a, b) => RANK[status.get(a.name) ?? "unknown"] - RANK[status.get(b.name) ?? "unknown"])[0]!;
    const rest = { ...idea, name: best.name } as T & { nameAlternatives?: string[] };
    delete rest.nameAlternatives;
    if (lookup) {
      const domains = await checkDomains(best.name, c, lookup);
      rest.nameCheck = { name: best.name, considered: weighed.map((w) => ({ name: w.name, status: status.get(w.name) ?? "not checked", problems: w.problems })), domains, checkedAt: new Date().toISOString() };
      if (best.name !== idea.name) log(`[VENTURE] "${idea.name}" renamed "${best.name}": ${status.get(idea.name) === "registered" ? `${domainLabel(idea.name)}${c.tlds[0]} is taken` : "it follows the naming rules better"}.`);
    } else if (best.name !== idea.name) log(`[VENTURE] "${idea.name}" renamed "${best.name}" to follow the naming rules.`);
    out.push(rest);
  }
  return out;
}

/** A line per domain for SUMMARY.md and the phone. */
export const domainLine = (d: DomainResult): string => `${d.domain} ${d.status === "available" ? "free" : d.status === "registered" ? "taken" : "unknown"}`;
