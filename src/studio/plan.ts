/**
 * Plan, then promote. A plan is a fixed list of operations for one stack profile, made without touching anything. It can be described (a dry run through the gateway, which also
 * checks every service is connected) and read by a person; it is only carried out by promoting it with the exact hash the person approved, so a plan changed after approval does
 * not run. Phase 1 plans target staging only. A step later in the list can use what an earlier one returned ({ $ref }), and a stored secret only ever by pointer.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Gateway } from "./gateway.js";
import { assetProblems, buildProblems, hygiene, schemaProblems } from "./baseline.js";
import { PROCESSED_WEBHOOKS_SQL } from "./templates/licenceWorker.js";
import { scanText } from "./scan.js";
import { chooseStack, IdeaNeeds, StackChoice, StackId, STACKS } from "./stacks.js";

/** The value an earlier step returned (a path like "license.url"), optionally with text added after it. */
export interface Ref {
  $ref: string;
  /** Text put before and after the value: how a small public file (a line of config) is made from it. */
  prefix?: string;
  suffix?: string;
}
/** A stored secret by pointer; with $ref, the pointer is the name plus the earlier step's value (neon.dbUrl: + the project id). */
export interface VaultRef {
  $vault: string;
  $ref?: string;
  prefix?: string;
  suffix?: string;
}

