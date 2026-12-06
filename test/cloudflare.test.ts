import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AuditLog } from "../src/studio/audit.js";
import { cloudflareProvider, type Fetch, type Wrangler } from "../src/studio/cloudflare.js";
import { Gateway } from "../src/studio/gateway.js";
import { KillSwitch } from "../src/studio/killSwitch.js";
import { SecretStore, secretsPath } from "../src/studio/secrets.js";
import { checkHeaders, buildProblems } from "../src/studio/baseline.js";
import { HEADERS, goodFiles, staticWorker } from "./studioFixtures.js";

const TOKEN = "cf_token_" + "t".repeat(32);
const ACCOUNT = "a".repeat(32);

interface Seen {
  method: string;
  path: string;
  auth: string | undefined;
  body: unknown;
  form?: FormData;
}

/** A pretend Cloudflare: each "METHOD /path" answers with a result (or an error); everything it was asked is kept. */
function pretend(routes: Record<string, unknown | { status: number; errors: { code: number; message: string }[] }>) {
  const seen: Seen[] = [];
  const f: Fetch = async (url, init) => {
    const p = url.replace("https://api.cloudflare.com/client/v4", "");
    const key = `${init?.method ?? "GET"} ${p.split("?")[0]}`;
    seen.push({ method: init?.method ?? "GET", path: p, auth: init?.headers?.authorization, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, ...(init?.body instanceof FormData ? { form: init.body } : {}) });
    const r = routes[key];
    if (r && typeof r === "object" && "errors" in r) return { status: (r as unknown as { status: number }).status, json: async () => ({ success: false, errors: (r as { errors: unknown }).errors }) };
    if (!(key in routes)) return { status: 404, json: async () => ({ success: false, errors: [{ code: 7003, message: "No route" }] }) };
    return { status: 200, json: async () => ({ success: true, result: r }) };
  };
  return { f, seen };
}

function setup(routes: Record<string, unknown>, wrangler?: Wrangler) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cf-"));
  const store = new SecretStore(secretsPath(home));
  store.set("cloudflare", "api_token", TOKEN);
  store.set("cloudflare", "account_id", ACCOUNT);
  const net = pretend(routes);
  const audit = new AuditLog(path.join(home, ".yimpim", "audit.log"), () => store.values());
  const gw = new Gateway({ providers: [cloudflareProvider({ fetch: net.f, ...(wrangler ? { wrangler } : {}) })], store, audit, kill: new KillSwitch(path.join(home, ".yimpim", "KILL")) });
  return { gw, net, audit, store };
}

const A = `/accounts/${ACCOUNT}`;

