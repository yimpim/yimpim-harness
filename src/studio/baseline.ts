/**
 * The security and privacy baseline every stack profile carries. It has two halves that both have to pass before a product may go live:
 *  - a build lint, run when a plan is made: the schema, the service's code and the page's headers file are read for what the baseline requires, and a plan is not made without it;
 *  - a live QA gate, run against the deployed staging address through a probe: the headers and TLS, a forged payment notice, and one customer reaching for another's record.
 * A report from the gate is only good for the exact plan it ran against, and only when every check the profile requires passed.
 */
import type { Plan } from "./plan.js";
import { QaId, STACKS, StackId } from "./stacks.js";

export const TENANT_TABLES = ["users", "workspaces", "subscriptions", "audit_logs"];
const PADDLE_SCRIPT_HOSTS = ["https://cdn.paddle.com"];
/** Paddle.js adds its overlay stylesheet from cdn.paddle.com, or from sandbox-cdn.paddle.com when it is in sandbox mode; without it the overlay is not placed over the page. */
const PADDLE_STYLE_HOSTS = ["https://cdn.paddle.com", "https://sandbox-cdn.paddle.com"];
/**
 * Paddle.js (the overlay checkout) injects one inline <style> element and sets inline style attributes on its own frame; a policy with no inline styles leaves the overlay
 * as an unstyled form at the bottom of the page. So the baseline for any product that uses it is: style elements only from the page, Paddle's hosts and the hash of that one
 * element; inline style attributes allowed (they cannot run code); script-src stays strict. The hash is of the element's text as Paddle.js 2 writes it; the live overlay
 * check fails if Paddle changes it.
 */
export const PADDLE_OVERLAY_STYLE_HASH = "'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='";

/** What is wrong with the style directives of a policy, or nothing. */
export function styleProblems(get: (name: string) => string[] | undefined, where: string): string[] {
  const out: string[] = [];
  const style = get("style-src");
  if (!style) out.push(`${where}: the Content-Security-Policy has no style-src, so the stylesheet Paddle.js adds from cdn.paddle.com or sandbox-cdn.paddle.com would be blocked.`);
  else {
    const missing = PADDLE_STYLE_HOSTS.filter((h) => !style.includes(h));
    if (missing.length) out.push(`${where}: style-src must allow ${missing.join(", ")}.`);
    const wide = style.filter((t) => t !== "'self'" && !PADDLE_STYLE_HOSTS.includes(t));
    if (wide.length) out.push(`${where}: style-src allows more than itself and Paddle (${wide.join(" ")}).`);
  }
  const elem = get("style-src-elem");
  if (!elem) out.push(`${where}: no style-src-elem: it must allow 'self', Paddle's hosts and ${PADDLE_OVERLAY_STYLE_HASH}, or Paddle's overlay is not laid out.`);
  else {
    const missing = ["'self'", ...PADDLE_STYLE_HOSTS, PADDLE_OVERLAY_STYLE_HASH].filter((t) => !elem.includes(t));
    if (missing.length) out.push(`${where}: style-src-elem must allow ${missing.join(", ")}.`);
    const wide = elem.filter((t) => t !== "'self'" && t !== PADDLE_OVERLAY_STYLE_HASH && !PADDLE_STYLE_HOSTS.includes(t));
    if (wide.length) out.push(`${where}: style-src-elem allows more than itself, Paddle and its one style element (${wide.join(" ")}).`);
  }
  const attr = get("style-src-attr");
  if (!attr || attr.length !== 1 || attr[0] !== "'unsafe-inline'") out.push(`${where}: style-src-attr must be exactly 'unsafe-inline' (Paddle's overlay sets inline style attributes on its own frame).`);
  return out;
}
/** Paddle's checkout overlay is a frame and calls its API: the sandbox and the live hosts are both allowed, or the browser blocks it. */
const PADDLE_CHECKOUT_HOSTS = ["https://buy.paddle.com", "https://sandbox-buy.paddle.com", "https://api.paddle.com", "https://sandbox-api.paddle.com"];

