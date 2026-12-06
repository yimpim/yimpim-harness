import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AuditLog } from "../src/studio/audit.js";
import { emptyFakeState, fakeProviders } from "../src/studio/fake.js";
import { Gateway } from "../src/studio/gateway.js";
import { KillSwitch } from "../src/studio/killSwitch.js";
import { scanForSecrets } from "../src/studio/scan.js";
import { SecretStore, insideProject, secretsPath } from "../src/studio/secrets.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "studio-"));

function studio(opts: { capUsd?: number; dryRun?: boolean; connect?: string[] } = {}) {
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  for (const p of opts.connect ?? ["cloudflare", "paddle", "resend", "neon"]) store.set(p, p === "cloudflare" ? "api_token" : "api_key", `tok_${p}_${"x".repeat(24)}`);
  const audit = new AuditLog(path.join(home, ".yimpim", "audit.log"), () => store.values());
  const kill = new KillSwitch(path.join(home, ".yimpim", "KILL"));
  const fake = fakeProviders(emptyFakeState());
  const gw = new Gateway({ providers: fake.providers, store, audit, kill, ...(opts.capUsd !== undefined ? { capUsd: opts.capUsd } : {}), ...(opts.dryRun ? { dryRun: true } : {}) });
  return { home, store, audit, kill, gw, state: fake.state };
}

test("the secrets file is in the home folder, private to its owner, and refuses to live inside a project; listing shows names and never values", () => {
  const { store, home } = studio();
  assert.ok(store.file.endsWith(path.join(".yimpim", "secrets.json")));
  assert.ok(fs.existsSync(store.file));
  assert.equal(store.isPrivate(), true, "only the owner can read it");
  assert.deepEqual(store.connected(), ["cloudflare", "neon", "paddle", "resend"]);
  assert.ok(!JSON.stringify(store.connected()).includes("tok_"));
  // a folder with a .git is a project
  const repo = path.join(home, "work", "app");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  assert.equal(insideProject(path.join(repo, "secrets.json")), repo);
  assert.throws(() => new SecretStore(path.join(repo, "secrets.json")), /may not be inside a project/);
  assert.throws(() => store.set("bad name", "k", "v"), /letters, digits/);
});

test("a call that is not on the list, to a service that is not used, or to one that is not connected is refused and logged, and nothing runs", async () => {
  const { gw, audit, state } = studio({ connect: ["cloudflare"] });
  const buy = await gw.call("cloudflare", "domain.buy", { name: "x.com" });
  assert.deepEqual(buy, { ok: false, reason: "cloudflare.domain.buy is not an allowed operation." });
  assert.equal((await gw.call("aws", "s3.make", {})).ok, false);
  const none = await gw.call("paddle", "product.create", { name: "CutReady" });
  assert.match((none as { reason: string }).reason, /paddle is not connected/);
  assert.equal(state.paddle.products.length, 0);
  assert.deepEqual(audit.entries().map((e) => e.outcome), ["denied", "denied", "denied"]);
  // a name that is on every object is not an operation
  assert.equal((await gw.call("cloudflare", "constructor", {})).ok, false);
});

