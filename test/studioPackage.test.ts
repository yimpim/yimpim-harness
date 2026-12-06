import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign, webcrypto } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";

import { hygiene } from "../src/studio/baseline.js";
import { emptyFakeState, fakeProviders } from "../src/studio/fake.js";
import { AuditLog } from "../src/studio/audit.js";
import { Gateway } from "../src/studio/gateway.js";
import { KillSwitch } from "../src/studio/killSwitch.js";
import { brandFor, injectMonetization, packageProduct, readManifest, writeBundle } from "../src/studio/package.js";
import { buildPlan, promotePlan } from "../src/studio/plan.js";
import { Registry } from "../src/studio/registry.js";
import { SecretStore, secretsPath } from "../src/studio/secrets.js";
import { LICENCE_CLIENT_SOURCE } from "../src/studio/templates/licenceClient.js";
import { checkBrand, licenceWorkerSource } from "../src/studio/templates/licenceWorker.js";
import { MONETIZE_JS, monetizeCss } from "../src/studio/templates/monetize.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "pkg-"));
const put = (dir: string, rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const MANIFEST = { name: "plot-tidy", productName: "Plot Tidy", priceUsd: 49, email: { domain: "mail.example.test", zone: "example.test" }, lock: [{ selector: "#export-all", mode: "disable" }] };

/** A clean proof of concept: a page, its stylesheet and script, a data file the script fetches, and the notes and tests a build leaves beside it. */
function poc(o: { manifest?: object; html?: string } = {}): string {
  const dir = tmp();
  put(dir, "index.html", o.html ?? '<!doctype html><html><head><meta charset="utf-8"><title>Plot Tidy</title><link rel="stylesheet" href="css/style.css"></head><body><main><button id="export-all">Export all</button></main><script src="js/app.js"></script></body></html>');
  put(dir, "css/style.css", ':root { --color-accent: #0a7d5a; --color-on-accent: #ffffff; --color-background: #f3faf7; --color-text: #10231c; }\nbody { background: url("../img/bg.svg"); }');
  put(dir, "js/app.js", 'fetch("data/items.json").then(function (r) { return r.json(); });\nvar logo = "img/logo.svg";');
  put(dir, "data/items.json", '{"items":[]}');
  put(dir, "img/bg.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
  put(dir, "img/logo.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
  put(dir, "BRIEF.md", "# notes\nthe idea");
  put(dir, "HANDOFF.html", "<p>internal hand-off</p>");
  put(dir, "__tests__/a.test.js", "// tests");
  put(dir, ".agent/memory.json", "{}");
  put(dir, "unused/old.js", "// not referenced");
  put(dir, "studio.json", JSON.stringify(o.manifest ?? MANIFEST));
  return dir;
}

test("the packager takes a clean folder and makes the bundle that goes live: only what the page reaches, with the licence layer wired in, and the folder itself unchanged", () => {
  const dir = poc();
  const before = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  const p = packageProduct(dir);
  const names = Object.keys(p.files).sort();
  // the page, its stylesheet, script, data file and images are in; notes, tests, hand-off page, agent files and an unreferenced script are not
  for (const f of ["index.html", "css/style.css", "js/app.js", "data/items.json", "img/bg.svg", "img/logo.svg"]) assert.ok(names.includes(f), f);
  for (const f of ["BRIEF.md", "HANDOFF.html", "__tests__/a.test.js", ".agent/memory.json", "unused/old.js", "studio.json"]) assert.ok(!names.includes(f), `${f} must not be published`);
  // the standard layer
  for (const f of ["_headers", "licence-client.js", "yimpim-monetize.js", "yimpim-monetize.css", "monetize-options.js", "licence-public.js", "checkout-price.js", "checkout-config.js"]) assert.ok(names.includes(f), f);
  const html = p.files["index.html"] as string;
  assert.ok(html.includes("<!-- yimpim:monetize -->") && html.includes('data-yp-buy') && html.includes('id="yp-unlock-form"'));
  const srcs = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(srcs, ["js/app.js", "https://cdn.paddle.com/paddle/v2/paddle.js", "licence-public.js", "checkout-config.js", "checkout-price.js", "licence-client.js", "monetize-options.js", "yimpim-monetize.js"]);
  assert.ok(html.indexOf("yimpim-monetize.css") < html.indexOf("</head>"));
  assert.equal(fs.readFileSync(path.join(dir, "index.html"), "utf8"), before, "the product's own page is not edited");
  assert.deepEqual(p.input.licence, { productId: "plot-tidy", keyPrefix: "PLOT1", mailFrom: "Plot Tidy <licence@mail.example.test>", productName: "Plot Tidy" });
  assert.equal(p.input.emailZone, "example.test");
  assert.deepEqual(p.warnings, []);
  // nothing is written into the product folder except .studio
  writeBundle(dir, p);
  assert.ok(fs.existsSync(path.join(dir, ".studio", "bundle", "index.html")));
  assert.match(fs.readFileSync(path.join(dir, ".studio", "bundle", "licence-public.js"), "utf8"), /made when the plan is promoted/);
});

test("the same folder gives the same bundle and the same plan hash every time, and a bundle packaged again is not wired twice", () => {
  const dir = poc();
  const a = buildPlan(packageProduct(dir).input);
  const b = buildPlan(packageProduct(dir).input);
  assert.equal(a.hash, b.hash);
  assert.equal(a.stackId, "static-licensed");
  const html = packageProduct(dir).files["index.html"] as string;
  assert.equal(injectMonetization(html, { productId: "x", productName: "X", price: "$1", triggers: [], lock: [] }), html);
  assert.equal(html.split("<!-- yimpim:monetize -->").length - 1, 1);
  // a change to the product changes the hash
  put(dir, "js/app.js", 'fetch("data/items.json");var logo = "img/logo.svg"; // edited');
  assert.notEqual(buildPlan(packageProduct(dir).input).hash, a.hash);
});

test("the packaged plan passes the security baseline and promotes end to end against the stand-in services, with the page carrying the public key, price id and client token", async () => {
  const dir = poc();
  const home = tmp();
  const store = new SecretStore(secretsPath(home));
  store.set("cloudflare", "api_token", "cf_" + "t".repeat(32));
  store.set("cloudflare", "account_id", "a".repeat(32));
  store.set("paddle", "environment", "sandbox");
  store.set("paddle", "api_key", "pdl_sdbx_apikey_" + "k".repeat(24));
  store.set("paddle", "client_token", "test_" + "c".repeat(24));
  store.set("resend", "api_key", "re_send_" + "s".repeat(20));
  store.set("resend", "admin_key", "re_admin_" + "a".repeat(20));
  const state = emptyFakeState();
  const gw = new Gateway({ providers: fakeProviders(state).providers, store, audit: new AuditLog(path.join(home, "a.log"), () => store.values()), kill: new KillSwitch(path.join(home, "KILL")) });
  const plan = buildPlan({ ...packageProduct(dir).input, secrets: store.values() });
  const run = await promotePlan(plan, plan.hash, gw);
  assert.equal(run.ok, true, JSON.stringify(run));
  const page = state.pages["plot-tidy"]!;
  assert.match(page["licence-public.js"]!, /^window\.YP_LICENCE=\{prefix:"PLOT1",publicKey:"[A-Za-z0-9_-]{43}"\};$/);
  assert.match(page["checkout-price.js"]!, /pri_/);
  assert.match(page["checkout-config.js"]!, /test_c+/);
  assert.equal(state.workers["plot-tidy-license"]!.vars!.MAIL_FROM, "Plot Tidy <licence@mail.example.test>");
  assert.equal(state.paddle.prices[0]!.amountUsd, 49);
  assert.equal(state.dns.length, 2);
});

test("a folder that is not ready is refused with every problem named: bad manifest, inline code, third-party files, binary files, missing files", () => {
  assert.throws(() => packageProduct(tmp()), /has no studio\.json/);
  const bad = poc({ manifest: { name: "X", productName: "", priceUsd: -1, email: { domain: "nope" }, brand: { accent: "red" }, lock: [{ selector: "a{}", mode: "melt" }] } });
  assert.throws(() => readManifest(bad), (e: Error) => /name must be lowercase/.test(e.message) && /productName/.test(e.message) && /priceUsd/.test(e.message) && /email\.domain/.test(e.message) && /brand\.accent/.test(e.message) && /not a plain CSS selector/.test(e.message) && /lock mode/.test(e.message));
  const dir = poc({ html: '<!doctype html><html><head><style>body{}</style><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Caveat"></head><body><button onclick="go()">x</button><script>var a=1;</script><script src="js/app.js"></script><img src="img/photo.png"></body></html>' });
  put(dir, "img/photo.png", "x");
  assert.throws(() => packageProduct(dir), (e: Error) => /<style> block/.test(e.message) && /inline <script> block/.test(e.message) && /onclick/.test(e.message) && /binary file/.test(e.message));
  // third-party and missing references are caught when the plan is built
  const third = poc({ html: '<!doctype html><html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Caveat"></head><body><script src="js/app.js"></script></body></html>' });
  assert.throws(() => buildPlan(packageProduct(third).input), /fonts\.googleapis\.com.* is loaded from another site/);
  const missing = poc();
  put(missing, "css/style.css", '@import url("tokens/none.css");');
  assert.throws(() => buildPlan(packageProduct(missing).input), /tokens\/none\.css is not in the bundle/);
  // a style attribute is allowed (the overlay needs them) but warned about
  const attr = poc({ html: '<!doctype html><html><head></head><body><p style="color:red">hi</p></body></html>' });
  assert.match(packageProduct(attr).warnings.join(), /1 inline style="" attribute/);
  assert.deepEqual(hygiene({ "a.html": '<script type="application/ld+json">{"a":1}</script><script src="x.js"></script>' }).errors, [], "data blocks and script files are fine");
});

test("the licence layer in a browser-like page: a real key unlocks and is remembered, a wrong one does not, locked parts follow the state, and the product can listen for it", async () => {
  const pair = generateKeyPairSync("ed25519");
  const mint = (claims: object, key = pair.privateKey): string => {
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `PLOT1.${body}.${sign(null, Buffer.from(body), key).toString("base64url")}`;
  };
  const make = (initial: Record<string, string> = {}) => {
    const text = (): { textContent: string; value?: string } => ({ textContent: "" });
    const els: Record<string, any> = { "yp-note": text(), "yp-error": text(), "yp-status": text(), "yp-key": { value: "", textContent: "" } };
    const handlers: Record<string, ((e: any) => void)[]> = {};
    els["yp-unlock-form"] = { addEventListener: (t: string, f: (e: any) => void) => (handlers[t] ||= []).push(f) };
    const buy = { addEventListener: (_t: string, f: (e: any) => void) => ((handlers.buy ||= []).push(f)) };
    const attrs: Record<string, string> = {};
    const store: Record<string, string> = { ...initial };
    const doc = {
      readyState: "complete",
      getElementById: (id: string) => els[id] ?? null,
      querySelectorAll: () => [buy],
      documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v), getAttribute: (k: string) => attrs[k] ?? null },
      addEventListener: () => undefined,
      dispatchEvent: () => true,
    };
    const win: any = { crypto: webcrypto, atob, localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => (store[k] = v) }, YP_LICENCE: { prefix: "PLOT1", publicKey: String(pair.publicKey.export({ format: "jwk" }).x) }, YP_MONETIZE: { productId: "plot-tidy", triggers: [] } };
    const ctx = vm.createContext({ window: win, document: doc, TextEncoder, TextDecoder, atob, CustomEvent: class { constructor(public type: string, public init: object) {} } });
    vm.runInContext(LICENCE_CLIENT_SOURCE, ctx);
    vm.runInContext(MONETIZE_JS, ctx);
    const submit = async (key: string) => {
      els["yp-key"].value = key;
      for (const h of handlers.submit ?? []) h({ preventDefault: () => undefined });
      await new Promise((r) => setTimeout(r, 30));
    };
    return { els, attrs, store, win, submit, handlers };
  };
  const a = make();
  assert.equal(a.attrs["data-licensed"], "false");
  const seen: boolean[] = [];
  a.win.YimpimMonetize.onChange((on: boolean) => seen.push(on));
  await a.submit("short");
  assert.match(a.els["yp-error"].textContent, /Paste the whole key/);
  await a.submit(mint({ v: 1, txn: "t" }, generateKeyPairSync("ed25519").privateKey));
  assert.equal(a.attrs["data-licensed"], "false");
  assert.match(a.els["yp-error"].textContent, /not valid/);
  const key = mint({ v: 1, prod: "plot-tidy", txn: "txn_1", iat: 1 });
  await a.submit(key);
  assert.equal(a.attrs["data-licensed"], "true");
  assert.equal(a.win.YimpimMonetize.isLicensed(), true);
  assert.deepEqual(seen, [true]);
  assert.equal(a.els["yp-status"].textContent, "Licensed. Thank you!");
  assert.equal(a.store["yp_licence_plot-tidy"], key);
  // a reload with that key stored unlocks again; with a key someone else signed it does not
  const b = make({ "yp_licence_plot-tidy": key });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(b.attrs["data-licensed"], "true");
  const c = make({ "yp_licence_plot-tidy": mint({ v: 1, txn: "forged" }, generateKeyPairSync("ed25519").privateKey) });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(c.attrs["data-licensed"], "false");
  // the checkout has no Paddle in this page: the note says so instead of failing silently
  for (const h of a.handlers.buy ?? []) h({ preventDefault: () => undefined });
  assert.match(a.els["yp-note"].textContent, /checkout could not open/);
  // lock rules
  const css = monetizeCss([{ selector: "#export-all", mode: "disable" }, { selector: ".pro", mode: "hide" }]);
  assert.match(css, /html:not\(\[data-licensed="true"\]\) #export-all \{ opacity: 0\.5; pointer-events: none; \}/);
  assert.match(css, /html:not\(\[data-licensed="true"\]\) \.pro \{ display: none !important; \}/);
  assert.match(css, /var\(--color-accent, var\(--color-primary, #3b5bdb\)\)/, "the look follows the product's tokens");
});

/** Runs the licence Worker's own source with a pretend database and network, and returns what it emailed. */
async function emailFor(brand: object, productName: string) {
  const dir = tmp();
  const file = path.join(dir, "worker.mjs");
  fs.writeFileSync(file, licenceWorkerSource(brand));
  const mod = (await import(pathToFileURL(file).href)) as { default: { fetch(r: Request, env: unknown): Promise<Response> } };
  const pair = generateKeyPairSync("ed25519");
  const sent: { html: string; text: string }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (String(url).includes("/customers/")) return new Response(JSON.stringify({ data: { email: "buyer@example.test" } }), { status: 200 });
    sent.push(JSON.parse(init!.body!));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const rows = new Set<string>();
  const env = {
    DB: { prepare: () => ({ bind: (id: string) => ({ run: async () => ({ meta: { changes: rows.has(id) ? 0 : (rows.add(id), 1) } }) }) }) },
    PADDLE_WEBHOOK_SECRET: "pdl_ntfset_" + "s".repeat(32), PADDLE_API_KEY: "pdl_sdbx_apikey_x", RESEND_API_KEY: "re_x", PRODUCT_ID: "p", KEY_PREFIX: "PLOT1", PADDLE_ENV: "sandbox",
    MAIL_FROM: "Plot Tidy <licence@mail.example.test>", PRODUCT_NAME: productName, LICENSE_SIGNING_KEY: pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
  try {
    const raw = JSON.stringify({ event_id: "evt_1", event_type: "transaction.completed", data: { id: "txn_1", customer_id: "ctm_1" } });
    const ts = Math.floor(Date.now() / 1000);
    const sig = `ts=${ts};h1=${createHmac("sha256", env.PADDLE_WEBHOOK_SECRET).update(`${ts}:${raw}`).digest("hex")}`;
    const res = await mod.default.fetch(new Request("https://x.test/webhooks/paddle", { method: "POST", headers: { "Paddle-Signature": sig }, body: raw }), env);
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = real;
  }
  return sent[0]!;
}

test("the licence email is HTML in the product's colours with a plain-text copy, the key in a monospace block, and nothing in it can carry markup", async () => {
  const mail = await emailFor({ accent: "#0a7d5a", background: "#f3faf7", text: "#10231c" }, "Plot Tidy");
  assert.match(mail.html, /^<!doctype html>/);
  for (const colour of ["#0a7d5a", "#f3faf7", "#10231c"]) assert.ok(mail.html.includes(colour), colour);
  const key = /PLOT1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.exec(mail.text)![0];
  assert.ok(mail.html.includes(key) && mail.html.includes("ui-monospace"), "the key sits in a monospace block");
  assert.ok(mail.html.includes("<h1") && mail.html.includes("Plot Tidy") && /Unlock<\/strong>/.test(mail.html));
  assert.ok(!/<script|<style|@import|url\(/i.test(mail.html), "no script, style block or remote image in an email");
  assert.ok(mail.text.includes("Paste the key into the licence box"));
  // a product name with markup in it is escaped; an odd colour is refused before it reaches the Worker
  const hostile = await emailFor({}, `Evil <script>alert(1)</script> & "co"`);
  assert.ok(!hostile.html.includes("<script>alert") && hostile.html.includes("&lt;script&gt;") && hostile.html.includes("&amp;"));
  assert.throws(() => checkBrand({ accent: "red;}</style><script>" }), /brand\.accent is not a hex colour/);
  assert.throws(() => checkBrand({ font: "x;}</style>" }), /brand\.font is not a plain font list/);
  assert.deepEqual(checkBrand({}).accent, "#3b5bdb", "no brand gives the neutral look");
});

test("the email's colours come from the product's own tokens when the manifest gives none, and the manifest wins when it does", () => {
  const dir = poc();
  put(dir, "design-system/tokens.css", ":root { --color-accent: #0a7d5a; --color-on-accent: #ffffff; --color-background: #f3faf7; --color-surface: #f3faf7; --color-text: #10231c; --color-border: #c7e0d6; }");
  const m = readManifest(dir);
  const b = brandFor(dir, m);
  assert.deepEqual([b.accent, b.background, b.text, b.border], ["#0a7d5a", "#f3faf7", "#10231c", "#c7e0d6"]);
  assert.equal(b.surface, "#ffffff", "a card the same colour as its background is kept apart");
  assert.equal(brandFor(dir, { ...m, brand: { accent: "#123456" } }).accent, "#123456");
  assert.equal(brandFor(tmp(), m).accent, "#3b5bdb");
});

test("two ventures cannot take the same name: the first folder keeps it and another folder is told why", () => {
  const r = new Registry(path.join(tmp(), "ventures.json"));
  const a = tmp();
  const b = tmp();
  assert.equal(r.claim("plot-tidy", a), undefined);
  assert.equal(r.claim("plot-tidy", a), undefined, "the same folder may plan again");
  assert.match(r.claim("plot-tidy", b)!, /already belongs to the venture in .*Its resources would be overwritten/);
  assert.equal(r.claim("other-name", b), undefined);
  assert.equal(r.owner("plot-tidy")!.dir, path.resolve(a));
});

const GATE_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Old</title><link rel="stylesheet" href="css/style.css"></head><body><main><button id="export-all">Export all</button>' +
  '<section id="pricing"><h2>Pricing</h2><div class="card"><p>$79 one-time</p><button id="checkout-trigger">Get the licence</button></div></section>' +
  '<section id="license-gate"><form id="license-form"><div class="field"><label>Company ID</label><input id="company-id" name="company-id"></div><div class="field"><label>Key</label><input id="license-key" name="license-key"></div><button>Unlock</button></form></section>' +
  '</main><script src="js/app.js"></script></body></html>';

test("a proof of concept that has its own licence form is refused, with what was found listed, until studio.json names what to take out; nothing is guessed", () => {
  const dir = poc({ html: GATE_HTML });
  assert.throws(() => packageProduct(dir), (e: Error) => /the page has its own licence form \(<form id="license-form">\)/.test(e.message) && /\("replace_gate"|"replace_gate": \{ "remove": \["#license-form"\] \}/.test(e.message) && /Nothing is removed unless you list it/.test(e.message));
  // naming only the form is not enough: the container it sits in is still a licence gate, and is named in the next refusal
  const partial = poc({ html: GATE_HTML, manifest: { ...MANIFEST, replace_gate: { remove: ["#license-form"] } } });
  assert.throws(() => packageProduct(partial), /the page has its own licence form \(<section id=\"license-gate\">\)/);
  const whole = poc({ html: GATE_HTML, manifest: { ...MANIFEST, replace_gate: { remove: ["#license-gate"] } } });
  const warned = packageProduct(whole).warnings.join("\n");
  assert.match(warned, /pricing or checkout section of its own/, "a leftover pricing section is a warning, not a guess");
  assert.equal(fs.readFileSync(path.join(whole, "index.html"), "utf8"), GATE_HTML, "the product's own page is still not edited");
});

test("replace_gate removes exactly the elements named, with their contents and nesting, and leaves the studio's section as the only licence form", () => {
  const dir = poc({ html: GATE_HTML, manifest: { ...MANIFEST, replace_gate: { remove: ["#license-gate", "#pricing"] } } });
  put(dir, "js/app.js", 'var gate = document.getElementById("license-gate"); if (gate) { gate.hidden = false; }\nfetch("data/items.json");');
  const p = packageProduct(dir);
  const html = p.files["index.html"] as string;
  assert.ok(!/license-form|company-id|license-key|id="pricing"|\$79 one-time|checkout-trigger/.test(html), "gate and pricing are gone");
  assert.ok(html.includes('id="export-all"'), "the product's own control stays");
  assert.equal(html.split('id="yp-unlock-form"').length - 1, 1, "one licence form, the studio's");
  assert.match(p.warnings.join("\n"), /js\/app\.js still refers to #license-gate, which was removed/);
  // what was named but is not there, and a bad selector, are refused
  assert.throws(() => packageProduct(poc({ html: GATE_HTML, manifest: { ...MANIFEST, replace_gate: { remove: ["#license-gate", "#pricing", "#nope"] } } })), /replace_gate: #nope is not in index\.html/);
  assert.throws(() => readManifest(poc({ manifest: { ...MANIFEST, replace_gate: { remove: [".gate", "license-gate"] } } })), /replace_gate\.remove entries are element ids/);
  // a clean page has nothing to detect and needs no replace_gate
  assert.doesNotThrow(() => packageProduct(poc()));
});

test("the gate detector and the element remover on their own: key inputs, gate containers, pricing sections; void tags, nesting and same-name siblings", async () => {
  const { detectOwnGate, removeById } = await import("../src/studio/package.js");
  const found = detectOwnGate(GATE_HTML);
  assert.deepEqual(found.map((g) => `${g.kind}: ${g.where}`).sort(), ['licence form: <div id="license-gate">'.replace("div", "section"), 'licence form: <form id="license-form">', 'licence form: <input id="company-id">', 'licence form: <input id="license-key">', 'pricing section: <section id="pricing">'].sort());
  assert.deepEqual(detectOwnGate('<main><input id="q" placeholder="Search"><section id="plates"></section></main>'), []);
  assert.equal(removeById('<p>a</p><input id="x" type="text"><p>b</p>', "x"), "<p>a</p><p>b</p>");
  assert.equal(removeById('<div id="a"><div><div>in</div></div></div><div id="b">keep</div>', "a"), '<div id="b">keep</div>');
  assert.equal(removeById('<div id="b">keep</div>', "a"), null);
  assert.equal(removeById('<div id="a"><div>unclosed', "a"), null, "an element that does not close is not guessed at");
});

test("with no lock list, the controls the proof of concept marked data-paid are locked until licensed", () => {
  const marked = poc({ html: '<!doctype html><html><head></head><body><button id="export" data-paid="full-export">Export all</button></body></html>', manifest: { name: "plot-tidy", productName: "Plot Tidy", priceUsd: 49, email: { domain: "mail.example.test" } } });
  assert.match(packageProduct(marked).files["yimpim-monetize.css"] as string, /html:not\(\[data-licensed="true"\]\) \[data-paid\] \{ opacity: 0\.5; pointer-events: none; \}/);
  const unmarked = poc({ manifest: { name: "plot-tidy", productName: "Plot Tidy", priceUsd: 49, email: { domain: "mail.example.test" } } });
  assert.ok(!/\[data-paid\]/.test(packageProduct(unmarked).files["yimpim-monetize.css"] as string));
});
