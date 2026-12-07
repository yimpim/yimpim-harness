/**
 * `yimpim studio status`: which services are connected, whether the secrets file is closed to everyone but its owner, and whether a key is missing, still a placeholder, or
 * for the wrong mode. It reports names and yes/no only: a value is never printed.
 */
import { YES_NO_ENTER_NO, parseYesNo } from "../promptStyle.js";
import { initCommand } from "./init.js";
import { profileCommand, readProfile } from "./profile.js";
import fs from "node:fs";
import path from "node:path";
import { AuditLog } from "./audit.js";
import { liveBlocker, runQaGate } from "./baseline.js";
import { MANIFEST_FILE, packageProduct, writeBundle } from "./package.js";
import { Registry } from "./registry.js";
import { cloudflareProvider } from "./cloudflare.js";
import { Gateway } from "./gateway.js";
import { KillSwitch } from "./killSwitch.js";
import { liveProbe } from "./liveProbe.js";
import { paddleProvider } from "./paddle.js";
import { buildPlan, describePlan, fileProgress, promotePlan, type Plan } from "./plan.js";
import { resendProvider } from "./resend.js";
import { insideProject, isLocked, SecretStore } from "./secrets.js";

/** What each service needs, and what may stay empty until the studio fills it in. */
const NEEDS: Record<string, { required: string[]; optional?: string[] }> = {
  cloudflare: { required: ["account_id", "api_token"] },
  paddle: { required: ["api_key", "client_token", "environment"], optional: ["webhook_secret"] },
  resend: { required: ["api_key", "admin_key"] },
  neon: { required: ["database_url", "direct_url"] },
};

const placeholder = (v: string | undefined): boolean => !v || v.trim() === "" || /^\.{3}$|\.\.\.$|^<.*>$|^your[_-]/i.test(v.trim());

export interface StatusLine {
  level: "ok" | "warn" | "fail";
  text: string;
}

export function studioStatus(store: SecretStore, kill?: KillSwitch): { lines: StatusLine[]; ok: boolean } {
  const lines: StatusLine[] = [];
  const add = (level: StatusLine["level"], text: string): void => void lines.push({ level, text });
  add("ok", `File: ${store.file}`);
  if (!fs.existsSync(store.file)) {
    add("fail", "The secrets file does not exist.");
    return { lines, ok: false };
  }
  const project = insideProject(store.file);
  add(project ? "fail" : "ok", project ? `Inside a project (${project}): move it to your home folder.` : "Outside every project folder");
  add(isLocked(store.file) ? "ok" : "fail", isLocked(store.file) ? "Readable by your user only" : "Other users can read it");
  let held: Record<string, Record<string, string>> = {};
  try {
    for (const name of store.connected()) held[name] = store.credentials(name);
  } catch (err) {
    add("fail", (err as Error).message);
    return { lines, ok: false };
  }
  for (const [name, need] of Object.entries(NEEDS)) {
    const cred = held[name];
    if (!cred) {
      add("fail", `${name}: not connected`);
      continue;
    }
    const missing = need.required.filter((k) => placeholder(cred[k]));
    const optionalEmpty = (need.optional ?? []).filter((k) => placeholder(cred[k]));
    if (missing.length) add("fail", `${name}: missing or still a placeholder: ${missing.join(", ")}`);
    else add("ok", `${name}: connected (${Object.keys(cred).length} values)${optionalEmpty.length ? `; empty for now: ${optionalEmpty.join(", ")}` : ""}`);
  }
  const resend = held.resend;
  if (resend && !placeholder(resend.api_key) && !placeholder(resend.admin_key)) {
    if (resend.api_key === resend.admin_key) add("fail", "resend: admin_key and api_key are the same key. api_key must be the sending-only key (it goes into the Worker); admin_key the full-access one (kept here, used only to set up the domain).");
    else add("ok", "resend: two separate keys (api_key for the Worker, admin_key for domain set-up). `yimpim studio verify resend` checks what each can do.");
  }
  const paddle = held.paddle;
  if (paddle && !placeholder(paddle.api_key)) {
    const sandboxKey = paddle.api_key!.startsWith("pdl_sdbx_");
    if (paddle.environment !== "sandbox" || !sandboxKey) add("fail", `paddle: this must be the sandbox (environment is "${paddle.environment ?? ""}", key ${sandboxKey ? "is" : "is not"} a sandbox key). The studio never holds a live key.`);
    else add("ok", "paddle: sandbox only");
  }
  const extra = Object.keys(held).filter((k) => !(k in NEEDS));
  if (extra.length) add("warn", `Other services stored (not used yet): ${extra.join(", ")}`);
  const stopped = kill?.engaged();
  add(stopped ? "warn" : "ok", stopped ? `Kill switch is ENGAGED: ${stopped}` : "Kill switch is off");
  return { lines, ok: lines.every((l) => l.level !== "fail") };
}

