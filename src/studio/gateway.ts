/**
 * The one door to every service. A model or a plan never holds a token or calls a service itself: it names an operation, and the gateway decides.
 * In order, a call is refused if the switch is engaged, the service or operation is not on the list, the service is not connected, an argument is a stored secret written out
 * (a pointer { "$vault": "service.key" } is the only way to use one, and it is resolved here, just before the call), or the money it could cost would go over the cap.
 * A dry run does the reads and only describes the changes. A secret a service hands back (a webhook secret, a connection string) goes into the store, not into the result.
 * Every outcome is written to the audit log.
 */
import { AuditLog } from "./audit.js";
import { KillSwitch } from "./killSwitch.js";
import { mask, SecretStore } from "./secrets.js";

export interface OpContext {
  /** Everything the store holds for this service. */
  cred: Record<string, string>;
}

export interface OpResult {
  result: unknown;
  /** Secrets the service handed back, to be stored under this service's name. */
  store?: Record<string, string>;
}

export interface OpSpec {
  /** Changes something (creates, deploys, sends): a dry run only describes it. */
  mutating: boolean;
  /** The most this call could cost, in dollars; free tiers are 0. */
  costUsd: number;
  run(args: Record<string, unknown>, ctx: OpContext): OpResult | Promise<OpResult>;
}

export interface Provider {
  id: string;
  /** A public service that needs no token (a lookup of public records): it is still logged and stopped by the kill switch. */
  noCredentials?: boolean;
  ops: Record<string, OpSpec>;
}

export type CallResult = { ok: true; result: unknown; planned?: boolean } | { ok: false; reason: string };

export interface GatewayOptions {
  providers: readonly Provider[];
  store: SecretStore;
  audit: AuditLog;
  kill: KillSwitch;
  /** The most all calls together may cost. */
  capUsd?: number;
  /** Mutating calls are described, not made. */
  dryRun?: boolean;
}

/** { $vault: "service.key" }, optionally with text to put before and after the value (a line of a config file that holds a public value). */
const isPointer = (v: unknown): v is { $vault: string; prefix?: string; suffix?: string } =>
  typeof v === "object" && v !== null && typeof (v as { $vault?: unknown }).$vault === "string" && Object.keys(v).every((k) => k === "$vault" || k === "prefix" || k === "suffix");

export class Gateway {
  private spent = 0;
  constructor(private readonly o: GatewayOptions) {}

  get spentUsd(): number {
    return this.spent;
  }

  /** The pointers in the arguments, replaced by their values; and the arguments with every pointer left as written, for the log. */
  private resolve(provider: string, args: Record<string, unknown>): { real: Record<string, unknown>; shown: unknown } | { error: string } {
    const secrets = this.o.store.values();
    const walk = (v: unknown, resolveIt: boolean): unknown => {
      if (isPointer(v)) {
        if (!resolveIt) return v;
        const [p, ...rest] = v.$vault.split(".");
        // a full-access key (admin_...) stays with its own service: it is never handed to another one (a Worker secret, a page file)
        if (rest.some((r) => r.startsWith("admin_")) && p !== provider) throw new Error(`${v.$vault} is a full-access key and can only be used in calls to ${p}.`);
        const value = p && rest.length ? this.o.store.get(p, rest.join(".")) : undefined;
        if (value === undefined) throw new Error(`The secret ${v.$vault} is not stored.`);
        return `${v.prefix ?? ""}${value}${v.suffix ?? ""}`;
      }
      if (typeof v === "string") {
        if (secrets.some((s) => v.includes(s))) throw new Error("An argument contains a stored secret written out. Use a { $vault } pointer instead.");
        return v;
      }
      if (Array.isArray(v)) return v.map((x) => walk(x, resolveIt));
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, resolveIt)]));
      return v;
    };
    try {
      walk(args, false);
      return { real: walk(args, true) as Record<string, unknown>, shown: args };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  async call(provider: string, op: string, args: Record<string, unknown> = {}, opts: { dryRun?: boolean } = {}): Promise<CallResult> {
    const deny = (reason: string): CallResult => {
      this.o.audit.record({ provider, op, outcome: "denied", reason, args });
      return { ok: false, reason };
    };
    const stopped = this.o.kill.engaged();
    if (stopped) return deny(`All calls are stopped: ${stopped}`);
    const p = this.o.providers.find((x) => x.id === provider);
    if (!p) return deny(`${provider} is not a service this studio uses.`);
    const spec = Object.prototype.hasOwnProperty.call(p.ops, op) ? p.ops[op] : undefined;
    if (!spec) return deny(`${provider}.${op} is not an allowed operation.`);
    const cred = this.o.store.credentials(provider);
    if (Object.keys(cred).length === 0 && !p.noCredentials) return deny(`${provider} is not connected: no token is stored for it.`);
    const r = this.resolve(provider, args);
    if ("error" in r) return deny(r.error);
    if (this.o.capUsd !== undefined && this.spent + spec.costUsd > this.o.capUsd) return deny(`This could cost $${spec.costUsd.toFixed(2)}, which would go over the $${this.o.capUsd.toFixed(2)} cap.`);
    if ((opts.dryRun ?? this.o.dryRun) && spec.mutating) {
      this.o.audit.record({ provider, op, outcome: "planned", args: r.shown });
      return { ok: true, result: { planned: `${provider}.${op}`, args: r.shown }, planned: true };
    }
    try {
      const out = await spec.run(r.real, { cred });
      for (const [k, v] of Object.entries(out.store ?? {})) this.o.store.set(provider, k, v);
      this.spent += spec.costUsd;
      const secrets = this.o.store.values();
      const result = JSON.parse(mask(JSON.stringify(out.result ?? null), secrets)) as unknown;
      this.o.audit.record({ provider, op, outcome: "ok", args: r.shown, costUsd: spec.costUsd });
      return { ok: true, result };
    } catch (err) {
      const reason = mask(String((err as Error).message ?? err), this.o.store.values()).slice(0, 300);
      this.o.audit.record({ provider, op, outcome: "failed", reason, args: r.shown });
      return { ok: false, reason };
    }
  }
}
