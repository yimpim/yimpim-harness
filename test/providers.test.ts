import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AuditLog } from "../src/studio/audit.js";
import { cloudflareProvider, type Fetch } from "../src/studio/cloudflare.js";
import { emptyFakeState, fakeProviders } from "../src/studio/fake.js";
import { Gateway } from "../src/studio/gateway.js";
import { KillSwitch } from "../src/studio/killSwitch.js";
import { paddleProvider } from "../src/studio/paddle.js";
import { buildPlan, promotePlan } from "../src/studio/plan.js";
import { resendProvider } from "../src/studio/resend.js";
import { scanForSecrets } from "../src/studio/scan.js";
import { SecretStore, secretsPath } from "../src/studio/secrets.js";
import { goodFiles, staticWorker } from "./studioFixtures.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "prov-"));

function rig(providers: ConstructorParameters<typeof Gateway>[0]["providers"], creds: Record<string, Record<string, string>>) {
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  for (const [p, kv] of Object.entries(creds)) for (const [k, v] of Object.entries(kv)) store.set(p, k, v);
  const audit = new AuditLog(path.join(home, ".yimpim", "audit.log"), () => store.values());
  return { store, audit, gw: new Gateway({ providers, store, audit, kill: new KillSwitch(path.join(home, "KILL")) }) };
}

interface Sent {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}
const answer = (list: Sent[], routes: Record<string, { status?: number; body: unknown }>): Fetch => async (url, init) => {
  const method = init?.method ?? "GET";
  list.push({ method, url, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined });
  const r = routes[`${method} ${url.replace(/^https:\/\/[^/]+/, "")}`] ?? { status: 404, body: { message: "no route" } };
  return { status: r.status ?? 200, json: async () => r.body };
};

const PADDLE_KEY = "pdl_sdbx_apikey_" + "k".repeat(24);

test("Paddle: sandbox only, a price in cents, and the endpoint's signing secret goes to the store and never to the caller", async () => {
  const sent: Sent[] = [];
  const f = answer(sent, {
    "POST /products": { body: { data: { id: "pro_1", name: "CutReady" } } },
    "POST /prices": { body: { data: { id: "pri_1", product_id: "pro_1" } } },
    "POST /notification-settings": { body: { data: { id: "ntfset_1", endpoint_secret_key: "pdl_ntfset_" + "q".repeat(32) } } },
  });
  const { gw, store } = rig([paddleProvider({ fetch: f })], { paddle: { environment: "sandbox", api_key: PADDLE_KEY, client_token: "test_" + "c".repeat(20), webhook_secret: "" } });
  assert.deepEqual((await gw.call("paddle", "product.create", { name: "CutReady" })).ok && true, true);
  const price = await gw.call("paddle", "price.create", { product: "pro_1", amountUsd: 79 });
  assert.equal(price.ok, true);
  assert.deepEqual(sent[1]!.body!.unit_price, { amount: "7900", currency_code: "USD" });
  const hook = await gw.call("paddle", "webhook.create", { url: "https://x.workers.dev/webhooks/paddle" });
  assert.equal(hook.ok, true);
  assert.ok(sent.every((s) => s.url.startsWith("https://sandbox-api.paddle.com/")));
  assert.deepEqual(sent[2]!.body!.subscribed_events, ["transaction.completed"]);
  assert.match(store.get("paddle", "webhook_secret")!, /^pdl_ntfset_q+$/);
  assert.ok(!JSON.stringify(hook).includes("ntfset_q"), "the secret is not in the result");
  const live = rig([paddleProvider({ fetch: f })], { paddle: { environment: "production", api_key: "pdl_live_apikey_" + "k".repeat(24) } });
  assert.match(((await live.gw.call("paddle", "product.create", { name: "x" })) as { reason: string }).reason, /only works with the sandbox/);
  const wrongKey = rig([paddleProvider({ fetch: f })], { paddle: { environment: "sandbox", api_key: "pdl_live_apikey_" + "k".repeat(24) } });
  assert.match(((await wrongKey.gw.call("paddle", "product.create", { name: "x" })) as { reason: string }).reason, /not a sandbox key/);
});