test("a secret is used by pointer, resolved only at the call; written out in an argument it is refused; the log holds the pointer and no value", async () => {
  const { gw, store, audit, state } = studio();
  const made = await gw.call("paddle", "webhook.create", { url: "https://cutready.workers.dev/paddle" });
  assert.equal(made.ok, true);
  const secret = store.get("paddle", "webhook_secret")!;
  assert.match(secret, /^pdl_ntfset_/);
  assert.ok(!JSON.stringify(made).includes(secret), "the secret a service hands back goes to the store, not to the caller");
  assert.match(JSON.stringify((made as { result: unknown }).result), /\[secret\]/);
  await gw.call("cloudflare", "worker.deploy", { name: "cutready", script: "export default {}" });
  const set = await gw.call("cloudflare", "worker.setSecret", { name: "cutready", key: "PADDLE_WEBHOOK_SECRET", value: { $vault: "paddle.webhook_secret" } });
  assert.equal(set.ok, true);
  assert.deepEqual(state.workers.cutready!.secrets, ["PADDLE_WEBHOOK_SECRET"]);
  const written = await gw.call("cloudflare", "worker.setSecret", { name: "cutready", key: "K", value: secret });
  assert.match((written as { reason: string }).reason, /stored secret written out/);
  const missing = await gw.call("cloudflare", "worker.setSecret", { name: "cutready", key: "K", value: { $vault: "paddle.nope" } });
  assert.match((missing as { reason: string }).reason, /paddle\.nope is not stored/);
  const log = fs.readFileSync(audit.file, "utf8");
  assert.ok(!log.includes(secret) && !log.includes("tok_cloudflare"), "no secret in the audit log");
  assert.match(log, /\$vault/);
});

test("the kill switch stops every call at once, and revoking removes the tokens from this computer", async () => {
  const { gw, kill, store, audit } = studio();
  assert.equal((await gw.call("neon", "project.list", {})).ok, true);
  kill.engage("pressed Stop on the phone");
  const stopped = await gw.call("neon", "project.list", {});
  assert.deepEqual(stopped, { ok: false, reason: "All calls are stopped: pressed Stop on the phone" });
  assert.equal(audit.entries().at(-1)!.outcome, "denied");
  kill.clear();
  assert.equal((await gw.call("neon", "project.list", {})).ok, true);
  store.revoke("neon");
  assert.match(((await gw.call("neon", "project.list", {})) as { reason: string }).reason, /neon is not connected/);
  store.revoke();
  assert.deepEqual(store.connected(), []);
});

test("the spend cap refuses a call that could go over it, and free calls still run", async () => {
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  store.set("domains", "token", "tok_domains_" + "x".repeat(20));
  const gw = new Gateway({
    providers: [{ id: "domains", ops: { "domain.rent": { mutating: true, costUsd: 4, run: () => ({ result: { ok: true } }) }, "domain.list": { mutating: false, costUsd: 0, run: () => ({ result: [] }) } } }],
    store,
    audit: new AuditLog(path.join(home, "a.log")),
    kill: new KillSwitch(path.join(home, "KILL")),
    capUsd: 5,
  });
  assert.equal((await gw.call("domains", "domain.rent", {})).ok, true);
  const over = await gw.call("domains", "domain.rent", {});
  assert.match((over as { reason: string }).reason, /\$4\.00, which would go over the \$5\.00 cap/);
  assert.equal(gw.spentUsd, 4);
  assert.equal((await gw.call("domains", "domain.list", {})).ok, true);
});

test("a dry run reads for real and only describes every change: nothing is created, and the plan is in the log", async () => {
  const { gw, state, audit } = studio({ dryRun: true });
  const plan = await gw.call("cloudflare", "pages.deploy", { project: "cutready", files: { "index.html": "<h1>x</h1>" } });
  assert.deepEqual(plan.ok && plan.planned, true);
  assert.equal(Object.keys(state.pages).length, 0);
  assert.equal((await gw.call("neon", "project.list", {})).ok, true, "a read is made as it is");
  assert.deepEqual(audit.entries().map((e) => e.outcome), ["planned", "ok"]);
});

test("the secret scan finds a stored secret or a real token written into a file, and finds nothing in a clean folder", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>hello</h1>");
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "node_modules", "x.js"), "sk_live_" + "a".repeat(24));
  assert.deepEqual(scanForSecrets(dir, ["tok_cloudflare_" + "x".repeat(24)]), []);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ token: "tok_cloudflare_" + "x".repeat(24) }));
  fs.writeFileSync(path.join(dir, "worker.js"), 'const k = "sk_test_' + "b".repeat(24) + '"; const db = "postgres://owner:hunter2pw@host/db";');
  const found = scanForSecrets(dir, ["tok_cloudflare_" + "x".repeat(24)]);
  assert.deepEqual(found.map((f) => `${f.file}: ${f.what}`).sort(), ["config.json: a stored secret", "worker.js: a database URL with a password", "worker.js: a payment key"]);
});

