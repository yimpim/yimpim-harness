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
  for (const p of opts.connect ?? ["cloudflare", "paddle", "resend", "neon"]) store.set(p, "token", `tok_${p}_${"x".repeat(24)}`);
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
  const secret = store.get("paddle", "webhookSecret")!;
  assert.match(secret, /^pdl_ntfset_/);
  assert.ok(!JSON.stringify(made).includes(secret), "the secret a service hands back goes to the store, not to the caller");
  assert.match(JSON.stringify((made as { result: unknown }).result), /\[secret\]/);
  await gw.call("cloudflare", "worker.deploy", { name: "cutready", script: "export default {}" });
  const set = await gw.call("cloudflare", "worker.setSecret", { name: "cutready", key: "PADDLE_WEBHOOK_SECRET", value: { $vault: "paddle.webhookSecret" } });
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
  await run("cloudflare", "worker.setSecret", { name: "cutready-license", key: "PADDLE_WEBHOOK_SECRET", value: { $vault: "paddle.webhookSecret" } });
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