test("Resend: a domain is added and verification started, its records come back in the shape DNS takes, an existing domain is found, and mail is sent", async () => {
  const sent: Sent[] = [];
  const records = [
    { type: "MX", name: "send.mail", value: "feedback-smtp.us-east-1.amazonses.com", priority: 10 },
    { type: "TXT", name: "resend._domainkey.mail", value: "p=MIGf" },
  ];
  const f = answer(sent, {
    "POST /domains": { body: { id: "dom_1", status: "not_started", records } },
    "POST /domains/dom_1/verify": { body: { id: "dom_1" } },
    "POST /emails": { body: { id: "em_1" } },
  });
  const { gw } = rig([resendProvider({ fetch: f })], { resend: { api_key: "re_" + "r".repeat(24), admin_key: "re_admin_" + "m".repeat(24) } });
  const r = await gw.call("resend", "domain.verify", { domain: "mail.example.test" });
  assert.deepEqual(r.ok && (r.result as { records: unknown[] }).records, [
    { type: "MX", name: "send.mail", content: "feedback-smtp.us-east-1.amazonses.com", priority: 10 },
    { type: "TXT", name: "resend._domainkey.mail", content: "p=MIGf" },
  ]);
  assert.equal((await gw.call("resend", "email.send", { from: "A <a@mail.example.test>", to: "b@example.test", subject: "s", text: "t" })).ok, true);
  const again: Sent[] = [];
  const g = answer(again, {
    "POST /domains": { status: 403, body: { message: "already registered" } },
    "GET /domains": { body: { data: [{ id: "dom_1", name: "mail.example.test" }] } },
    "GET /domains/dom_1": { body: { id: "dom_1", status: "pending", records } },
    "POST /domains/dom_1/verify": { body: {} },
  });
  const second = rig([resendProvider({ fetch: g })], { resend: { api_key: "re_" + "r".repeat(24), admin_key: "re_admin_" + "m".repeat(24) } });
  const r2 = await second.gw.call("resend", "domain.verify", { domain: "mail.example.test" });
  assert.equal(r2.ok && (r2.result as { status: string }).status, "pending");
});

test("a signing key pair: the private half goes only into the Worker, the public half is returned and kept, a retry gives the same public key, and nothing is ever replaced", async () => {
  const puts: { name: string; text: string }[] = [];
  let have: { name: string }[] = [];
  const f: Fetch = async (url, init) => {
    if (init?.method === "PUT") puts.push(JSON.parse(init.body as string) as { name: string; text: string });
    return { status: 200, json: async () => ({ success: true, result: init?.method === "PUT" ? {} : have }) };
  };
  const { gw, store, audit } = rig([cloudflareProvider({ fetch: f })], { cloudflare: { api_token: "cf_" + "t".repeat(32), account_id: "a".repeat(32) } });
  const first = await gw.call("cloudflare", "worker.generateKeypair", { name: "shop-license", key: "LICENSE_SIGNING_KEY" });
  assert.equal(first.ok, true);
  const pub = (first as { result: { publicKey: string } }).result.publicKey;
  assert.equal(Buffer.from(pub, "base64url").length, 32, "a raw Ed25519 public key");
  assert.equal(puts.length, 1);
  const priv = createPrivateKey({ key: Buffer.from(puts[0]!.text, "base64"), format: "der", type: "pkcs8" });
  assert.equal(priv.asymmetricKeyType, "ed25519");
  assert.ok(!JSON.stringify(first).includes(puts[0]!.text));
  assert.ok(!fs.readFileSync(audit.file, "utf8").includes(puts[0]!.text));
  assert.equal(store.get("cloudflare", "public:shop-license.LICENSE_SIGNING_KEY"), pub);
  assert.ok(!store.values().includes(pub), "a public key is not treated as a secret");
  have = [{ name: "LICENSE_SIGNING_KEY" }];
  const retry = await gw.call("cloudflare", "worker.generateKeypair", { name: "shop-license", key: "LICENSE_SIGNING_KEY" });
  assert.deepEqual(retry.ok && retry.result, { key: "LICENSE_SIGNING_KEY", kept: true, publicKey: pub });
  assert.equal(puts.length, 1, "never replaced");
  const lost = await gw.call("cloudflare", "worker.generateKeypair", { name: "other-license", key: "LICENSE_SIGNING_KEY" });
  assert.match((lost as { reason: string }).reason, /public key was not kept/);
});

test("a stored public value can be written into a small file with text around it, and is not flagged by the secret scan; a real secret still is", async () => {
  const { gw, store } = rig(fakeProviders(emptyFakeState()).providers, { cloudflare: { api_token: "cf_" + "t".repeat(32) }, paddle: { client_token: "test_" + "c".repeat(24), api_key: PADDLE_KEY } });
  const r = await gw.call("cloudflare", "pages.deploy", { project: "shop", files: { "config.js": { $vault: "paddle.client_token", prefix: 'window.X="', suffix: '";' } } });
  assert.equal(r.ok, true);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "config.js"), `window.X="${store.get("paddle", "client_token")}";`);
  assert.deepEqual(scanForSecrets(dir, store.values()), []);
  fs.writeFileSync(path.join(dir, "bad.js"), `window.K="${PADDLE_KEY}";`);
  assert.deepEqual(scanForSecrets(dir, store.values()).map((f) => f.file), ["bad.js"]);
  assert.match(((await gw.call("cloudflare", "pages.deploy", { project: "shop", files: { "x.js": PADDLE_KEY } })) as { reason: string }).reason, /stored secret written out/);
});