test("a pretend CutReady launch end to end: the page and its license service go up, payments, email and (for a hosted app) a database are set up, and no secret is in the app, the results or the log", async () => {
  const { gw, store, audit, state, home } = studio();
  const app = path.join(home, "work", "cutready");
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, "index.html"), "<h1>CutReady SVG</h1>");
  fs.writeFileSync(path.join(app, "worker.js"), "export default { fetch() { return new Response('ok'); } }");
  const results: unknown[] = [];
  const run = async (p: string, op: string, args: Record<string, unknown>): Promise<unknown> => {
    const r = await gw.call(p, op, args);
    assert.equal(r.ok, true, `${p}.${op}: ${JSON.stringify(r)}`);
    results.push(r);
    return (r as { result: unknown }).result;
  };
  const page = (await run("cloudflare", "pages.deploy", { project: "cutready", files: { "index.html": fs.readFileSync(path.join(app, "index.html"), "utf8") } })) as { url: string };
  assert.equal(page.url, "https://cutready.pages.dev");
  const worker = (await run("cloudflare", "worker.deploy", { name: "cutready-license", script: fs.readFileSync(path.join(app, "worker.js"), "utf8") })) as { url: string };
  const product = (await run("paddle", "product.create", { name: "CutReady SVG licence" })) as { id: string };
  await run("paddle", "price.create", { product: product.id, amountUsd: 79 });
  await run("paddle", "webhook.create", { url: `${worker.url}/paddle` });
  await run("cloudflare", "worker.setSecret", { name: "cutready-license", key: "PADDLE_WEBHOOK_SECRET", value: { $vault: "paddle.webhook_secret" } });
  const dom = (await run("resend", "domain.verify", { domain: "cutready.example" })) as { records: { type: string; name: string; content: string }[] };
  for (const r of dom.records) await run("cloudflare", "dns.add", { zone: "cutready.example", ...r });
  await run("resend", "email.send", { to: "buyer@example.test", subject: "Your licence", text: "Key: CRSV-TEST" });
  const db = (await run("neon", "project.create", { name: "cutready-hosted" })) as { id: string; connectionString: string };
  await run("neon", "migration.run", { project: db.id, sql: "create table licences (id text primary key);" });
  assert.equal(state.dns.length, 2);
  assert.equal(state.resend.sent.length, 1);
  assert.equal(state.neon.migrations.length, 1);
  assert.ok(store.get("neon", `dbUrl:${db.id}`)?.startsWith("postgres://"), "the connection string was kept in the store");
  // nowhere a model or a person would read is there a secret
  assert.deepEqual(scanForSecrets(app, store.values()), []);
  assert.ok(!JSON.stringify(results).includes("owner:") && !/pdl_ntfset_[a-z0-9]{20}/.test(JSON.stringify(results)));
  const log = fs.readFileSync(audit.file, "utf8");
  for (const v of store.values()) assert.ok(!log.includes(v), "no stored value appears in the audit log");
  assert.ok(audit.entries().length === 12 && audit.entries().every((e) => e.outcome === "ok"));
});

test("a secrets file written by hand in the plain per-service shape is read, closed to other users, and a broken one is never overwritten", () => {
  const home = tmp();
  const file = secretsPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ cloudflare: { account_id: "acc123456789", api_token: "cf_" + "x".repeat(30) }, paddle: { environment: "sandbox", api_key: "pdl_sdbx_apikey_" + "y".repeat(20), webhook_secret: "" } }, null, 2));
  const store = new SecretStore(file);
  assert.equal(store.isPrivate(), true);
  assert.deepEqual(store.connected(), ["cloudflare", "paddle"]);
  assert.equal(store.get("paddle", "environment"), "sandbox");
  store.set("neon", "database_url", "postgresql://u:pw123456@host/db");
  assert.equal(store.get("cloudflare", "account_id"), "acc123456789", "what was there is kept");
  fs.writeFileSync(file, "{ not json");
  assert.throws(() => store.set("resend", "api_key", "re_" + "z".repeat(20)), /not valid JSON/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
});