/** A file whose text is made at promotion time from a value an earlier step returned, or from a stored value that is public by design. */
export type GeneratedFile = Ref | VaultRef;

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
  /** The page's files. Each is its text, or a GeneratedFile made at promotion time (a public key, a price id, the checkout client token). */
  files: Record<string, string | GeneratedFile>;
  workerScript: string;
  /** For a product bought once and unlocked with a signed key: the licence service is set up with these. Needed on the static profile. */
  licence?: {
    productId: string;
    /** The key's first part, e.g. "CRSV1". */
    keyPrefix: string;
    /** The From address on the licence email; its domain is emailDomain. */
    mailFrom: string;
    productName: string;
  };
  /** The database schema, for the two hosted profiles. */
  sql?: string;
  productName?: string;
  priceUsd?: number;
  /** A domain on the person's Cloudflare account to put the product on: its TLS is set to Full (Strict) with Always Use HTTPS. Without one the product stays on its free staging address. */
  zone?: string;
  /** A domain to send email from; without one no email domain is set up. */
  emailDomain?: string;
  /** The zone on the person's Cloudflare account that emailDomain's records are added to (e.g. the parent domain of mail.example.com). */
  emailZone?: string;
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
  if (stackId === "static-licensed" && !i.licence) throw new Error("A product on the static profile is bought once and unlocked with a key: it needs the licence settings.");
  if (stackId !== "static-licensed" && !i.sql) throw new Error(`${STACKS[stackId].label} needs a database schema (sql).`);
  // the static profile keeps one thing: which payment notices were already handled
  const sql = i.sql ?? (stackId === "static-licensed" ? PROCESSED_WEBHOOKS_SQL : undefined);
  const generated = Object.entries(i.files).filter(([, v]) => typeof v !== "string");
  const plain = Object.fromEntries(Object.entries(i.files).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  const texts: Record<string, string> = { ...plain, "worker.js": i.workerScript, ...(sql ? { "schema.sql": sql } : {}) };
  for (const [file, text] of Object.entries(texts)) {
    const found = scanText(text, i.secrets ?? []);
    if (found.length) throw new Error(`${file} holds ${found.join(", ")}; take it out before this is planned.`);
  }
  for (const [file, v] of generated) {
    const g = v as GeneratedFile;
    for (const part of [g.prefix, g.suffix]) if (part && scanText(part, i.secrets ?? []).length) throw new Error(`${file} holds a secret in its text; take it out before this is planned.`);
  }
  const problems = [...assetProblems(plain, generated.map(([f]) => f)), ...hygiene(plain).errors, ...buildProblems(stackId, plain, i.workerScript), ...(sql ? schemaProblems(stackId, sql) : ["schema: none given."])];
  if (problems.length) throw new Error(`This does not meet the security baseline:\n- ${problems.join("\n- ")}`);
  const license = `${i.name}-license`;
  const steps: Step[] = [];
  const add = (s: Step): void => void steps.push(s);
  if (stackId !== "pg-saas-full") {
    add({ id: "db", provider: "cloudflare", op: "d1.create", args: { name: i.name }, why: stackId === "static-licensed" ? "A D1 database that holds only the ids of payment notices already handled" : "A D1 database for the app's data" });
    add({ id: "schema", provider: "cloudflare", op: "d1.migrate", args: { database: { $ref: "db.id" } as Ref, sql }, why: "Create its tables" });
  } else {
    add({ id: "db", provider: "neon", op: "project.create", args: { name: i.name }, why: "A Postgres database for the app's data" });
    add({ id: "schema", provider: "neon", op: "migration.run", args: { project: { $ref: "db.id" } as Ref, sql }, why: "Create its tables" });
    add({ id: "approle", provider: "neon", op: "role.create", args: { project: { $ref: "db.id" } as Ref, name: "app_user" }, why: "A least-privilege role for the service (cannot bypass row-level security, owns nothing); the migration ran as the owner" });
  }
  const vars = i.licence ? { PRODUCT_ID: i.licence.productId, KEY_PREFIX: i.licence.keyPrefix, PADDLE_ENV: "sandbox", MAIL_FROM: i.licence.mailFrom, PRODUCT_NAME: i.licence.productName } : undefined;
  add({
    id: "license",
    provider: "cloudflare",
    op: "worker.deploy",
    args: { name: license, script: i.workerScript, ...(stackId !== "pg-saas-full" ? { d1: { $ref: "db.id" } as Ref } : {}), ...(vars ? { vars } : {}) },
    why: `The service behind the page, at https://${license}.<your workers.dev address>`,
  });
  if (i.licence) {
    add({ id: "licensekey", provider: "cloudflare", op: "worker.generateKeypair", args: { name: license, key: "LICENSE_SIGNING_KEY" }, why: "An Ed25519 signing key made in memory: the private half goes only into the Worker as a secret, the public half goes into the page so it can check keys offline" });
    add({ id: "paddlekey", provider: "cloudflare", op: "worker.setSecret", args: { name: license, key: "PADDLE_API_KEY", value: { $vault: "paddle.api_key" } as VaultRef }, why: "Lets the service look up who paid (by pointer; the sandbox key)" });
    add({ id: "resendkey", provider: "cloudflare", op: "worker.setSecret", args: { name: license, key: "RESEND_API_KEY", value: { $vault: "resend.api_key" } as VaultRef }, why: "Lets the service send the licence email (by pointer)" });
  }
  if (stackId !== "static-licensed") add({ id: "enckey", provider: "cloudflare", op: "worker.generateSecret", args: { name: license, key: "APP_ENCRYPTION_KEY" }, why: "A random 256-bit key for encrypting third-party tokens at rest, made in memory and kept only as the Worker's secret (never stored or shown)" });
  if (stackId === "pg-saas-full") add({ id: "dburl", provider: "cloudflare", op: "worker.setSecret", args: { name: license, key: "DATABASE_URL", value: { $vault: "neon.appDbUrl:", $ref: "db.id" } as VaultRef }, why: "Give the service the app_user database address (never the owner's), by pointer" });
  add({ id: "product", provider: "paddle", op: "product.create", args: { name: i.productName ?? i.name }, why: "The product to sell, in Paddle's sandbox" });
  if (i.priceUsd !== undefined) add({ id: "price", provider: "paddle", op: "price.create", args: { product: { $ref: "product.id" } as Ref, amountUsd: i.priceUsd }, why: `Its price, $${i.priceUsd}` });
  add({ id: "hook", provider: "paddle", op: "webhook.create", args: { url: { $ref: "license.url", suffix: "/webhooks/paddle" } as Ref }, why: "Tell the service when a payment is made; Paddle's signing secret is kept in the store" });
  add({ id: "hooksecret", provider: "cloudflare", op: "worker.setSecret", args: { name: license, key: "PADDLE_WEBHOOK_SECRET", value: { $vault: "paddle.webhook_secret" } as VaultRef }, why: "Give the service the signing secret, by pointer, to check payments are real" });
  add({ id: "site", provider: "cloudflare", op: "pages.deploy", args: { project: i.name, files: i.files }, why: `The page, at https://${i.name}.pages.dev (its checkout and licence files are made from the steps above)` });
  if (i.zone) {
    add({ id: "tls", provider: "cloudflare", op: "zone.setting", args: { zone: i.zone, setting: "ssl", value: "strict" }, why: `${i.zone}: Full (Strict) TLS` });
    add({ id: "https", provider: "cloudflare", op: "zone.setting", args: { zone: i.zone, setting: "always_use_https", value: "on" }, why: `${i.zone}: Always Use HTTPS` });
  }
  if (i.emailDomain) {
    add({ id: "mail", provider: "resend", op: "domain.verify", args: { domain: i.emailDomain }, why: `Send licence emails from ${i.emailDomain} (it stays pending until its DNS records are visible)` });
    add({ id: "maildns", provider: "cloudflare", op: "dns.add", args: { zone: i.emailZone ?? i.emailDomain }, each: "mail.records", why: "Add the records that prove the email domain" });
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
      return `${typeof o.prefix === "string" ? o.prefix : ""}${String(got)}${typeof o.suffix === "string" ? o.suffix : ""}`;
    }
    if (typeof o.$vault === "string") {
      let key = o.$vault;
      if (typeof o.$ref === "string") {
        const got = dry ? `<${o.$ref}>` : pathGet(done, o.$ref);
        if (got === undefined) throw new Error(`${o.$ref} was not returned by an earlier step.`);
        key += String(got);
      }
      return dry ? `${typeof o.prefix === "string" ? o.prefix : ""}[secret ${key}]${typeof o.suffix === "string" ? o.suffix : ""}` : { $vault: key, ...(typeof o.prefix === "string" ? { prefix: o.prefix } : {}), ...(typeof o.suffix === "string" ? { suffix: o.suffix } : {}) };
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
  if (off) return `${off.provider}.${off.op} is not allowed on ${stack.label}.`;
  // a full-access key (admin_...) is for setting a service up from this computer: no step may hand it to another service
  for (const s of plan.steps) {
    for (const m of JSON.stringify(s.args).matchAll(/"[$]vault":"([a-z0-9_-]+)[.]([^"]*)"/gi)) {
      if (m[2]!.startsWith("admin_") && m[1] !== s.provider) return `Step ${s.id} would hand ${m[1]}'s full-access key to ${s.provider}.`;
    }
  }
  return undefined;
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
/** Where a promotion keeps what each finished step returned, so running it again carries on from the first step that did not finish. */
export interface Progress {
  load(): Record<string, unknown>;
  save(stepId: string, result: unknown): void;
}

/** Progress kept in a file named for the plan's hash (a changed plan has a different hash, so it never inherits another plan's progress). Results are already free of secrets. */
export function fileProgress(dir: string, hash: string): Progress {
  const file = path.join(dir, `${hash}.progress.json`);
  const read = (): Record<string, unknown> => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  return {
    load: read,
    save(stepId, result) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...read(), [stepId]: result ?? null }, null, 2));
    },
  };
}

export async function promotePlan(plan: Plan, approvedHash: string, gw: Gateway, opts: { known?: Record<string, unknown>; progress?: Progress } = {}): Promise<Promoted> {
  if (approvedHash !== plan.hash) return { ok: false, reason: "The approval is for a different plan.", done: [] };
  const bad = checkPlan(plan);
  if (bad) return { ok: false, reason: bad, done: [] };
  const results: Record<string, unknown> = {};
  const done: string[] = [];
  // Resuming: steps already done on an earlier run are not run again; their results (as they were) stand in for them. The plan and its hash are unchanged.
  const known = { ...(opts.progress?.load() ?? {}), ...(opts.known ?? {}) };
  const unknown = Object.keys(known).filter((k) => !plan.steps.some((s) => s.id === k));
  if (unknown.length) return { ok: false, reason: `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not a step of this plan.`, done };
  for (const s of plan.steps) {
    if (s.id in known) {
      results[s.id] = known[s.id];
      done.push(s.id);
      continue;
    }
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
    opts.progress?.save(s.id, results[s.id]);
    done.push(s.id);
  }
  return { ok: true, results };
}