/** The gateway for real work: the three services, the audit log and the kill switch kept beside the secrets file. */
function realGateway(store: SecretStore): { gw: Gateway; audit: AuditLog } {
  const home = path.dirname(store.file);
  const audit = new AuditLog(path.join(home, "audit.log"), () => store.values());
  return { gw: new Gateway({ providers: [cloudflareProvider(), paddleProvider(), resendProvider()], store, audit, kill: new KillSwitch(path.join(home, "KILL")) }), audit };
}

/** Asks a yes/no question on the terminal. With no terminal there is no one to ask, so the answer is no unless --yes was given. */
async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    console.log(`${question} (no terminal to ask on: run it again with --yes to agree)`);
    return false;
  }
  const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin, output: process.stdout });
  try {
    return parseYesNo(await rl.question(`${question} ${YES_NO_ENTER_NO} `), "no");
  } finally {
    rl.close();
  }
}

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/**
 * `yimpim studio verify cloudflare [--subdomain <name>] [--yes]`: asks Cloudflare, through the gateway (so it is logged), whether the token is good and what it can reach. Reads only,
 * except that when the account has no workers.dev subdomain and --subdomain is given, it asks before registering that name (public, and hard to change).
 */
async function verifyCloudflare(store: SecretStore, args: string[]): Promise<number> {
  const { gw } = realGateway(store);
  const r = await gw.call("cloudflare", "account.verify");
  if (!r.ok) {
    console.log(`[FAIL] ${r.reason}`);
    return 1;
  }
  type Access = { what: string; ok: boolean; detail: string; warn?: boolean };
  let out = r.result as { tokenStatus: string; checkedAs: string; ok: boolean; access: Access[] };
  const needsSubdomain = out.access.some((a) => a.what === "workers.dev address" && a.warn);
  const wanted = flag(args, "--subdomain");
  if (needsSubdomain && wanted) {
    if (await confirm(`Register ${wanted}.workers.dev as this account's Workers address? It is public and hard to change.`, args.includes("--yes"))) {
      const made = await gw.call("cloudflare", "account.subdomain", { name: wanted });
      console.log(made.ok ? `[ok]   registered ${(made.result as { subdomain: string }).subdomain}.workers.dev` : `[FAIL] ${made.reason}`);
      const again = await gw.call("cloudflare", "account.verify");
      if (again.ok) out = again.result as typeof out;
    }
  }
  console.log(`[${out.tokenStatus === "active" ? "ok" : "FAIL"}]   token: ${out.tokenStatus} (checked as ${out.checkedAs} token)`);
  for (const a of out.access) console.log(`[${a.warn ? "warn" : a.ok ? "ok" : "FAIL"}]${a.warn ? " " : "  "} ${a.what}: ${a.detail}`);
  const still = out.access.some((a) => a.what === "workers.dev address" && a.warn);
  if (still) console.log("       A Worker cannot be deployed until this exists: run again with --subdomain <name>.");
  console.log("");
  console.log(out.ok && !still ? "Cloudflare is ready." : out.ok ? "Cloudflare works, but a Worker cannot be deployed yet (see the warning)." : "Not ready: fix the lines marked FAIL (the token is missing that permission).");
  return out.ok && !still ? 0 : 1;
}