test("verify checks the token and probes what it can reach with reads only, and reports a missing permission without failing the others", async () => {
  const { gw, net } = setup({
    "GET /user/tokens/verify": { status: "active" },
    [`GET ${A}`]: { name: "Dedicated account" },
    [`GET ${A}/workers/scripts`]: [{ id: "w" }],
    [`GET ${A}/workers/subdomain`]: { subdomain: "studio" },
    [`GET ${A}/pages/projects`]: [],
    [`GET ${A}/d1/database`]: [],
    "GET /zones": [{ name: "sticksense.net" }],
  });
  const r = await gw.call("cloudflare", "account.verify");
  assert.equal(r.ok, true);
  const out = (r as { result: { tokenStatus: string; ok: boolean; access: { what: string; ok: boolean; detail: string }[] } }).result;
  assert.equal(out.tokenStatus, "active");
  assert.equal(out.ok, true);
  assert.deepEqual(out.access.map((x) => x.what), ["account", "workers", "workers.dev address", "pages", "d1", "zones"]);
  assert.equal(out.access.find((x) => x.what === "zones")!.detail, "sticksense.net");
  assert.ok(net.seen.every((s) => s.method === "GET"), "verify only reads");
  assert.ok(net.seen.every((s) => s.auth === `Bearer ${TOKEN}`));
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test("verify falls back to the account endpoint for an account-owned token, and names the permission that is missing", async () => {
  const { gw } = setup({
    [`GET ${A}/tokens/verify`]: { status: "active" },
    [`GET ${A}`]: { name: "x" },
    [`GET ${A}/workers/scripts`]: [],
    [`GET ${A}/workers/subdomain`]: { subdomain: "s" },
    [`GET ${A}/pages/projects`]: [],
    "GET /zones": [],
  });
  const out = ((await gw.call("cloudflare", "account.verify")) as { result: { checkedAs: string; ok: boolean; access: { what: string; ok: boolean; detail: string }[] } }).result;
  assert.equal(out.checkedAs, "account");
  assert.equal(out.ok, false);
  assert.deepEqual(out.access.filter((x) => !x.ok).map((x) => x.what), ["d1"]);
});

test("a worker is uploaded as a module that keeps its secrets, bound to its database, given a workers.dev address, and its address is built from the account's", async () => {
  const { gw, net } = setup({
    [`PUT ${A}/workers/scripts/shop-license`]: { id: "shop-license" },
    [`POST ${A}/workers/scripts/shop-license/subdomain`]: { enabled: true },
    [`GET ${A}/workers/subdomain`]: { subdomain: "studio" },
  });
  const r = await gw.call("cloudflare", "worker.deploy", { name: "shop-license", script: "export default {}", d1: "d1-id-1" });
  assert.deepEqual(r.ok && r.result, { url: "https://shop-license.studio.workers.dev" });
  const put = net.seen.find((s) => s.method === "PUT")!;
  const meta = JSON.parse(await (put.form!.get("metadata") as Blob).text());
  assert.deepEqual(meta, { main_module: "worker.js", compatibility_date: "2025-01-01", keep_bindings: ["secret_text", "secret_key"], bindings: [{ type: "d1", name: "DB", id: "d1-id-1" }] });
  assert.equal(await (put.form!.get("worker.js") as Blob).text(), "export default {}");
  assert.match(((await gw.call("cloudflare", "worker.deploy", { name: "Bad Name", script: "x" })) as { reason: string }).reason, /lowercase letters/);
});

test("the encryption key is made in memory, uploaded as a Worker secret, never returned or logged, and an existing one is never replaced", async () => {
  const puts: { name: string; text: string; type: string }[] = [];
  let existing: { name: string }[] = [];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cf-"));
  const store = new SecretStore(secretsPath(home));
  store.set("cloudflare", "api_token", TOKEN);
  store.set("cloudflare", "account_id", ACCOUNT);
  const f: Fetch = async (url, init) => {
    if (init?.method === "PUT") puts.push(JSON.parse(init.body as string));
    return { status: 200, json: async () => ({ success: true, result: init?.method === "PUT" ? { name: "k" } : existing }) };
  };
  const audit = new AuditLog(path.join(home, ".yimpim", "audit.log"), () => store.values());
  const gw = new Gateway({ providers: [cloudflareProvider({ fetch: f })], store, audit, kill: new KillSwitch(path.join(home, "KILL")) });
  const first = await gw.call("cloudflare", "worker.generateSecret", { name: "shop-license", key: "APP_ENCRYPTION_KEY" });
  assert.deepEqual(first.ok && first.result, { key: "APP_ENCRYPTION_KEY", kept: false, bits: 256 });
  assert.equal(puts.length, 1);
  assert.equal(puts[0]!.type, "secret_text");
  assert.equal(Buffer.from(puts[0]!.text, "base64").length, 32, "256 bits");
  assert.ok(!JSON.stringify(first).includes(puts[0]!.text));
  assert.ok(!fs.readFileSync(audit.file, "utf8").includes(puts[0]!.text));
  assert.deepEqual(store.credentials("cloudflare"), { api_token: TOKEN, account_id: ACCOUNT }, "not kept in the secrets file either");
  existing = [{ name: "APP_ENCRYPTION_KEY" }];
  const again = await gw.call("cloudflare", "worker.generateSecret", { name: "shop-license", key: "APP_ENCRYPTION_KEY" });
  assert.deepEqual(again.ok && again.result, { key: "APP_ENCRYPTION_KEY", kept: true });
  assert.equal(puts.length, 1, "replacing it would make what it encrypted unreadable");
  existing = [];
  await gw.call("cloudflare", "worker.generateSecret", { name: "other-license", key: "APP_ENCRYPTION_KEY" });
  assert.notEqual(puts[1]!.text, puts[0]!.text, "every worker has its own key");
});

test("zone settings and DNS go to the zone found by name, only the two settings the studio changes are allowed, and an API error is reported without the token", async () => {
  const { gw, net } = setup({
    "GET /zones": [{ id: "zone1", name: "shop.example" }],
    "PATCH /zones/zone1/settings/ssl": {},
    "PATCH /zones/zone1/settings/always_use_https": {},
    "GET /zones/zone1/dns_records": [],
    "POST /zones/zone1/dns_records": { id: "rec1" },
  });
  assert.equal((await gw.call("cloudflare", "zone.setting", { zone: "shop.example", setting: "ssl", value: "strict" })).ok, true);
  assert.equal((await gw.call("cloudflare", "zone.setting", { zone: "shop.example", setting: "always_use_https", value: "on" })).ok, true);
  assert.deepEqual(net.seen.filter((s) => s.method === "PATCH").map((s) => s.body), [{ value: "strict" }, { value: "on" }]);
  assert.match(((await gw.call("cloudflare", "zone.setting", { zone: "shop.example", setting: "development_mode", value: "on" })) as { reason: string }).reason, /not one the studio changes/);
  assert.equal((await gw.call("cloudflare", "dns.add", { zone: "shop.example", type: "TXT", name: "x.shop.example", content: "v=spf1" })).ok, true);
  const none = setup({ "GET /zones": [] });
  assert.match(((await none.gw.call("cloudflare", "dns.add", { zone: "elsewhere.example", type: "TXT", name: "x", content: "y" })) as { reason: string }).reason, /not on this account/);
  const denied = setup({ "GET /zones": [{ id: "z", name: "a" }], "GET /zones/z/dns_records": [], "POST /zones/z/dns_records": { status: 403, errors: [{ code: 10000, message: "Authentication error" }] } });
  const r = await denied.gw.call("cloudflare", "dns.add", { zone: "a", type: "TXT", name: "n", content: "c" });
  assert.match((r as { reason: string }).reason, /failed \(403\): 10000 Authentication error/);
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test("a page goes up through wrangler with the token in its environment only, from a folder that is removed afterwards, and a file name that climbs out is refused", async () => {
  const calls: { args: string[]; env: Record<string, string>; dir: string }[] = [];
  const wrangler: Wrangler = async (args, env, cwd) => {
    calls.push({ args, env, dir: cwd });
    assert.ok(fs.existsSync(path.join(cwd, "index.html")) && fs.existsSync(path.join(cwd, "_headers")));
    return { code: 0, out: "ok" };
  };
  const { gw } = setup({ [`GET ${A}/pages/projects/shop`]: { name: "shop" } }, wrangler);
  const r = await gw.call("cloudflare", "pages.deploy", { project: "shop", files: goodFiles() });
  assert.deepEqual(r.ok && r.result, { url: "https://shop.pages.dev", files: 2 });
  assert.equal(calls[0]!.env.CLOUDFLARE_API_TOKEN, TOKEN);
  assert.ok(!calls[0]!.args.join(" ").includes(TOKEN), "never in an argument");
  assert.equal(fs.existsSync(calls[0]!.dir), false, "the folder is removed");
  assert.match(((await gw.call("cloudflare", "pages.deploy", { project: "shop", files: { "../evil.html": "x" } })) as { reason: string }).reason, /not allowed/);
  const failing = setup({ [`GET ${A}/pages/projects/shop`]: {} }, async () => ({ code: 1, out: "boom\nlast line" }));
  assert.match(((await failing.gw.call("cloudflare", "pages.deploy", { project: "shop", files: goodFiles() })) as { reason: string }).reason, /wrangler pages deploy failed: boom last line/);
});

test("the checkout directives: a policy without Paddle's frame and API hosts, or with a wider one, is not accepted, and the live check looks for them too", async () => {
  const cspWith = (extra: string): Record<string, string> => ({ ...HEADERS, "Content-Security-Policy": `default-src 'self'; script-src 'self' https://cdn.paddle.com; style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com; style-src-elem 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com 'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='; style-src-attr 'unsafe-inline'; ${extra} frame-ancestors 'none'; object-src 'none'` });
  const all = "https://buy.paddle.com https://sandbox-buy.paddle.com https://api.paddle.com https://sandbox-api.paddle.com";
  const problems = (h: Record<string, string>) => buildProblems("static-licensed", goodFiles(h), staticWorker).join("\n");
  assert.equal(problems(HEADERS), "");
  assert.match(problems(cspWith("")), /_headers: the Content-Security-Policy has no frame-src/);
  assert.match(problems(cspWith(`frame-src 'self' ${all}; connect-src 'self' https://api.paddle.com;`)), /_headers: connect-src must allow https:\/\/buy\.paddle\.com, https:\/\/sandbox-buy\.paddle\.com, https:\/\/sandbox-api\.paddle\.com/);
  assert.match(problems(cspWith(`frame-src 'self' ${all} *; connect-src 'self' ${all};`)), /frame-src allows more than itself and Paddle \(\*\)/);
  assert.match(problems(cspWith(`frame-src 'self' ${all}; connect-src 'self' ${all} https://evil.example;`)), /connect-src allows more than itself and Paddle \(https:\/\/evil\.example\)/);
  assert.match(problems({ ...HEADERS, "Content-Security-Policy": HEADERS["Content-Security-Policy"].replace(" style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com;", "") }), /has no style-src/);
  assert.match(problems({ ...HEADERS, "Content-Security-Policy": HEADERS["Content-Security-Policy"].replace("style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com", "style-src 'self'") }), /style-src must allow https:\/\/cdn\.paddle\.com, https:\/\/sandbox-cdn\.paddle\.com/);
  assert.match(problems({ ...HEADERS, "Content-Security-Policy": HEADERS["Content-Security-Policy"].replace("style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com", "style-src 'self' 'unsafe-inline' https://cdn.paddle.com") }), /style-src allows more than itself and Paddle \('unsafe-inline'\)/);
  const live = (csp: string) => checkHeaders("https://shop.pages.dev", { get: async () => ({ status: 200, headers: Object.fromEntries(Object.entries({ ...HEADERS, "Content-Security-Policy": csp }).map(([k, v]) => [k.toLowerCase(), v])) }) } as never);
  assert.equal((await live(HEADERS["Content-Security-Policy"])).pass, true);
  assert.match((await live("script-src 'self' https://cdn.paddle.com; frame-ancestors 'none'; object-src 'none'")).detail, /Content-Security-Policy has no frame-src/);
  assert.match((await live(HEADERS["Content-Security-Policy"].replace("style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com", "style-src 'self'"))).detail, /style-src must allow/);
});

test("an account that has not made its workers.dev address yet is a warning with the one thing to do, not a missing permission", async () => {
  const { gw } = setup({
    "GET /user/tokens/verify": { status: "active" },
    [`GET ${A}`]: { name: "x" },
    [`GET ${A}/workers/scripts`]: [],
    [`GET ${A}/pages/projects`]: [],
    [`GET ${A}/d1/database`]: [],
    "GET /zones": [],
    [`GET ${A}/workers/subdomain`]: { status: 404, errors: [{ code: 10007, message: "You do not have a workers.dev subdomain." }] },
  });
  const out = ((await gw.call("cloudflare", "account.verify")) as { result: { ok: boolean; access: { what: string; ok: boolean; warn?: boolean; detail: string }[] } }).result;
  assert.equal(out.ok, true);
  const w = out.access.find((x) => x.what === "workers.dev address")!;
  assert.deepEqual([w.ok, w.warn], [true, true]);
  assert.match(w.detail, /open Workers & Pages once/);
});

test("the workers.dev subdomain is registered once on the person's say-so and never changed, and a D1 database that already exists is reused by name", async () => {
  const put = setup({
    [`GET ${A}/workers/subdomain`]: { status: 404, errors: [{ code: 10007, message: "You do not have a workers.dev subdomain." }] },
    [`PUT ${A}/workers/subdomain`]: { subdomain: "shopname" },
  });
  const r = await put.gw.call("cloudflare", "account.subdomain", { name: "shopname" });
  assert.deepEqual(r.ok && r.result, { subdomain: "shopname", kept: false });
  assert.deepEqual(put.net.seen.find((s) => s.method === "PUT")!.body, { subdomain: "shopname" });
  const set = setup({ [`GET ${A}/workers/subdomain`]: { subdomain: "already" } });
  assert.deepEqual((await set.gw.call("cloudflare", "account.subdomain", { name: "other" })).ok && true, true);
  assert.ok(set.net.seen.every((s) => s.method === "GET"), "an existing subdomain is left alone");
  assert.equal(((await set.gw.call("cloudflare", "account.subdomain", { name: "Bad Name" })) as { reason: string }).reason.includes("lowercase"), true);

  const found = setup({ [`GET ${A}/d1/database`]: [{ uuid: "db-1", name: "shop" }, { uuid: "db-2", name: "shop-other" }] });
  const reused = await found.gw.call("cloudflare", "d1.create", { name: "shop" });
  assert.deepEqual(reused.ok && reused.result, { id: "db-1", name: "shop", reused: true });
  assert.ok(found.net.seen.every((s) => s.method === "GET"), "nothing was created");
  const fresh = setup({ [`GET ${A}/d1/database`]: [], [`POST ${A}/d1/database`]: { uuid: "db-9", name: "shop" } });
  assert.deepEqual((await fresh.gw.call("cloudflare", "d1.create", { name: "shop" })).ok && true, true);
});

test("d1.query reads: one SELECT passes, anything that could change data is refused before any call", async () => {
  const { gw, net } = setup({ [`POST ${A}/d1/database/db-1/query`]: [{ results: [{ n: 0 }] }] });
  const ok = await gw.call("cloudflare", "d1.query", { database: "db-1", sql: "select count(*) as n from processed_webhooks" });
  assert.deepEqual(ok.ok && ok.result, [{ n: 0 }]);
  for (const sql of ["delete from processed_webhooks", "select 1; drop table processed_webhooks", "  insert into t values (1)", "pragma writable_schema=1"]) {
    assert.match(((await gw.call("cloudflare", "d1.query", { database: "db-1", sql })) as { reason: string }).reason, /Only a single SELECT/, sql);
  }
  assert.equal(net.seen.length, 1, "only the SELECT went out");
});

test("a DNS record that is already there, with or without quotes round its text, is kept and not added again; a different value is added", async () => {
  const { gw, net } = setup({
    "GET /zones": [{ id: "z1", name: "shop.example" }],
    "GET /zones/z1/dns_records": [{ id: "r-old", type: "TXT", content: '"p=MIGfABC"' }, { id: "r-cname", type: "CNAME", content: "send.forge.rmta.net" }],
    "POST /zones/z1/dns_records": { id: "r-new" },
  });
  const same = await gw.call("cloudflare", "dns.add", { zone: "shop.example", type: "TXT", name: "resend._domainkey.mail", content: "p=MIGfABC" });
  assert.deepEqual(same.ok && same.result, { added: "r-old", reused: true });
  const cname = await gw.call("cloudflare", "dns.add", { zone: "shop.example", type: "CNAME", name: "send.mail", content: "send.forge.rmta.net" });
  assert.deepEqual(cname.ok && cname.result, { added: "r-cname", reused: true });
  assert.ok(net.seen.every((s) => s.method === "GET"), "nothing was added");
  assert.match(net.seen[1]!.path, /name=resend\._domainkey\.mail\.shop\.example|name=resend._domainkey.mail.shop.example/);
  const other = await gw.call("cloudflare", "dns.add", { zone: "shop.example", type: "TXT", name: "x.mail", content: "different" });
  assert.deepEqual(other.ok && other.result, { added: "r-new" });
});

test("the Paddle overlay baseline: style elements only from the page, Paddle and its one hashed element; inline style attributes allowed; scripts stay strict", async () => {
  const csp = HEADERS["Content-Security-Policy"];
  const problems = (policy: string) => buildProblems("static-licensed", goodFiles({ ...HEADERS, "Content-Security-Policy": policy }), staticWorker).join("\n");
  assert.equal(problems(csp), "");
  assert.match(problems(csp.replace(" 'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='", "")), /style-src-elem must allow 'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='/);
  assert.match(problems(csp.replace("style-src-elem 'self'", "style-src-elem 'unsafe-inline' 'self'")), /style-src-elem allows more than itself, Paddle and its one style element \('unsafe-inline'\)/);
  assert.match(problems(csp.replace("style-src-attr 'unsafe-inline'; ", "")), /style-src-attr must be exactly 'unsafe-inline'/);
  assert.match(problems(csp.replace("style-src-attr 'unsafe-inline'", "style-src-attr 'self'")), /style-src-attr must be exactly/);
  assert.match(problems(csp.replace("style-src-elem 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com 'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='; ", "")), /no style-src-elem/);
  assert.match(problems(csp.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")), /script-src allows more than itself and Paddle/, "scripts stay strict");
  assert.match(problems(csp.replace("style-src 'self' https://cdn", "style-src 'self' 'unsafe-inline' https://cdn")), /style-src allows more than itself and Paddle/);
  const live = (p: string) => checkHeaders("https://shop.pages.dev", { get: async () => ({ status: 200, headers: Object.fromEntries(Object.entries({ ...HEADERS, "Content-Security-Policy": p }).map(([k, v]) => [k.toLowerCase(), v])) }) } as never);
  assert.equal((await live(csp)).pass, true);
  assert.match((await live(csp.replace("style-src-attr 'unsafe-inline'; ", ""))).detail, /style-src-attr must be exactly/);
});