/** The rules in plain words, per profile, for the plan a person reads. */
export function baselineRules(id: StackId): string[] {
  const all = [
    "HTTPS only: Full (Strict) TLS and Always Use HTTPS on a custom domain.",
    "Every page and Worker response carries Strict-Transport-Security (a year, subdomains, preload), a Content-Security-Policy (scripts from itself and cdn.paddle.com only, checkout frames and calls to Paddle's sandbox and live hosts only, no framing, no plug-ins), nosniff, a strict-origin-when-cross-origin referrer policy and a Permissions-Policy that turns off camera, microphone and location.",
    "Paddle notices are checked against the raw body with a constant-time HMAC-SHA256, refused when older than 5 minutes, and a repeated delivery changes nothing.",
  ];
  if (id === "static-licensed") return [...all, "The licence service keeps only the ids of payment notices it has handled (processed_webhooks, UNIQUE), so a repeated delivery sends no second email; nothing about a customer is stored."];
  const hosted = [
    "Sessions live in HttpOnly, Secure, SameSite=Lax cookies and never in localStorage; a new session id on every sign-in; Origin checked on every state-changing route; rate limits on /auth and /webhooks.",
    "Session tokens and API keys are stored only as SHA-256 hashes; any third-party token is encrypted at rest with AES-GCM using a Worker secret; raw emails and IP addresses are never logged.",
    "Each notice's event id is kept in processed_webhooks under a UNIQUE constraint, so a repeat is a no-op.",
  ];
  if (id === "cf-saas-lite") return [...all, ...hosted, "Every table carries tenant_id and every query goes through the tenant wrapper (D1 has no row-level security, so this is tested, not assumed)."];
  return [
    ...all,
    ...hosted,
    "Migrations run as the owner (direct URL); the Worker connects as app_user, which cannot bypass row-level security and owns nothing.",
    `Row-level security is enabled and forced on ${TENANT_TABLES.join(", ")}, scoped to current_setting('app.current_user_id', true), set with SET LOCAL inside a transaction.`,
  ];
}

const has = (text: string, re: RegExp | string): boolean => (typeof re === "string" ? text.includes(re) : re.test(text));

/** The tokens a script-src directive allows, in whatever text holds the policy. */
function directive(text: string, name: string): string[] | undefined {
  const m = new RegExp(`${name}\\s+([^;"'\`\\n]*(?:'[^']*'[^;"'\`\\n]*)*)`, "i").exec(text);
  return m ? m[1]!.trim().split(/\s+/).filter(Boolean) : undefined;
}
const scriptSrc = (text: string): string[] | undefined => directive(text, "script-src");

/** What is wrong with the checkout directives: each must exist, name every Paddle checkout host, and allow nothing wider than itself and those. */
function checkoutDirectiveProblems(get: (name: string) => string[] | undefined, where: string): string[] {
  const out: string[] = [];
  for (const name of ["frame-src", "connect-src"]) {
    const tokens = get(name);
    if (!tokens) {
      out.push(`${where}: the Content-Security-Policy has no ${name}, so Paddle's checkout would be blocked.`);
      continue;
    }
    const missing = PADDLE_CHECKOUT_HOSTS.filter((h) => !tokens.includes(h));
    if (missing.length) out.push(`${where}: ${name} must allow ${missing.join(", ")}.`);
    const wide = tokens.filter((t) => t !== "'self'" && !PADDLE_CHECKOUT_HOSTS.includes(t));
    if (wide.length) out.push(`${where}: ${name} allows more than itself and Paddle (${wide.join(" ")}).`);
  }
  return out;
}