test("studio status reports what is connected, placeholders, a non-sandbox payment key and an open file, and never prints a value", async () => {
  const { studioStatus } = await import("../src/studio/status.js");
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  const cf = "cfsecret_" + "q".repeat(20);
  store.set("cloudflare", "account_id", "acc123456789");
  store.set("cloudflare", "api_token", cf);
  store.set("paddle", "environment", "sandbox");
  store.set("paddle", "api_key", "pdl_sdbx_apikey_" + "k".repeat(20));
  store.set("paddle", "client_token", "test_" + "c".repeat(20));
  store.set("paddle", "webhook_secret", "");
  store.set("resend", "api_key", "re_...");
  const r = studioStatus(store);
  const text = r.lines.map((l) => `${l.level} ${l.text}`).join("\n");
  assert.match(text, /ok cloudflare: connected/);
  assert.match(text, /ok paddle: connected .*empty for now: webhook_secret/);
  assert.match(text, /ok paddle: sandbox only/);
  assert.match(text, /fail resend: missing or still a placeholder: api_key/);
  assert.match(text, /fail neon: not connected/);
  assert.equal(r.ok, false);
  for (const v of [...store.values(), cf]) assert.ok(!text.includes(v), "no value is printed");
  store.set("paddle", "api_key", "pdl_live_apikey_" + "k".repeat(20));
  assert.match(studioStatus(store).lines.map((l) => l.text).join("\n"), /must be the sandbox/);
});

import { buildPlan, describePlan, promotePlan } from "../src/studio/plan.js";
import { goodFiles, hostedWorker, liteSql, pgSql, staticWorker, HEADERS, headersFile } from "./studioFixtures.js";
import { buildProblems, liveBlocker, runQaGate, schemaProblems, type LiveProbe } from "../src/studio/baseline.js";
import { chooseStack, requiredStack, STACKS } from "../src/studio/stacks.js";

const needs = (o: Partial<{ sells: boolean; accounts: boolean; keepsUserData: boolean; heavyData: boolean }> = {}) => ({ sells: true, accounts: false, keepsUserData: false, heavyData: false, ...o });
const licence = { productId: "cutready-svg", keyPrefix: "CRSV1", mailFrom: "CutReady SVG <licence@mail.cutready.example>", productName: "CutReady SVG" };
const stat = { files: goodFiles(), workerScript: staticWorker, licence };
const liteApp = { files: goodFiles(), workerScript: hostedWorker, sql: liteSql };
const pgApp = { files: goodFiles(), workerScript: hostedWorker, sql: pgSql() };

test("the stack is picked by a rule from what the idea needs; a smaller suggestion is overruled, a larger one is kept", () => {
  assert.equal(requiredStack(needs()).id, "static-licensed");
  assert.equal(requiredStack(needs({ accounts: true })).id, "cf-saas-lite");
  assert.equal(requiredStack(needs({ keepsUserData: true })).id, "cf-saas-lite");
  assert.equal(requiredStack(needs({ accounts: true, heavyData: true })).id, "pg-saas-full");
  assert.equal(requiredStack(needs({ heavyData: true })).id, "static-licensed", "heavy data nobody stores on a server is still only a page");
  assert.deepEqual({ ...chooseStack(needs({ accounts: true }), "static-licensed") }, { id: "cf-saas-lite", reason: requiredStack(needs({ accounts: true })).reason, overruled: "static-licensed" });
  assert.equal(chooseStack(needs(), "pg-saas-full").id, "pg-saas-full");
  assert.equal(chooseStack(needs({ accounts: true }), "not-a-stack").id, "cf-saas-lite");
  assert.ok(Object.values(STACKS).every((s) => s.isolation.length > 0));
});

