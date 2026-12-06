/**
 * Plan, then promote. A plan is a fixed list of operations for one stack profile, made without touching anything. It can be described (a dry run through the gateway, which also
 * checks every service is connected) and read by a person; it is only carried out by promoting it with the exact hash the person approved, so a plan changed after approval does
 * not run. Phase 1 plans target staging only. A step later in the list can use what an earlier one returned ({ $ref }), and a stored secret only ever by pointer.
 */
import { createHash } from "node:crypto";
import type { Gateway } from "./gateway.js";
import { buildProblems, schemaProblems } from "./baseline.js";
import { scanText } from "./scan.js";
import { chooseStack, IdeaNeeds, StackChoice, StackId, STACKS } from "./stacks.js";

/** The value an earlier step returned (a path like "license.url"), optionally with text added after it. */
export interface Ref {
  $ref: string;
  suffix?: string;
}
/** A stored secret by pointer; with $ref, the pointer is the name plus the earlier step's value (neon.dbUrl: + the project id). */
export interface VaultRef {
  $vault: string;
  $ref?: string;
}

export interface Step {
  id: string;
  provider: string;
  op: string;
  args: Record<string, unknown>;
  /** Run once for each item of an earlier step's list result (a path like "mail.records"); the item's fields are added to the arguments. */
  each?: string;
  /** What it is for, for the person reading the plan. */
  why: string;
}

export interface Plan {
  version: 1;
  name: string;
  stackId: StackId;
  /** Phase 1 only plans staging; production is a separate, later step. */
  target: "staging";
  reason: string;
  steps: Step[];
  /** Covers everything above; approval is of this value. */
  hash: string;
}

export interface PlanInput {
  /** The product's short name: lowercase letters, digits and dashes. It becomes the staging address. */
  name: string;
  needs: IdeaNeeds;
  /** A stack a model or person suggested; the rule may overrule a smaller one. */
  suggested?: string;
  files: Record<string, string>;
  workerScript: string;
  /** The database schema, for the two hosted profiles. */
  sql?: string;
  productName?: string;
  priceUsd?: number;
  /** A domain on the person's Cloudflare account to put the product on: its TLS is set to Full (Strict) with Always Use HTTPS. Without one the product stays on its free staging address. */
  zone?: string;
  /** A domain to send email from; without one no email domain is set up. */
  emailDomain?: string;
  /** Stored secrets, so a file that holds one is refused. */
  secrets?: readonly string[];
}

const NAME = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export const planHash = (p: Omit<Plan, "hash">): string => createHash("sha256").update(stable(p)).digest("hex").slice(0, 16);