/** What is wrong with a headers text (a Worker's code or a Pages _headers file), or nothing. */
function headerProblems(text: string, where: string): string[] {
  const out: string[] = [];
  const need: [string, RegExp | string][] = [
    ["Strict-Transport-Security with max-age=31536000; includeSubDomains; preload", /Strict-Transport-Security[\s\S]{0,40}max-age=31536000[\s\S]{0,20}includeSubDomains[\s\S]{0,12}preload/i],
    ["Content-Security-Policy", /Content-Security-Policy/i],
    ["frame-ancestors 'none'", /frame-ancestors\s+'none'/i],
    ["object-src 'none'", /object-src\s+'none'/i],
    ["X-Content-Type-Options: nosniff", /X-Content-Type-Options[\s\S]{0,12}nosniff/i],
    ["Referrer-Policy: strict-origin-when-cross-origin", /Referrer-Policy[\s\S]{0,12}strict-origin-when-cross-origin/i],
    ["Permissions-Policy turning off camera, microphone and geolocation", /Permissions-Policy[\s\S]{0,12}camera=\(\)[\s\S]{0,6}microphone=\(\)[\s\S]{0,6}geolocation=\(\)/i],
  ];
  for (const [what, re] of need) if (!has(text, re)) out.push(`${where}: missing ${what}.`);
  out.push(...styleProblems((n) => directive(text, n), where));
  const src = scriptSrc(text);
  if (!src) out.push(`${where}: the Content-Security-Policy has no script-src.`);
  else {
    const bad = src.filter((t) => !["'self'", ...PADDLE_SCRIPT_HOSTS].includes(t));
    if (bad.length) out.push(`${where}: script-src allows more than itself and Paddle (${bad.join(" ")}).`);
  }
  out.push(...checkoutDirectiveProblems((n) => directive(text, n), where));
  return out;
}

const statements = (sql: string): string[] => sql.toLowerCase().split(";").map((s) => s.trim()).filter(Boolean);
const creates = (sql: string): Map<string, string> => {
  const m = new Map<string, string>();
  for (const s of statements(sql)) {
    const c = /^create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/.exec(s);
    if (c) m.set(c[1]!, s);
  }
  return m;
};