test("a plan is described first (nothing is made), then promoted only with the exact hash that was approved; the CutReady plan ends with the same services as the pretend launch", async () => {
  const { gw, state, store } = studio();
  const plan = buildPlan({ name: "cutready", needs: needs(), ...stat, productName: "CutReady SVG licence", priceUsd: 79, emailDomain: "cutready.example", secrets: store.values() });
  assert.equal(plan.stackId, "static-licensed");
  assert.deepEqual(plan.steps.map((s) => s.id), ["db", "schema", "license", "licensekey", "paddlekey", "resendkey", "product", "price", "hook", "hooksecret", "site", "mail", "maildns"]);
  const d = await describePlan(plan, gw);
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.equal(Object.keys(state.pages).length + state.paddle.products.length + state.dns.length, 0, "a description makes nothing");
  assert.ok(d.steps.every((s) => s.outcome === "described"));
  // not approved, wrongly approved, or approved and then changed: nothing runs
  assert.match((await promotePlan(plan, "", gw) as { reason: string }).reason, /different plan/);
  assert.match((await promotePlan(plan, "0000", gw) as { reason: string }).reason, /different plan/);
  const edited = { ...plan, steps: plan.steps.map((s) => (s.id === "site" ? { ...s, args: { ...s.args, project: "other" } } : s)) };
  assert.match((await promotePlan(edited, plan.hash, gw) as { reason: string }).reason, /changed after it was made/);
  assert.equal(Object.keys(state.pages).length, 0);
  const done = await promotePlan(plan, plan.hash, gw);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(Object.keys(state.pages), ["cutready"]);
  assert.deepEqual(state.workers["cutready-license"]!.secrets, ["LICENSE_SIGNING_KEY", "PADDLE_API_KEY", "RESEND_API_KEY", "PADDLE_WEBHOOK_SECRET"]);
  assert.equal(state.workers["cutready-license"]!.vars!.PADDLE_ENV, "sandbox");
  assert.equal(state.workers["cutready-license"]!.d1, state.d1[0]!.id, "the licence service is bound to its database");
  assert.equal(state.d1[0]!.migrations.length, 1, "the table that remembers handled notices is made");
  assert.equal(state.paddle.prices[0]!.product, state.paddle.products[0]!.id, "the price used the product's id from the earlier step");
  assert.equal(state.paddle.hooks[0]!.url, "https://cutready-license.workers.dev/webhooks/paddle");
  assert.equal(state.dns.length, 2, "one record added for each the email service asked for");
  assert.ok(!JSON.stringify(done).includes(store.get("paddle", "webhook_secret")!), "no secret in the result");
});