/** `yimpim studio verify resend`: the full-access key must be able to set up domains, and the sending key must not. */
async function verifyResend(store: SecretStore): Promise<number> {
  const { gw } = realGateway(store);
  const r = await gw.call("resend", "key.verify");
  if (!r.ok) {
    console.log(`[FAIL] ${r.reason}`);
    return 1;
  }
  const v = r.result as { adminKey: string; sendingKey: string; ok: boolean };
  console.log(`[${v.adminKey === "full access" ? "ok" : "FAIL"}]   admin_key: ${v.adminKey}`);
  console.log(`[${v.sendingKey.startsWith("restricted") ? "ok" : "FAIL"}]   api_key: ${v.sendingKey}`);
  console.log("");
  console.log(v.ok ? "The keys are separated as they should be." : "Fix the keys: api_key must be sending-only, admin_key full access.");
  return v.ok ? 0 : 1;
}

type PlanFile = Plan;
const loadPlan = (file: string): PlanFile => JSON.parse(fs.readFileSync(file, "utf8")) as PlanFile;

/** `yimpim studio promote <plan.json> --approve <hash>`: carries out a plan the person approved by its hash. A run that stops can simply be run again: finished steps are kept. */
async function promote(store: SecretStore, args: string[]): Promise<number> {
  const file = args[0];
  const approve = flag(args, "--approve");
  if (!file || !approve) {
    console.error("Usage: yimpim studio promote <plan.json> --approve <plan hash>");
    return 2;
  }
  const plan = loadPlan(file);
  const { gw, audit } = realGateway(store);
  const before = audit.entries().length;
  const progress = fileProgress(path.join(path.dirname(store.file), "plans"), plan.hash);
  const resumed = Object.keys(progress.load());
  console.log(`Promoting ${plan.name} (plan ${plan.hash}, approved ${approve})${resumed.length ? `; already done from an earlier run: ${resumed.join(", ")}` : ""}`);
  const r = await promotePlan(plan, approve, gw, { progress });
  audit.entries().slice(before).forEach((e, i) => console.log(`${String(i + 1).padStart(2)}. ${e.provider}.${e.op}  ${e.outcome}${e.reason ? "  - " + e.reason : ""}`));
  if (!r.ok) {
    console.log("");
    console.log(`FAILED${r.failedAt ? ` at ${r.failedAt}` : ""}: ${r.reason}`);
    console.log("Fix the cause and run the same command again: the steps that finished are kept and are not repeated.");
    return 1;
  }
  console.log("");
  console.log("Done.");
  for (const [id, v] of Object.entries(r.results)) {
    const url = (v as { url?: string } | undefined)?.url;
    if (url) console.log(`  ${id}: ${url}`);
  }
  return 0;
}

/**
 * `yimpim studio plan <product-dir>`: the monetization packager. Reads the folder's studio.json, makes the bundle that would go live (the files the page reaches, the licence
 * section and checkout wired in, the security headers, the licence service with its themed email), checks it against the security baseline, describes every step as a dry run,
 * and writes the plan and its hash. The product's own folder is not changed: the bundle and plan are written to its .studio folder.
 */
async function planCommand(store: SecretStore, args: string[]): Promise<number> {
  const dir = args[0];
  if (!dir) {
    console.error("Usage: yimpim studio plan <product-dir>");
    return 2;
  }
  const abs = path.resolve(dir);
  let packaged;
  try {
    const profile = readProfile();
    if (!profile) throw new Error("There is no business profile yet, and the legal pages (/terms, /privacy, /refund) are made from it. Run: yimpim studio profile");
    packaged = packageProduct(abs, { profile });
  } catch (err) {
    console.log(`[FAIL] ${(err as Error).message}`);
    return 1;
  }
  const claim = new Registry(path.join(path.dirname(store.file), "ventures.json")).claim(packaged.manifest.name, abs);
  if (claim) {
    console.log(`[FAIL] ${claim}`);
    return 1;
  }
  let plan;
  try {
    plan = buildPlan({ ...packaged.input, secrets: store.values() });
  } catch (err) {
    console.log(`[FAIL] ${(err as Error).message}`);
    return 1;
  }
  const { gw } = realGateway(store);
  const d = await describePlan(plan, gw);
  const outDir = path.join(abs, ".studio");
  writeBundle(abs, packaged);
  fs.writeFileSync(path.join(outDir, "plan.json"), JSON.stringify(plan, null, 2));
  console.log(`Plan: ${plan.name}   stack: ${plan.stackId}   target: ${plan.target}   hash: ${plan.hash}`);
  console.log(`Why this stack: ${plan.reason}`);
  console.log(`Files in the bundle (${Object.keys(packaged.files).length}): ${Object.keys(packaged.files).join(", ")}`);
  console.log("");
  plan.steps.forEach((s, i) => {
    const x = d.steps[i];
    console.log(`${String(i + 1).padStart(2)}. ${s.id.padEnd(10)} ${(x?.call ?? `${s.provider}.${s.op}`).padEnd(38)} [${x?.outcome ?? "?"}${x?.reason ? ": " + x.reason : ""}]`);
    console.log(`      ${s.why}`);
  });
  for (const w of packaged.warnings) console.log(`[warn] ${w}`);
  console.log("");
  console.log(d.ok ? "Every step was described and nothing was made." : "Some steps cannot run yet (see above).");
  console.log(`Bundle for review: ${path.join(outDir, "bundle")}`);
  console.log(`Plan file:         ${path.join(outDir, "plan.json")}`);
  console.log(`To go ahead:       yimpim studio promote "${path.join(outDir, "plan.json")}" --approve ${plan.hash}`);
  return d.ok ? 0 : 1;
}