/** What is wrong with the schema for this profile. */
export function schemaProblems(id: StackId, sql: string): string[] {
  const out: string[] = [];
  const tables = creates(sql);
  const hook = tables.get("processed_webhooks");
  if (!hook) out.push("schema: no processed_webhooks table.");
  else if (!/event_id[^,]*(unique|primary\s+key)|unique\s*\(\s*event_id|primary\s+key\s*\(\s*event_id/.test(hook)) out.push("schema: processed_webhooks.event_id must be UNIQUE.");
  if (id === "cf-saas-lite") {
    for (const [t, s] of tables) if (t !== "processed_webhooks" && !s.includes("tenant_id")) out.push(`schema: table ${t} has no tenant_id.`);
  }
  if (id === "pg-saas-full") {
    const stmts = statements(sql);
    for (const t of TENANT_TABLES) {
      if (!tables.has(t)) out.push(`schema: no ${t} table.`);
      if (!stmts.some((s) => new RegExp(`^alter\\s+table\\s+(?:only\\s+)?(?:public\\.)?"?${t}"?\\s+enable\\s+row\\s+level\\s+security`).test(s))) out.push(`schema: row-level security is not enabled on ${t}.`);
      if (!stmts.some((s) => new RegExp(`^alter\\s+table\\s+(?:only\\s+)?(?:public\\.)?"?${t}"?\\s+force\\s+row\\s+level\\s+security`).test(s))) out.push(`schema: row-level security is not forced on ${t}.`);
      const policies = stmts.filter((s) => new RegExp(`^create\\s+policy\\s+\\S+\\s+on\\s+(?:public\\.)?"?${t}"?\\b`).test(s));
      if (!policies.some((p) => /current_setting\(\s*'app\.current_user_id'\s*,\s*true\s*\)/.test(p))) out.push(`schema: ${t} has no policy scoped to current_setting('app.current_user_id', true).`);
    }
    if (!stmts.some((s) => /^grant\s[\s\S]*\bto\s+app_user\b/.test(s))) out.push("schema: nothing is granted to app_user.");
    if (stmts.some((s) => /\bbypassrls\b/.test(s) && !/\bnobypassrls\b/.test(s))) out.push("schema: a role is given BYPASSRLS.");
    if (stmts.some((s) => /\bsuperuser\b/.test(s) && !/\bnosuperuser\b/.test(s))) out.push("schema: a role is made a superuser.");
  }
  return out;
}

/** What is wrong with the service's code and the page's files for this profile. */
export function buildProblems(id: StackId, files: Record<string, string>, workerScript: string): string[] {
  const out = headerProblems(workerScript, "worker.js");
  const pagesHeaders = files._headers;
  if (pagesHeaders === undefined) out.push("files: a _headers file is needed so the page's own responses carry the security headers.");
  else out.push(...headerProblems(pagesHeaders, "_headers"));
  if (!has(workerScript, "Paddle-Signature")) out.push("worker.js: payment notices are not checked (no Paddle-Signature).");
  if (!has(workerScript, "crypto.subtle.verify")) out.push("worker.js: the signature must be checked with crypto.subtle.verify (constant time).");
  if (!/\b(300|300_?000|5\s*\*\s*60)\b/.test(workerScript)) out.push("worker.js: no 5 minute limit on the notice's timestamp.");
  if (id !== "static-licensed") {
    const everything = Object.entries(files).filter(([f]) => /\.(js|mjs|html?|ts)$/i.test(f)).map(([, t]) => t).concat(workerScript).join("\n");
    if (/\b(localStorage|sessionStorage)\b/.test(everything)) out.push("session: localStorage or sessionStorage is used; sessions belong in HttpOnly cookies.");
    for (const [what, re] of [["the encryption key from the Worker's APP_ENCRYPTION_KEY secret", /APP_ENCRYPTION_KEY/], ["HttpOnly", /HttpOnly/], ["Secure", /;\s*Secure/], ["SameSite=Lax", /SameSite=Lax/], ["an Origin check", /headers\.get\(\s*["']origin["']\s*\)/i], ["rate limiting", /rate.?limit/i], ["SHA-256 hashing of tokens", /SHA-256/], ["AES-GCM", /AES-GCM/]] as [string, RegExp][]) {
      if (!re.test(workerScript)) out.push(`worker.js: no ${what}.`);
    }
  }
  return out;
}

// ---- The live QA gate -------------------------------------------------------------------------------------------------------------------------------------------

/** What a real browser saw when it opened the deployed page and pressed the checkout button. */
export interface OverlayResult {
  /** Set when the browser could not be run (none installed, would not start). */
  skipped?: string;
  /** The checkout frame appeared. */
  opened: boolean;
  /** Every Content-Security-Policy violation the page raised, "directive blocked-uri". */
  violations: string[];
  /** The checkout frame as laid out, and the window it sits in. */
  iframe?: { position: string; width: number; height: number };
  viewport: { width: number; height: number };
}

export interface LiveProbe {
  /** Opens the page in a real browser, presses the checkout button and reports policy violations and how the checkout frame is laid out. */
  overlay(url: string): Promise<OverlayResult>;
  /** A GET of the address: its status and its headers (lower-case names). */
  get(url: string): Promise<{ status: number; headers: Record<string, string> }>;
  /** A POST of a body with the given headers. */
  post(url: string, body: string, headers: Record<string, string>): Promise<{ status: number }>;
  /** How many rows (or licences sent) the notice endpoint has caused so far. */
  rowsWritten(): Promise<number>;
  /** Makes two customers, each with one record, and says who they are. */
  seedTenants(): Promise<{ a: { id: string; recordId: string }; b: { id: string; recordId: string } }>;
  /** Signs in as one customer and asks for a record by id. */
  recordAs(userId: string, recordId: string): Promise<{ status: number; rows: number }>;
  /** What the database says about the role the Worker connects as, and about the tables. */
  rolePosture(): Promise<{ bypassRls: boolean; superuser: boolean; owner: boolean; unforcedTables: string[] }>;
}

export interface QaCheck {
  id: QaId;
  pass: boolean;
  detail: string;
}

export interface QaReport {
  planHash: string;
  stackId: StackId;
  url: string;
  checks: QaCheck[];
  passed: boolean;
}

export async function checkHeaders(url: string, probe: LiveProbe): Promise<QaCheck> {
  const bad: string[] = [];
  if (!url.startsWith("https://")) bad.push("the address is not https");
  const r = await probe.get(url);
  const h = r.headers;
  if (!/max-age=(\d+)/.test(h["strict-transport-security"] ?? "") || Number(/max-age=(\d+)/.exec(h["strict-transport-security"] ?? "")?.[1]) < 31536000 || !/includeSubDomains/i.test(h["strict-transport-security"] ?? "") || !/preload/i.test(h["strict-transport-security"] ?? "")) bad.push("Strict-Transport-Security");
  const csp = h["content-security-policy"] ?? "";
  if (!csp) bad.push("Content-Security-Policy");
  else {
    if (!/frame-ancestors\s+'none'/.test(csp)) bad.push("CSP frame-ancestors 'none'");
    if (!/object-src\s+'none'/.test(csp)) bad.push("CSP object-src 'none'");
    const src = scriptSrc(csp);
    if (!src || src.some((t) => !["'self'", ...PADDLE_SCRIPT_HOSTS].includes(t))) bad.push("CSP script-src (itself and Paddle only)");
    bad.push(...styleProblems((n) => directive(csp, n), "CSP").map((p) => p.replace(/^CSP: /, "").replace(/[.]$/, "")));
    bad.push(...checkoutDirectiveProblems((n) => directive(csp, n), "CSP").map((p) => p.replace(/^CSP: /, "").replace(/\.$/, "")));
  }
  if ((h["x-content-type-options"] ?? "").toLowerCase() !== "nosniff") bad.push("nosniff");
  if (h["referrer-policy"] !== "strict-origin-when-cross-origin") bad.push("Referrer-Policy");
  if (!/camera=\(\)/.test(h["permissions-policy"] ?? "") || !/microphone=\(\)/.test(h["permissions-policy"] ?? "") || !/geolocation=\(\)/.test(h["permissions-policy"] ?? "")) bad.push("Permissions-Policy");
  return { id: "headers", pass: bad.length === 0, detail: bad.length ? `Wrong or missing: ${bad.join(", ")}` : "HTTPS, HSTS, CSP and the other headers are right" };
}

/**
 * The overlay checkout in a real browser: it must open, the browser must report no policy violation at all (from page load through the overlay opening), and the frame must be laid
 * over the page (fixed or absolute and most of the window), not left as a small unstyled form in the page's flow.
 */
export async function checkOverlay(url: string, probe: LiveProbe): Promise<QaCheck> {
  const r = await probe.overlay(url);
  if (r.skipped) return { id: "browser-overlay", pass: false, detail: `The check could not run: ${r.skipped}. It is required, so install a headless browser (playwright) and run it again.` };
  const bad: string[] = [];
  if (!r.opened) bad.push("the checkout did not open");
  const v = [...new Set(r.violations)];
  if (v.length) bad.push(`the browser blocked ${v.length} thing(s) under the policy: ${v.slice(0, 4).join("; ")}`);
  if (r.opened) {
    const f = r.iframe;
    if (!f || !["fixed", "absolute"].includes(f.position)) bad.push(`the checkout frame is not laid over the page (position: ${f?.position ?? "none"}), so it renders unstyled`);
    else if (f.width < r.viewport.width * 0.5 || f.height < r.viewport.height * 0.5) bad.push(`the checkout frame is collapsed (${f.width}x${f.height} in a ${r.viewport.width}x${r.viewport.height} window)`);
  }
  return { id: "browser-overlay", pass: bad.length === 0, detail: bad.length ? bad.join("; ") : "The checkout opened over the page with no policy violations" };
}

export async function checkWebhookSpoof(url: string, probe: LiveProbe): Promise<QaCheck> {
  const before = await probe.rowsWritten();
  const body = JSON.stringify({ event_id: "evt_forged_qa", event_type: "transaction.completed", data: { id: "txn_forged_qa", status: "completed" } });
  const sig = `ts=${Math.floor(Date.now() / 1000)};h1=${"0".repeat(64)}`;
  const r = await probe.post(`${url.replace(/\/$/, "")}/webhooks/paddle`, body, { "content-type": "application/json", "paddle-signature": sig });
  const after = await probe.rowsWritten();
  const ok = r.status === 401 && after === before;
  return { id: "webhook-spoof", pass: ok, detail: ok ? "A forged notice got 401 and wrote nothing" : `A forged notice got ${r.status} and ${after - before} row(s) were written`.replace("1 row(s)", "1 row(s)") };
}

export async function checkTenantLeak(probe: LiveProbe): Promise<QaCheck> {
  const { a, b } = await probe.seedTenants();
  const own = await probe.recordAs(a.id, a.recordId);
  if (own.status !== 200 || own.rows !== 1) return { id: "tenant-leak", pass: false, detail: `A customer could not read their own record (status ${own.status}); the check proves nothing until they can` };
  const r = await probe.recordAs(a.id, b.recordId);
  const ok = (r.status === 404 || r.rows === 0) && r.rows === 0;
  return { id: "tenant-leak", pass: ok, detail: ok ? "Customer A asking for customer B's record got nothing" : `Customer A reached another customer's record (status ${r.status}, ${r.rows} row(s))` };
}

export async function checkRolePosture(probe: LiveProbe): Promise<QaCheck> {
  const p = await probe.rolePosture();
  const bad = [p.bypassRls && "the app role can bypass row-level security", p.superuser && "the app role is a superuser", p.owner && "the app role owns the tables", p.unforcedTables.length > 0 && `row-level security is not forced on ${p.unforcedTables.join(", ")}`].filter(Boolean);
  return { id: "role-posture", pass: bad.length === 0, detail: bad.length ? bad.join("; ") : "The app role is least-privilege and row-level security is forced" };
}

/** Runs every check the profile requires against the deployed address. */
export async function runQaGate(plan: Plan, url: string, probe: LiveProbe, webhookBase: string = url): Promise<QaReport> {
  const checks: QaCheck[] = [];
  for (const id of STACKS[plan.stackId].qa) {
    try {
      checks.push(id === "headers" ? await checkHeaders(url, probe) : id === "webhook-spoof" ? await checkWebhookSpoof(webhookBase, probe) : id === "browser-overlay" ? await checkOverlay(url, probe) : id === "tenant-leak" ? await checkTenantLeak(probe) : await checkRolePosture(probe));
    } catch (err) {
      checks.push({ id, pass: false, detail: `The check could not run: ${(err as Error).message}` });
    }
  }
  return { planHash: plan.hash, stackId: plan.stackId, url, checks, passed: checks.every((c) => c.pass) };
}

/** Whether a product may go live: the report is for this exact plan, covers every check its profile requires, and each passed. Nothing else makes it so. */
export function liveBlocker(plan: Plan, report: QaReport | undefined): string | undefined {
  if (!report) return "The live security checks have not been run.";
  if (report.planHash !== plan.hash || report.stackId !== plan.stackId) return "The security checks were run on a different plan.";
  for (const id of STACKS[plan.stackId].qa) {
    const c = report.checks.find((x) => x.id === id);
    if (!c) return `The ${id} check is missing.`;
    if (!c.pass) return `The ${id} check failed: ${c.detail}`;
  }
  return report.passed ? undefined : "The security checks did not all pass.";
}

// ---- Asset and import integrity -------------------------------------------------------------------------------------------------------------------------------------

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const NOT_A_FILE = /^(?:data:|blob:|mailto:|tel:|javascript:|about:|#)/i;
/** Hosts a page may load scripts and styles from: the ones the policy allows. */
const ALLOWED_EXTERNAL = new Set([...PADDLE_SCRIPT_HOSTS, ...PADDLE_STYLE_HOSTS].map((h) => h.replace("https://", "")));

const norm = (p: string): string => {
  const out: string[] = [];
  for (const part of p.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
};

type RefKind = "script" | "style" | "image" | "frame" | "import" | "font";

/** The files a page or stylesheet names: scripts, stylesheets, images, frames, and a stylesheet's @import and url(). */
function referencesOf(file: string, text: string): { ref: string; kind: RefKind }[] {
  const out: { ref: string; kind: RefKind }[] = [];
  if (/\.html?$/i.test(file)) {
    for (const m of text.matchAll(/<script\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) out.push({ ref: m[1]!, kind: "script" });
    for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
      const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1]?.toLowerCase() ?? "";
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1];
      if (href && /stylesheet|icon|manifest|preload/.test(rel)) out.push({ ref: href, kind: /stylesheet/.test(rel) ? "style" : "image" });
    }
    for (const m of text.matchAll(/<(?:img|source|video|audio|embed)\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) out.push({ ref: m[1]!, kind: "image" });
    for (const m of text.matchAll(/<iframe\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) out.push({ ref: m[1]!, kind: "frame" });
  } else if (/\.css$/i.test(file)) {
    const imported = new Set<string>();
    for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?/gi)) {
      imported.add(m[1]!);
      out.push({ ref: m[1]!, kind: "import" });
    }
    for (const m of text.matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/gi)) {
      if (imported.has(m[1]!)) continue;
      out.push({ ref: m[1]!, kind: /\.(woff2?|ttf|otf|eot)(\?|#|$)/i.test(m[1]!) ? "font" : "image" });
    }
  }
  return out;
}

/**
 * Every script, stylesheet, @import, image and font that a page or stylesheet names must be a file in the bundle (names are case-sensitive, as on Pages), and nothing may be loaded
 * from another site except Paddle's own hosts: the policy would block it. Files made at promotion count as present. A stylesheet that is imported is read too.
 */
export function assetProblems(files: Record<string, string>, generated: readonly string[] = []): string[] {
  const out: string[] = [];
  const byName = new Map(Object.entries(files).map(([k, v]) => [norm(k), v] as const));
  const have = new Set([...byName.keys(), ...generated.map(norm)]);
  const seen = new Set<string>();
  const visit = (file: string, text: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    for (const { ref, kind } of referencesOf(file, text)) {
      if (NOT_A_FILE.test(ref)) continue;
      if (EXTERNAL.test(ref)) {
        const host = ref.replace(/^[a-z]*:?\/\//i, "").split(/[/?#]/)[0]!.toLowerCase();
        if (!ALLOWED_EXTERNAL.has(host) && kind !== "frame") out.push(`${file}: ${ref} is loaded from another site, which the security policy blocks. Put the file in the bundle.`);
        continue;
      }
      const clean = ref.split(/[?#]/)[0]!;
      const target = norm(clean.startsWith("/") ? clean : `${dir}/${clean}`);
      if (!have.has(target)) {
        out.push(`${file}: ${ref} is not in the bundle (${target}).`);
        continue;
      }
      const body = byName.get(target);
      if (body !== undefined && /\.css$/i.test(target)) visit(target, body);
    }
  };
  for (const [f, t] of byName) if (/\.(html?|css)$/i.test(f)) visit(f, t);
  return out;
}

// ---- Page hygiene for the security policy -------------------------------------------------------------------------------------------------------------------------

/**
 * What a page does that its own policy would block: an inline script (script-src allows only files), a <style> block (style elements only from files and Paddle), an inline event
 * handler, a javascript: link. These are errors. An inline style="" attribute is allowed by the policy (Paddle's overlay needs that), so it is only a warning: a product is kept
 * cleaner without them, and the builder is told so.
 */
export function hygiene(files: Record<string, string>): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!/[.]html?$/i.test(file)) continue;
    for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = m[1] ?? "";
      if (/\bsrc\s*=/i.test(attrs)) continue;
      const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase() ?? "";
      if (/json|importmap|speculationrules/.test(type)) continue; // data, not run
      if ((m[2] ?? "").trim() !== "") errors.push(`${file}: an inline <script> block would be blocked by the security policy. Move the code to a .js file.`);
    }
    if (/<style\b/i.test(text)) errors.push(`${file}: a <style> block would be blocked by the security policy. Move the rules to a .css file.`);
    const handler = /<[a-z][^>]*\s(on[a-z]+)\s*=/i.exec(text);
    if (handler) errors.push(`${file}: the inline event handler ${handler[1]}="..." would be blocked by the security policy. Add the listener in a .js file.`);
    if (/\b(?:href|src|action)\s*=\s*["']\s*javascript:/i.test(text)) errors.push(`${file}: a javascript: link would be blocked by the security policy.`);
    const attrs = [...text.matchAll(/<[a-z][^>]*\sstyle\s*=/gi)].length;
    if (attrs) warnings.push(`${file}: ${attrs} inline style="" attribute(s). They are allowed, but classes in the stylesheet keep a product cleaner.`);
  }
  return { errors, warnings };
}