test("the hosted profiles add their database, and the database address reaches the service by pointer only", async () => {
  const lite = buildPlan({ name: "notes-app", needs: needs({ accounts: true }), ...liteApp });
  assert.deepEqual(lite.steps.slice(0, 2).map((s) => `${s.provider}.${s.op}`), ["cloudflare.d1.create", "cloudflare.d1.migrate"]);
  const t1 = studio();
  assert.equal((await promotePlan(lite, lite.hash, t1.gw)).ok, true);
  assert.equal(t1.state.d1[0]!.migrations.length, 1);
  const full = buildPlan({ name: "ledger-app", needs: needs({ accounts: true, heavyData: true }), ...pgApp });
  assert.equal(full.stackId, "pg-saas-full");
  const t2 = studio();
  const run = await promotePlan(full, full.hash, t2.gw);
  assert.equal(run.ok, true, JSON.stringify(run));
  const id = t2.state.neon.projects[0]!.id;
  assert.deepEqual(t2.state.workers["ledger-app-license"]!.secrets, ["APP_ENCRYPTION_KEY", "DATABASE_URL", "PADDLE_WEBHOOK_SECRET"]);
  assert.ok(t2.store.get("neon", `dbUrl:${id}`));
  assert.deepEqual(t2.state.neon.roles.map((x) => [x.name, x.bypassRls]), [["app_user", false]], "the service connects as a role that cannot bypass row-level security");
  assert.ok(t2.store.get("neon", `appDbUrl:${id}`)!.includes("app_user:"), "its address is the app_user one, not the owner's");
  assert.ok(full.steps.findIndex((x) => x.id === "schema") < full.steps.findIndex((x) => x.id === "approle"), "the schema is made as the owner first");
  const logged = fs.readFileSync(t2.audit.file, "utf8");
  assert.ok(!logged.includes(t2.store.get("neon", `dbUrl:${id}`)!));
  assert.throws(() => buildPlan({ name: "x-app", needs: needs({ accounts: true }), files: liteApp.files, workerScript: liteApp.workerScript }), /needs a database schema/);
});

test("a plan is refused when a file holds a secret, a name is not valid, a service is not connected, or it stops at the first failed step and says what was done", async () => {
  const { store } = studio();
  assert.throws(() => buildPlan({ name: "cutready", needs: needs(), ...stat, files: { "index.html": "sk_live_" + "a".repeat(24) } }), /index\.html holds a payment key/);
  assert.throws(() => buildPlan({ name: "cutready", needs: needs(), ...stat, files: { "a.txt": `x ${store.get("cloudflare", "api_token")} y` }, secrets: store.values() }), /a stored secret/);
  assert.throws(() => buildPlan({ name: "Bad Name", needs: needs(), ...stat }), /lowercase/);
  const plan = buildPlan({ name: "cutready", needs: needs(), ...stat, priceUsd: 79 });
  const noPaddle = studio({ connect: ["cloudflare"] });
  const d = await describePlan(plan, noPaddle.gw);
  assert.equal(d.ok, false);
  assert.match(d.steps.find((s) => s.outcome === "refused")!.reason!, /paddle is not connected/);
  const p = await promotePlan(plan, plan.hash, noPaddle.gw);
  assert.deepEqual(p.ok === false && { at: p.failedAt, done: p.done }, { at: "paddlekey", done: ["db", "schema", "license", "licensekey"] });
  // a plan that uses an operation its stack does not list is refused before anything runs
  const sneaky = { ...plan, steps: [...plan.steps, { id: "x", provider: "neon", op: "project.create", args: { name: "x" }, why: "" }] };
  const fresh = studio();
  const r = await promotePlan({ ...sneaky, hash: plan.hash }, plan.hash, fresh.gw);
  assert.equal(r.ok, false);
  assert.equal(Object.keys(fresh.state.pages).length, 0);
});

