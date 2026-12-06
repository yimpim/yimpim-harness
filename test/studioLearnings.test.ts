import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { AuditLog } from "../src/studio/audit.js";
import { assetProblems, checkOverlay, type LiveProbe, type OverlayResult } from "../src/studio/baseline.js";
import { cloudflareProvider, type Fetch } from "../src/studio/cloudflare.js";
import { emptyFakeState, fakeProviders } from "../src/studio/fake.js";
import { Gateway } from "../src/studio/gateway.js";
import { KillSwitch } from "../src/studio/killSwitch.js";
import { overlayWithPlaywright } from "../src/studio/liveProbe.js";
import { buildPlan, fileProgress, planHash, promotePlan } from "../src/studio/plan.js";
import { resendProvider } from "../src/studio/resend.js";
import { SecretStore, secretsPath } from "../src/studio/secrets.js";
import { studioStatus } from "../src/studio/status.js";
import { goodFiles, staticWorker } from "./studioFixtures.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
const needs = { sells: true, accounts: false, keepsUserData: false, heavyData: false };
const licence = { productId: "shop", keyPrefix: "SHOP1", mailFrom: "Shop <licence@mail.example.test>", productName: "Shop" };

function rig(creds: Record<string, Record<string, string>>, providers = fakeProviders(emptyFakeState())) {
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  for (const [p, kv] of Object.entries(creds)) for (const [k, v] of Object.entries(kv)) store.set(p, k, v);
  const audit = new AuditLog(path.join(home, ".yimpim", "audit.log"), () => store.values());
  return { home, store, state: providers.state, gw: new Gateway({ providers: providers.providers, store, audit, kill: new KillSwitch(path.join(home, "KILL")) }) };
}
const ALL = { cloudflare: { api_token: "cf_" + "t".repeat(32), account_id: "a".repeat(32) }, paddle: { environment: "sandbox", api_key: "pdl_sdbx_apikey_" + "k".repeat(24), client_token: "test_" + "c".repeat(24) }, resend: { api_key: "re_send_" + "s".repeat(20), admin_key: "re_admin_" + "a".repeat(20) } };

test("the asset gate: every script, stylesheet, @import, image and font a page or stylesheet names must be in the bundle, case exactly, and nothing may come from another site but Paddle", () => {
  const html = (body: string) => `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body>${body}</body></html>`;
  const ok = { "index.html": html('<script src="app.js"></script><script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script><img src="logo.svg">'), "styles.css": '@import url("design-system/tokens.css"); a { background: url(logo.svg) }', "design-system/tokens.css": ":root{--a:1}", "app.js": "", "logo.svg": "<svg/>" };
  assert.deepEqual(assetProblems(ok), []);
  // the CutReady mistake: an @import of a file that was not copied
  const { "design-system/tokens.css": _gone, ...missingTokens } = ok;
  assert.deepEqual(assetProblems(missingTokens), ["styles.css: design-system/tokens.css is not in the bundle (design-system/tokens.css)."]);
  // a chain: the imported stylesheet's own imports and fonts are read too
  const chain = { ...ok, "design-system/tokens.css": '@import "fonts.css";', };
  assert.match(assetProblems(chain).join(), /design-system\/tokens\.css: fonts\.css is not in the bundle \(design-system\/fonts\.css\)/);
  assert.match(assetProblems({ ...ok, "styles.css": '@font-face { src: url("fonts/q.woff2") }' }).join(), /fonts\/q\.woff2 is not in the bundle/);
  // case matters on Pages
  const { "app.js": _app, ...noApp } = ok;
  assert.match(assetProblems({ ...noApp, "App.js": "" }).join(), /app\.js is not in the bundle/);
  // other sites: the policy blocks them
  assert.match(assetProblems({ ...ok, "index.html": html('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Caveat">') }).join(), /fonts\.googleapis\.com\/css2.* is loaded from another site/);
  assert.match(assetProblems({ ...ok, "index.html": html('<script src="https://evil.example/x.js"></script>') }).join(), /evil\.example/);
  // made at promotion, anchors, data and mail links are fine; a missing page script is not
  assert.deepEqual(assetProblems({ ...ok, "index.html": html('<script src="licence-public.js"></script><a href="#top">t</a><a href="mailto:a@b.c">m</a><img src="data:image/png;base64,AAAA">') }, ["licence-public.js"]), []);
  assert.match(assetProblems({ "index.html": html('<script src="/js/missing.js"></script>'), "styles.css": "" }).join(), /missing\.js is not in the bundle \(js\/missing\.js\)/);
  // and a plan is not even made from a bundle that has a hole
  assert.throws(() => buildPlan({ name: "shop", needs, files: { ...goodFiles(), "index.html": html('<script src="nope.js"></script>'), "styles.css": "" }, workerScript: staticWorker, licence }), /nope\.js is not in the bundle/);
});