test("a licence product's plan makes its page files from the steps before them, so the page carries the public key, the price id and the client token and no secret", async () => {
  const state = emptyFakeState();
  const { gw, store } = rig(fakeProviders(state).providers, {
    cloudflare: { api_token: "cf_" + "t".repeat(32), account_id: "a".repeat(32) },
    paddle: { environment: "sandbox", api_key: PADDLE_KEY, client_token: "test_" + "c".repeat(24), webhook_secret: "" },
    resend: { api_key: "re_" + "r".repeat(24) },
  });
  const files = {
    ...goodFiles(),
    "licence-public.js": { $ref: "licensekey.publicKey", prefix: 'window.YP_LICENCE={prefix:"CRSV1",publicKey:"', suffix: '"};' },
    "checkout-price.js": { $ref: "price.id", prefix: 'window.YP_PADDLE_PRICE="', suffix: '";' },
    "checkout-config.js": { $vault: "paddle.client_token", prefix: 'window.YP_PADDLE={env:"sandbox",token:"', suffix: '"};' },
  };
  const plan = buildPlan({
    name: "cutready-svg",
    needs: { sells: true, accounts: false, keepsUserData: false, heavyData: false },
    files,
    workerScript: staticWorker,
    licence: { productId: "cutready-svg", keyPrefix: "CRSV1", mailFrom: "CutReady SVG <licence@mail.example.test>", productName: "CutReady SVG" },
    priceUsd: 79,
    secrets: store.values(),
  });
  const run = await promotePlan(plan, plan.hash, gw);
  assert.equal(run.ok, true, JSON.stringify(run));
  const page = state.pages["cutready-svg"]!;
  assert.match(page["licence-public.js"]!, /^window\.YP_LICENCE=\{prefix:"CRSV1",publicKey:"[A-Za-z0-9_-]{43}"\};$/);
  assert.match(page["checkout-price.js"]!, /^window\.YP_PADDLE_PRICE="pri_[a-z0-9]+";$/);
  assert.equal(page["checkout-config.js"], `window.YP_PADDLE={env:"sandbox",token:"${store.get("paddle", "client_token")}"};`);
  const dir = tmp();
  for (const [f, t] of Object.entries(page)) fs.writeFileSync(path.join(dir, f.replace(/[^A-Za-z0-9._-]/g, "_")), t);
  assert.deepEqual(scanForSecrets(dir, store.values()), [], "nothing deployed holds a secret");
  assert.deepEqual(state.workers["cutready-svg-license"]!.vars, { PRODUCT_ID: "cutready-svg", KEY_PREFIX: "CRSV1", PADDLE_ENV: "sandbox", MAIL_FROM: "CutReady SVG <licence@mail.example.test>", PRODUCT_NAME: "CutReady SVG" });
  assert.throws(() => buildPlan({ name: "cutready-svg", needs: { sells: true, accounts: false, keepsUserData: false, heavyData: false }, files: goodFiles(), workerScript: staticWorker }), /needs the licence settings/);
});

test("Resend: setting up a domain uses the full-access admin_key when there is one, and sending mail uses the narrower api_key", async () => {
  const auth: string[] = [];
  const f: Fetch = async (url, init) => {
    auth.push(`${init?.method} ${url.replace("https://api.resend.com", "")} ${init?.headers?.authorization}`);
    const body = url.endsWith("/domains") ? { id: "dom_1", records: [] } : { id: "x" };
    return { status: 200, json: async () => body };
  };
  const { gw } = rig([resendProvider({ fetch: f })], { resend: { api_key: "re_send_" + "s".repeat(20), admin_key: "re_admin_" + "a".repeat(20) } });
  await gw.call("resend", "domain.verify", { domain: "mail.example.test" });
  await gw.call("resend", "email.send", { from: "a@mail.example.test", to: "b@example.test", subject: "s", text: "t" });
  assert.ok(auth[0]!.includes("re_admin_") && auth[1]!.includes("re_admin_"), "domain set-up uses the admin key");
  assert.ok(auth[2]!.includes("re_send_") && !auth[2]!.includes("re_admin_"), "mail uses the sending key");
});
