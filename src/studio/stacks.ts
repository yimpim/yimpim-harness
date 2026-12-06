/**
 * Stack profiles: the few fixed shapes a product can be put on. A plan is made for one of them and may only use the operations that profile lists, so what is built, tested
 * and promoted is predictable. The profile is chosen by a rule from what the idea needs; a model may suggest one, and its suggestion is kept only if the rule agrees it is enough.
 */

export type StackId = "static-licensed" | "cf-saas-lite" | "pg-saas-full";

/** The live checks a profile must pass before it may go live (see baseline.ts). */
export type QaId = "headers" | "webhook-spoof" | "browser-overlay" | "tenant-leak" | "role-posture";

export interface StackProfile {
  id: StackId;
  label: string;
  summary: string;
  /** How one customer's data is kept from another's. */
  isolation: string;
  /** Every operation a plan on this profile may use, as "service.operation". */
  ops: string[];
  /** Every one must pass, on the exact plan, before promotion to live. The security baseline in baseline.ts is part of every profile. */
  qa: QaId[];
}

const BASE = [
  "cloudflare.pages.deploy",
  "cloudflare.worker.deploy",
  "cloudflare.worker.setSecret",
  "cloudflare.dns.add",
  "cloudflare.zone.setting",
  "cloudflare.account.verify",
  "cloudflare.dns.list",
  "paddle.product.create",
  "paddle.price.create",
  "paddle.webhook.create",
  "resend.domain.verify",
  "resend.email.send",
];

export const STACKS: Record<StackId, StackProfile> = {
  "static-licensed": {
    id: "static-licensed",
    label: "Static page with licence keys",
    summary: "A page and a small licence service on Cloudflare; Paddle takes payment and a signed licence key is emailed. The only thing stored is which payment notices were already handled.",
    isolation: "Nothing to isolate: no one's data is stored.",
    ops: [...BASE, "cloudflare.d1.create", "cloudflare.d1.migrate", "cloudflare.worker.generateKeypair"],
    qa: ["headers", "webhook-spoof", "browser-overlay"],
  },
  "cf-saas-lite": {
    id: "cf-saas-lite",
    label: "Hosted app on Cloudflare",
    summary: "Accounts and simple per-customer data in Cloudflare D1, behind a Worker; Paddle for payment.",
    isolation: "Kept in the app: every query goes through one tenant wrapper and is tested for leaks, because D1 has no row-level security.",
    ops: [...BASE, "cloudflare.d1.create", "cloudflare.d1.migrate", "cloudflare.worker.generateSecret", "cloudflare.worker.generateKeypair"],
    qa: ["headers", "webhook-spoof", "browser-overlay", "tenant-leak"],
  },
  "pg-saas-full": {
    id: "pg-saas-full",
    label: "Hosted app on Postgres",
    summary: "A Postgres database on Neon for relational or sensitive data, behind a Worker; Paddle for payment.",
    isolation: "Enforced by the database: row-level security per tenant, plus the same leak tests.",
    ops: [...BASE, "neon.project.create", "neon.migration.run", "neon.role.create", "cloudflare.worker.generateSecret"],
    qa: ["headers", "webhook-spoof", "browser-overlay", "tenant-leak", "role-posture"],
  },
};

const TIER: StackId[] = ["static-licensed", "cf-saas-lite", "pg-saas-full"];

export interface IdeaNeeds {
  /** Customers pay (a licence or a subscription). */
  sells: boolean;
  /** People sign in to it. */
  accounts: boolean;
  /** It keeps customers' data on a server (not only on their own device). */
  keepsUserData: boolean;
  /** The data is relational or large (reports across records, transactions), or sensitive (health, money, children). */
  heavyData: boolean;
}

export interface StackChoice {
  id: StackId;
  /** Why this one, in a sentence. */
  reason: string;
  /** Set when a suggestion was given and the rule needed more than it. */
  overruled?: StackId;
}

/** The smallest profile that is enough for what the idea needs. */
export function requiredStack(n: IdeaNeeds): { id: StackId; reason: string } {
  if (n.heavyData && (n.accounts || n.keepsUserData)) return { id: "pg-saas-full", reason: "It keeps relational or sensitive data for signed-in customers, which needs a database that enforces separation." };
  if (n.accounts || n.keepsUserData) return { id: "cf-saas-lite", reason: "It has accounts or keeps customers' data, which needs a small hosted database." };
  return { id: "static-licensed", reason: "It runs on the customer's own device and only needs a page, payment and a licence key." };
}

/** A suggestion is kept when it is at least as much as the rule needs; a smaller one is replaced, a larger one is kept as the person's or model's choice. */
export function chooseStack(needs: IdeaNeeds, suggested?: string): StackChoice {
  const need = requiredStack(needs);
  const s = TIER.find((t) => t === suggested);
  if (!s) return need;
  if (TIER.indexOf(s) >= TIER.indexOf(need.id)) return { id: s, reason: s === need.id ? need.reason : `${STACKS[s].label} was asked for, which is more than the idea needs.` };
  return { ...need, overruled: s };
}