test("the build is not planned unless its schema, code and headers file meet the security baseline", () => {
  const ok = (o: Partial<typeof stat>) => buildProblems("static-licensed", o.files ?? stat.files, o.workerScript ?? stat.workerScript);
  assert.deepEqual(ok({}), []);
  assert.deepEqual(buildProblems("pg-saas-full", pgApp.files, pgApp.workerScript), []);
  assert.deepEqual(schemaProblems("pg-saas-full", pgApp.sql), []);
  assert.deepEqual(schemaProblems("cf-saas-lite", liteSql), []);
  assert.match(ok({ files: { "index.html": "x" } }).join(), /_headers file is needed/);
  assert.match(ok({ files: goodFiles({ ...HEADERS, "Strict-Transport-Security": "max-age=60" }) }).join(), /_headers: missing Strict-Transport-Security/);
  assert.match(ok({ files: goodFiles({ ...HEADERS, "Content-Security-Policy": "script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'" }) }).join(), /script-src allows more than itself and Paddle/);
  assert.match(ok({ workerScript: staticWorker.replace("Paddle-Signature", "x") }).join(), /no Paddle-Signature/);
  assert.match(ok({ workerScript: staticWorker.replace("crypto.subtle.verify", "x") }).join(), /constant time/);
  assert.match(ok({ workerScript: staticWorker.replace("300", "9999") }).join(), /5 minute limit/);
  assert.match(buildProblems("cf-saas-lite", liteApp.files, liteApp.workerScript + " localStorage.setItem('t', t)").join(), /localStorage/);
  assert.match(buildProblems("cf-saas-lite", liteApp.files, liteApp.workerScript.replace("SameSite=Lax", "")).join(), /no SameSite=Lax/);
  assert.match(buildProblems("cf-saas-lite", liteApp.files, staticWorker).join(), /no HttpOnly[\s\S]*no AES-GCM/);
  const noForce = pgApp.sql.replace("alter table audit_logs force row level security;", "");
  assert.match(schemaProblems("pg-saas-full", noForce).join(), /not forced on audit_logs/);
  assert.match(schemaProblems("pg-saas-full", pgApp.sql.replace("current_setting('app.current_user_id', true)", "true")).join(), /no policy scoped to current_setting/);
  assert.match(schemaProblems("pg-saas-full", pgApp.sql + " alter role app_user bypassrls;").join(), /BYPASSRLS/);
  assert.match(schemaProblems("pg-saas-full", pgApp.sql.replace("event_id text primary key", "event_id text")).join(), /event_id must be UNIQUE/);
  assert.match(schemaProblems("cf-saas-lite", "create table notes (id text); create table processed_webhooks (event_id text unique);").join(), /notes has no tenant_id/);
  assert.throws(() => buildPlan({ name: "no-rls", needs: needs({ accounts: true, heavyData: true }), ...pgApp, sql: noForce }), /does not meet the security baseline[\s\S]*not forced on audit_logs/);
});

const goodProbe = (o: Partial<LiveProbe> = {}): LiveProbe => {
  const rows = 0;
  return {
    overlay: async () => ({ opened: true, violations: [], iframe: { position: "fixed", width: 1280, height: 800 }, viewport: { width: 1280, height: 800 } }),
    get: async () => ({ status: 200, headers: Object.fromEntries(Object.entries(HEADERS).map(([k, v]) => [k.toLowerCase(), v])) }),
    post: async () => ({ status: 401 }),
    rowsWritten: async () => rows,
    seedTenants: async () => ({ a: { id: "ua", recordId: "ra" }, b: { id: "ub", recordId: "rb" } }),
    recordAs: async (u, r) => (u === "ua" && r === "ra" ? { status: 200, rows: 1 } : { status: 404, rows: 0 }),
    rolePosture: async () => ({ bypassRls: false, superuser: false, owner: false, unforcedTables: [] }),
    ...o,
  };
};