/** `yimpim studio qa <plan.json> --page <url> --service <url>`: the live security checks for the plan's profile, against what was deployed. */
async function qa(store: SecretStore, args: string[]): Promise<number> {
  const file = args[0];
  const page = flag(args, "--page");
  const service = flag(args, "--service");
  if (!file || !page) {
    console.error("Usage: yimpim studio qa <plan.json> --page <url> [--service <url>]");
    return 2;
  }
  const plan = loadPlan(file);
  const { gw } = realGateway(store);
  const dbStep = plan.steps.find((s) => s.id === "db" && s.provider === "cloudflare");
  let database: string | undefined;
  if (dbStep) {
    const found = await gw.call("cloudflare", "d1.create", { name: String(dbStep.args.name) });
    if (found.ok) database = (found.result as { id: string }).id;
  }
  const report = await runQaGate(plan, page, liveProbe({ gw, ...(database ? { database } : {}) }), service ?? page);
  for (const c of report.checks) console.log(`  [${c.pass ? "PASS" : "FAIL"}] ${c.id}: ${c.detail}`);
  const blocker = liveBlocker(plan, report);
  console.log("");
  console.log(blocker ? `Not ready to go live: ${blocker}` : "Every required check passed on this exact plan.");
  fs.writeFileSync(file.replace(/[.]json$/, "") + ".qa.json", JSON.stringify(report, null, 2));
  return blocker ? 1 : 0;
}

export async function studioCommand(args: string[]): Promise<number> {
  const sub = args[0] ?? "status";
  const usage = "Usage: yimpim studio status | init <folder> | profile | plan <product-dir> | verify cloudflare [--subdomain <name>] | verify resend | promote <plan.json> --approve <hash> | qa <plan.json> --page <url> [--service <url>]";
  if (!["status", "verify", "promote", "qa", "plan", "init", "profile"].includes(sub) || (sub === "verify" && !["cloudflare", "resend"].includes(args[1] ?? ""))) {
    console.error(usage);
    return 2;
  }
  // init reads a folder and needs no accounts or secrets
  if (sub === "init") return initCommand(args.slice(1));
  // profile is a local file of the person's own details: no accounts, no secrets store, no network
  if (sub === "profile") return profileCommand(args.slice(1));
  let store: SecretStore;
  try {
    store = new SecretStore();
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
  if (sub === "verify") return args[1] === "resend" ? verifyResend(store) : verifyCloudflare(store, args.slice(2));
  if (sub === "promote") return promote(store, args.slice(1));
  if (sub === "plan") return planCommand(store, args.slice(1));
  if (sub === "qa") return qa(store, args.slice(1));
  const { lines, ok } = studioStatus(store, new KillSwitch(path.join(path.dirname(store.file), "KILL")));
  const mark = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]" };
  for (const l of lines) console.log(`${mark[l.level]} ${l.text}`);
  console.log("");
  console.log(ok ? "All green." : "Not ready: fix the lines marked FAIL.");
  return ok ? 0 : 1;
}