test("a Worker is not uploaded when the account has no workers.dev address: it says what to do and makes nothing", async () => {
  const seen: string[] = [];
  const f: Fetch = async (url, init) => {
    seen.push(`${init?.method ?? "GET"} ${url.replace("https://api.cloudflare.com/client/v4", "")}`);
    if (url.endsWith("/workers/subdomain")) return { status: 404, json: async () => ({ success: false, errors: [{ code: 10007, message: "You do not have a workers.dev subdomain." }] }) };
    return { status: 200, json: async () => ({ success: true, result: {} }) };
  };
  const { gw } = rig({ cloudflare: ALL.cloudflare }, { providers: [cloudflareProvider({ fetch: f })], state: emptyFakeState() });
  const r = await gw.call("cloudflare", "worker.deploy", { name: "shop-license", script: "export default {}" });
  assert.match((r as { reason: string }).reason, /nothing was uploaded.*verify cloudflare --subdomain/);
  assert.deepEqual(seen.filter((s) => s.startsWith("PUT") || s.startsWith("POST")), [], "no upload, no change");
});

test("a promotion that stops resumes by itself: finished steps are kept in a progress file named for the plan, and nothing is made twice", async () => {
  const { gw, store, state, home } = rig({ cloudflare: ALL.cloudflare, resend: ALL.resend });
  const plan = buildPlan({ name: "shop", needs, files: goodFiles(), workerScript: staticWorker, licence, priceUsd: 10 });
  const dir = path.join(home, ".yimpim", "plans");
  const first = await promotePlan(plan, plan.hash, gw, { progress: fileProgress(dir, plan.hash) });
  assert.equal(first.ok, false, "paddle is not connected yet");
  assert.deepEqual(first.ok === false && first.done, ["db", "schema", "license", "licensekey"]);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, `${plan.hash}.progress.json`), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(saved), ["db", "schema", "license", "licensekey"]);
  assert.equal(state.d1.length, 1);
  // connect paddle and run the very same command again
  for (const [k, v] of Object.entries(ALL.paddle)) store.set("paddle", k, v);
  const second = await promotePlan(plan, plan.hash, gw, { progress: fileProgress(dir, plan.hash) });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(state.d1.length, 1, "no second database");
  assert.equal(state.d1[0]!.migrations.length, 1, "the schema was not run again");
  assert.equal(state.paddle.products.length, 1);
  assert.equal(state.paddle.prices.length, 1);
  assert.equal(state.paddle.hooks.length, 1);
  assert.equal(state.pages["shop"] !== undefined, true);
  // a third run does nothing at all
  const third = await promotePlan(plan, plan.hash, gw, { progress: fileProgress(dir, plan.hash) });
  assert.equal(third.ok, true);
  assert.equal(state.paddle.products.length, 1);
  assert.equal(state.pages["shop"]!["index.html"], goodFiles()["index.html"]);
  // a different plan has a different hash and so does not inherit it
  const other = buildPlan({ name: "shop", needs, files: goodFiles(), workerScript: staticWorker, licence, priceUsd: 11 });
  assert.notEqual(other.hash, plan.hash);
  assert.deepEqual(fileProgress(dir, other.hash).load(), {});
});