test("nothing goes live until the live security checks for its profile have all passed on this exact plan", async () => {
  const url = "https://ledger-app.pages.dev";
  const full = buildPlan({ name: "ledger-app", needs: needs({ accounts: true, heavyData: true }), ...pgApp });
  const lite = buildPlan({ name: "notes-app", needs: needs({ accounts: true }), ...liteApp });
  const stat1 = buildPlan({ name: "cutready", needs: needs(), ...stat });
  assert.match(liveBlocker(full, undefined)!, /have not been run/);
  const good = await runQaGate(full, url, goodProbe());
  assert.deepEqual(good.checks.map((c) => c.id), ["headers", "webhook-spoof", "browser-overlay", "tenant-leak", "role-posture"]);
  assert.equal(liveBlocker(full, good), undefined);
  assert.deepEqual((await runQaGate(stat1, url, goodProbe())).checks.map((c) => c.id), ["headers", "webhook-spoof", "browser-overlay"], "a product with no stored customers has no tenant checks");
  assert.deepEqual((await runQaGate(lite, url, goodProbe())).checks.map((c) => c.id), ["headers", "webhook-spoof", "browser-overlay", "tenant-leak"]);
  assert.match(liveBlocker(lite, good)!, /different plan/);
  // each failure blocks, and says which
  const bad = async (o: Partial<LiveProbe>, u = url) => liveBlocker(full, await runQaGate(full, u, goodProbe(o)));
  assert.match((await bad({}, "http://ledger-app.pages.dev"))!, /headers check failed: .*not https/);
  assert.match((await bad({ get: async () => ({ status: 200, headers: {} }) }))!, /headers check failed: .*Strict-Transport-Security, Content-Security-Policy/);
  let rows = 0;
  assert.match((await bad({ post: async () => ((rows += 1), { status: 200 }), rowsWritten: async () => rows }))!, /webhook-spoof check failed: A forged notice got 200 and 1 row/);
  assert.match((await bad({ post: async () => ({ status: 500 }) }))!, /webhook-spoof check failed/);
  assert.match((await bad({ recordAs: async () => ({ status: 200, rows: 1 }) }))!, /tenant-leak check failed: Customer A reached another/);
  assert.match((await bad({ recordAs: async () => ({ status: 404, rows: 0 }) }))!, /could not read their own record/);
  assert.match((await bad({ rolePosture: async () => ({ bypassRls: true, superuser: false, owner: true, unforcedTables: ["users"] }) }))!, /role-posture check failed: the app role can bypass[\s\S]*owns the tables[\s\S]*not forced on users/);
  assert.match((await bad({ seedTenants: async () => { throw new Error("no database"); } }))!, /could not run: no database/);
  // a report with a check removed is not enough
  const partial = { ...good, checks: good.checks.filter((c) => c.id !== "tenant-leak") };
  assert.match(liveBlocker(full, partial)!, /tenant-leak check is missing/);
});

test("a zone given to the plan is put on Full (Strict) TLS with Always Use HTTPS", async () => {
  const { gw, state } = studio();
  const plan = buildPlan({ name: "cutready", needs: needs(), ...stat, zone: "cutready.example" });
  assert.deepEqual(plan.steps.filter((s) => s.op === "zone.setting").map((s) => [s.args.setting, s.args.value]), [["ssl", "strict"], ["always_use_https", "on"]]);
  assert.equal((await promotePlan(plan, plan.hash, gw)).ok, true);
  assert.deepEqual(state.zones["cutready.example"], { ssl: "strict", always_use_https: "on" });
});

test("a promotion can resume: steps already done are not run again, their earlier results stand in, and what comes after uses them", async () => {
  const a = studio();
  const plan = buildPlan({ name: "cutready", needs: needs(), ...stat, priceUsd: 79 });
  // an earlier run made the database and stopped
  const db = await a.gw.call("cloudflare", "d1.create", { name: "cutready" });
  assert.deepEqual(db.ok && (db.result as { reused: boolean }).reused, false);
  const again = await a.gw.call("cloudflare", "d1.create", { name: "cutready" });
  assert.deepEqual(again.ok && (again.result as { reused: boolean }).reused, true, "the same name finds the same database");
  assert.equal(a.state.d1.length, 1);
  const id = (db as { result: { id: string } }).result.id;
  const run = await promotePlan(plan, plan.hash, a.gw, { known: { db: { id }, schema: { applied: true } } });
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(a.state.d1.length, 1, "no second database");
  assert.equal(a.state.d1[0]!.migrations.length, 0, "the schema step was not run again");
  assert.equal(a.state.workers["cutready-license"]!.d1, id, "the service is bound to the database that was already there");
  assert.deepEqual(await promotePlan(plan, plan.hash, a.gw, { known: { nope: 1 } }), { ok: false, reason: "nope is not a step of this plan.", done: [] });
  assert.match((await promotePlan(plan, "other", a.gw, { known: { db: { id } } }) as { reason: string }).reason, /different plan/);
});