export function buildPlan(i: PlanInput): Plan & { choice: StackChoice } {
  if (!NAME.test(i.name)) throw new Error("A product name is lowercase letters, digits and dashes, 3 to 40 characters.");
  const choice = chooseStack(i.needs, i.suggested);
  const stackId = choice.id;
  if (stackId !== "static-licensed" && !i.sql) throw new Error(`${STACKS[stackId].label} needs a database schema (sql).`);
  const texts = { ...i.files, "worker.js": i.workerScript, ...(i.sql ? { "schema.sql": i.sql } : {}) };
  for (const [file, text] of Object.entries(texts)) {
    const found = scanText(text, i.secrets ?? []);
    if (found.length) throw new Error(`${file} holds ${found.join(", ")}; take it out before this is planned.`);
  }
  const problems = [...buildProblems(stackId, i.files, i.workerScript), ...(i.sql ? schemaProblems(stackId, i.sql) : stackId === "static-licensed" ? [] : ["schema: none given."])];
  if (problems.length) throw new Error(`This does not meet the security baseline:\n- ${problems.join("\n- ")}`);
  const license = `${i.name}-license`;
  const steps: Step[] = [];
  const add = (s: Step): void => void steps.push(s);
  if (stackId === "cf-saas-lite") {
    add({ id: "db", provider: "cloudflare", op: "d1.create", args: { name: i.name }, why: "A D1 database for the app's data" });
    add({ id: "schema", provider: "cloudflare", op: "d1.migrate", args: { database: { $ref: "db.id" } as Ref, sql: i.sql }, why: "Create its tables" });
  }
  if (stackId === "pg-saas-full") {
    add({ id: "db", provider: "neon", op: "project.create", args: { name: i.name }, why: "A Postgres database for the app's data" });
    add({ id: "schema", provider: "neon", op: "migration.run", args: { project: { $ref: "db.id" } as Ref, sql: i.sql }, why: "Create its tables" });
  }
  if (stackId === "pg-saas-full") add({ id: "approle", provider: "neon", op: "role.create", args: { project: { $ref: "db.id" } as Ref, name: "app_user" }, why: "A least-privilege role for the service (cannot bypass row-level security, owns nothing); the migration ran as the owner" });
  add({ id: "site", provider: "cloudflare", op: "pages.deploy", args: { project: i.name, files: i.files }, why: `The page, at https://${i.name}.pages.dev` });
  add({ id: "license", provider: "cloudflare", op: "worker.deploy", args: { name: license, script: i.workerScript, ...(stackId === "cf-saas-lite" ? { d1: { $ref: "db.id" } as Ref } : {}) }, why: `The service behind the page, at https://${license}.workers.dev` });
  if (stackId !== "static-licensed") add({ id: "enckey", provider: "cloudflare", op: "worker.generateSecret", args: { name: license, key: "APP_ENCRYPTION_KEY" }, why: "A random 256-bit key for encrypting third-party tokens at rest, made in memory and kept only as the Worker's secret (never stored or shown)" });
  if (stackId === "pg-saas-full") add({ id: "dburl", provider: "cloudflare", op: "worker.setSecret", args: { name: license, key: "DATABASE_URL", value: { $vault: "neon.appDbUrl:", $ref: "db.id" } as VaultRef }, why: "Give the service the app_user database address (never the owner's), by pointer" });
  add({ id: "product", provider: "paddle", op: "product.create", args: { name: i.productName ?? i.name }, why: "The product to sell, in Paddle's sandbox" });
  if (i.priceUsd !== undefined) add({ id: "price", provider: "paddle", op: "price.create", args: { product: { $ref: "product.id" } as Ref, amountUsd: i.priceUsd }, why: `Its price, $${i.priceUsd}` });
  add({ id: "hook", provider: "paddle", op: "webhook.create", args: { url: { $ref: "license.url", suffix: "/paddle" } as Ref }, why: "Tell the service when a payment is made; Paddle's signing secret is kept in the store" });
  add({ id: "hooksecret", provider: "cloudflare", op: "worker.setSecret", args: { name: license, key: "PADDLE_WEBHOOK_SECRET", value: { $vault: "paddle.webhook_secret" } as VaultRef }, why: "Give the service the signing secret, by pointer, to check payments are real" });
  if (i.zone) {
    add({ id: "tls", provider: "cloudflare", op: "zone.setting", args: { zone: i.zone, setting: "ssl", value: "strict" }, why: `${i.zone}: Full (Strict) TLS` });
    add({ id: "https", provider: "cloudflare", op: "zone.setting", args: { zone: i.zone, setting: "always_use_https", value: "on" }, why: `${i.zone}: Always Use HTTPS` });
  }
  if (i.emailDomain) {
    add({ id: "mail", provider: "resend", op: "domain.verify", args: { domain: i.emailDomain }, why: `Send licence emails from ${i.emailDomain}` });
    add({ id: "maildns", provider: "cloudflare", op: "dns.add", args: { zone: i.emailDomain }, each: "mail.records", why: "Add the records that prove the email domain" });
  }
  const body = { version: 1 as const, name: i.name, stackId, target: "staging" as const, reason: choice.reason, steps };
  return { ...body, hash: planHash(body), choice };
}

const pathGet = (v: unknown, p: string): unknown => p.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), v);