test("Resend keys stay separate: the full-access key is never handed to another service, in a plan or a call, and domain set-up does not fall back to the sending key", async () => {
  const { gw, state } = rig(ALL);
  const refused = await gw.call("cloudflare", "worker.setSecret", { name: "x", key: "K", value: { $vault: "resend.admin_key" } });
  assert.match((refused as { reason: string }).reason, /full-access key and can only be used in calls to resend/);
  assert.equal(state.workers["x"], undefined);
  const plan = buildPlan({ name: "shop", needs, files: goodFiles(), workerScript: staticWorker, licence });
  const bad = { ...plan, steps: plan.steps.map((s) => (s.id === "resendkey" ? { ...s, args: { ...s.args, value: { $vault: "resend.admin_key" } } } : s)) };
  const { hash: _h, ...body } = { ...bad };
  const rehashed = { ...bad, hash: planHash({ version: 1, name: body.name, stackId: body.stackId, target: body.target, reason: body.reason, steps: body.steps }) };
  const run = await promotePlan(rehashed, rehashed.hash, gw);
  assert.match(run.ok === false ? run.reason : "", /would hand resend's full-access key to cloudflare/);
  assert.equal(state.d1.length, 0, "refused before anything ran");
  // and the adapter has no fallback
  const only = rig({ resend: { api_key: ALL.resend.api_key } }, { providers: [resendProvider({ fetch: (async () => ({ status: 200, json: async () => ({ id: "d" }) })) as Fetch })], state: emptyFakeState() });
  assert.match(((await only.gw.call("resend", "domain.verify", { domain: "mail.example.test" })) as { reason: string }).reason, /admin_key is required/);
});

test("Resend key.verify: the full-access key can list domains and the sending key cannot", async () => {
  const f = (sendingStatus: number): Fetch => async (_u, init) => ({ status: String(init?.headers?.authorization).includes("re_admin_") ? 200 : sendingStatus, json: async () => ({ data: [] }) });
  const good = rig(ALL, { providers: [resendProvider({ fetch: f(401) })], state: emptyFakeState() });
  assert.deepEqual((await good.gw.call("resend", "key.verify")).ok && true, true);
  assert.deepEqual(((await good.gw.call("resend", "key.verify")) as { result: { ok: boolean; sendingKey: string } }).result, { adminKey: "full access", sendingKey: "restricted to sending", ok: true });
  const wide = rig(ALL, { providers: [resendProvider({ fetch: f(200) })], state: emptyFakeState() });
  const r = ((await wide.gw.call("resend", "key.verify")) as { result: { ok: boolean; sendingKey: string } }).result;
  assert.equal(r.ok, false);
  assert.match(r.sendingKey, /FULL ACCESS/);
});

test("studio status requires both Resend keys and fails when they are the same key", () => {
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  const text = () => studioStatus(store).lines.map((l) => `${l.level} ${l.text}`).join("\n");
  store.set("resend", "api_key", "re_send_" + "s".repeat(20));
  assert.match(text(), /fail resend: missing or still a placeholder: admin_key/);
  store.set("resend", "admin_key", "re_send_" + "s".repeat(20));
  assert.match(text(), /fail resend: admin_key and api_key are the same key/);
  store.set("resend", "admin_key", "re_admin_" + "a".repeat(20));
  assert.match(text(), /ok resend: two separate keys/);
});

const overlay = (o: Partial<OverlayResult> = {}): LiveProbe => ({ overlay: async () => ({ opened: true, violations: [], iframe: { position: "fixed", width: 1280, height: 800 }, viewport: { width: 1280, height: 800 }, ...o }) } as unknown as LiveProbe);

test("the overlay check fails the gate on any policy violation, a checkout that did not open, an unstyled or collapsed frame, or no browser", async () => {
  assert.equal((await checkOverlay("https://x", overlay())).pass, true);
  assert.match((await checkOverlay("https://x", overlay({ violations: ["style-src-attr inline", "style-src-attr inline", "style-src-elem inline"] }))).detail, /blocked 2 thing\(s\).*style-src-attr inline; style-src-elem inline/);
  assert.match((await checkOverlay("https://x", overlay({ opened: false }))).detail, /did not open/);
  assert.match((await checkOverlay("https://x", overlay({ iframe: { position: "static", width: 300, height: 150 } }))).detail, /not laid over the page \(position: static\)/);
  assert.match((await checkOverlay("https://x", overlay({ iframe: { position: "fixed", width: 300, height: 150 } }))).detail, /collapsed \(300x150 in a 1280x800 window\)/);
  const none = await checkOverlay("https://x", overlay({ skipped: "no headless browser (playwright) is installed", opened: false }));
  assert.equal(none.pass, false, "a required check that could not run is not a pass");
  assert.match(none.detail, /could not run: no headless browser/);
});

/** A page whose checkout button opens a full-window frame the way Paddle.js does: with an inline style attribute. */
async function serve(csp: string): Promise<{ url: string; close(): void }> {
  const server = http.createServer((req, res) => {
    const headers = { "content-security-policy": csp };
    if (req.url === "/a.js") {
      res.writeHead(200, { ...headers, "content-type": "text/javascript" });
      res.end("document.getElementById('checkout-trigger').addEventListener('click', function () { var f = document.createElement('iframe'); f.className = 'paddle-frame paddle-frame-overlay'; f.setAttribute('style', 'position:fixed;top:0;left:0;width:100%;height:100%;border:0'); document.body.appendChild(f); });");
      return;
    }
    res.writeHead(200, { ...headers, "content-type": "text/html" });
    res.end('<!doctype html><button id="checkout-trigger">Buy</button><script src="/a.js"></script>');
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, close: () => server.close() };
}

test("in a real browser the overlay check catches a policy that blocks the frame's inline styles, and passes one that allows them", async (t) => {
  const strict = await serve("default-src 'self'; style-src 'self'");
  const open = await serve("default-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'");
  try {
    const bad = await overlayWithPlaywright(strict.url, { waitMs: 4000 });
    if (bad.skipped) return t.skip(bad.skipped);
    assert.ok(bad.violations.some((v) => v.startsWith("style-src-attr")), JSON.stringify(bad));
    assert.notEqual(bad.iframe?.position, "fixed", "the blocked style leaves the frame in the page's flow");
    assert.equal((await checkOverlay(strict.url, { overlay: async () => bad } as unknown as LiveProbe)).pass, false);
    const good = await overlayWithPlaywright(open.url, { waitMs: 4000 });
    assert.deepEqual(good.violations, []);
    assert.deepEqual([good.iframe?.position, good.iframe?.width, good.iframe?.height], ["fixed", 1280, 800]);
    assert.equal((await checkOverlay(open.url, { overlay: async () => good } as unknown as LiveProbe)).pass, true);
  } finally {
    strict.close();
    open.close();
  }
});