/** Replaces refs with what earlier steps returned (or, for a description, with <step.field>) and vault pointers with their final form (or a [secret name] label). */
function fill(v: unknown, done: Record<string, unknown>, dry: boolean): unknown {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o.$ref === "string" && !("$vault" in o)) {
      const got = dry ? `<${o.$ref}>` : pathGet(done, o.$ref);
      if (got === undefined) throw new Error(`${o.$ref} was not returned by an earlier step.`);
      return `${String(got)}${typeof o.suffix === "string" ? o.suffix : ""}`;
    }
    if (typeof o.$vault === "string") {
      let key = o.$vault;
      if (typeof o.$ref === "string") {
        const got = dry ? `<${o.$ref}>` : pathGet(done, o.$ref);
        if (got === undefined) throw new Error(`${o.$ref} was not returned by an earlier step.`);
        key += String(got);
      }
      return dry ? `[secret ${key}]` : { $vault: key };
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, fill(x, done, dry)]));
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, done, dry));
  return v;
}

/** Whether the plan is unchanged since it was hashed and every step is one its profile allows. */
export function checkPlan(plan: Plan): string | undefined {
  const body = { version: plan.version, name: plan.name, stackId: plan.stackId, target: plan.target, reason: plan.reason, steps: plan.steps };
  if (planHash(body) !== plan.hash) return "The plan was changed after it was made.";
  if (plan.target !== "staging") return "Only staging can be promoted here.";
  const stack = STACKS[plan.stackId];
  if (!stack) return `${plan.stackId} is not a stack.`;
  const off = plan.steps.find((s) => !stack.ops.includes(`${s.provider}.${s.op}`));
  return off ? `${off.provider}.${off.op} is not allowed on ${stack.label}.` : undefined;
}

export interface Described {
  ok: boolean;
  problem?: string;
  steps: { id: string; call: string; why: string; outcome: "described" | "refused"; reason?: string }[];
}

/** A dry run: every step goes through the gateway as a description, so nothing is made, and a service that is not connected is found now. */
export async function describePlan(plan: Plan, gw: Gateway): Promise<Described> {
  const bad = checkPlan(plan);
  if (bad) return { ok: false, problem: bad, steps: [] };
  const steps: Described["steps"] = [];
  for (const s of plan.steps) {
    const args = fill(s.args, {}, true) as Record<string, unknown>;
    const r = await gw.call(s.provider, s.op, args, { dryRun: true });
    steps.push({ id: s.id, call: `${s.provider}.${s.op}${s.each ? ` (for each of ${s.each})` : ""}`, why: s.why, outcome: r.ok ? "described" : "refused", ...(r.ok ? {} : { reason: r.reason }) });
  }
  return { ok: steps.every((s) => s.outcome === "described"), steps };
}

export type Promoted = { ok: true; results: Record<string, unknown> } | { ok: false; reason: string; failedAt?: string; done: string[] };

/** Carries the plan out, only if the person approved this exact plan. Stops at the first step that fails and says what was already done. */
export async function promotePlan(plan: Plan, approvedHash: string, gw: Gateway): Promise<Promoted> {
  if (approvedHash !== plan.hash) return { ok: false, reason: "The approval is for a different plan.", done: [] };
  const bad = checkPlan(plan);
  if (bad) return { ok: false, reason: bad, done: [] };
  const results: Record<string, unknown> = {};
  const done: string[] = [];
  for (const s of plan.steps) {
    let calls: Record<string, unknown>[];
    try {
      if (s.each) {
        const list = pathGet(results, s.each);
        if (!Array.isArray(list)) throw new Error(`${s.each} was not a list.`);
        calls = list.map((item) => ({ ...(fill(s.args, results, false) as Record<string, unknown>), ...(item as Record<string, unknown>) }));
      } else calls = [fill(s.args, results, false) as Record<string, unknown>];
    } catch (err) {
      return { ok: false, reason: (err as Error).message, failedAt: s.id, done };
    }
    const out: unknown[] = [];
    for (const a of calls) {
      const r = await gw.call(s.provider, s.op, a);
      if (!r.ok) return { ok: false, reason: r.reason, failedAt: s.id, done };
      out.push(r.result);
    }
    results[s.id] = s.each ? out : out[0];
    done.push(s.id);
  }
  return { ok: true, results };
}
