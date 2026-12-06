import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, webcrypto } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";

import { buildProblems, schemaProblems } from "../src/studio/baseline.js";
import { SECURITY_HEADERS, headersFile } from "../src/studio/templates/headers.js";
import { LICENCE_CLIENT_SOURCE } from "../src/studio/templates/licenceClient.js";
import { PROCESSED_WEBHOOKS_SQL, licenceWorkerSource } from "../src/studio/templates/licenceWorker.js";

const SECRET = "pdl_ntfset_" + "s".repeat(32);
const pair = generateKeyPairSync("ed25519");
const PRIVATE_B64 = pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
const PUBLIC_B64U = String(pair.publicKey.export({ format: "jwk" }).x);

interface Mail {
  to: string;
  text: string;
  idem: string;
}

/** Loads the Worker's source as a module, with a pretend database and a pretend network (Paddle's customer lookup and Resend). */
async function worker(o: { mailFails?: number } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "licence-")), "worker.mjs");
  fs.writeFileSync(file, licenceWorkerSource());
  const mod = (await import(pathToFileURL(file).href)) as { default: { fetch(r: Request, env: unknown): Promise<Response> } };
  const rows = new Set<string>();
  const mails: Mail[] = [];
  let failures = o.mailFails ?? 0;
  const DB = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (/^INSERT/i.test(sql)) {
                const id = String(args[0]);
                if (rows.has(id)) return { meta: { changes: 0 } };
                rows.add(id);
                return { meta: { changes: 1 } };
              }
              if (/^DELETE/i.test(sql)) return { meta: { changes: rows.delete(String(args[0])) ? 1 : 0 } };
              throw new Error("unexpected sql " + sql);
            },
          };
        },
      };
    },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
    if (String(url) === "https://sandbox-api.paddle.com/customers/ctm_1") {
      assert.equal(init?.headers?.authorization, "Bearer pdl_sdbx_apikey_test");
      return new Response(JSON.stringify({ data: { email: "buyer@example.test" } }), { status: 200 });
    }
    if (String(url) === "https://api.resend.com/emails") {
      if (failures > 0) {
        failures -= 1;
        return new Response("{}", { status: 500 });
      }
      const b = JSON.parse(init!.body!) as { to: string[]; text: string };
      mails.push({ to: b.to[0]!, text: b.text, idem: init!.headers!["idempotency-key"]! });
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const env = {
    DB,
    PADDLE_WEBHOOK_SECRET: SECRET,
    PADDLE_API_KEY: "pdl_sdbx_apikey_test",
    RESEND_API_KEY: "re_test_key_" + "x".repeat(16),
    LICENSE_SIGNING_KEY: PRIVATE_B64,
    PRODUCT_ID: "cutready-svg",
    KEY_PREFIX: "CRSV1",
    PADDLE_ENV: "sandbox",
    MAIL_FROM: "CutReady SVG <licence@mail.example.test>",
    PRODUCT_NAME: "CutReady SVG",
  };
  return {
    rows,
    mails,
    env,
    done: () => void (globalThis.fetch = realFetch),
    send: (body: string, headers: Record<string, string> = {}, init: { method?: string; path?: string } = {}) =>
      mod.default.fetch(new Request(`https://licence.example.test${init.path ?? "/webhooks/paddle"}`, { method: init.method ?? "POST", headers, ...((init.method ?? "POST") === "POST" ? { body } : {}) }), env),
  };
}

const sign = (raw: string, ts = Math.floor(Date.now() / 1000), secret = SECRET): string => `ts=${ts};h1=${createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex")}`;
const notice = (id = "evt_1", type = "transaction.completed"): string => JSON.stringify({ event_id: id, event_type: type, data: { id: "txn_" + id, customer_id: "ctm_1", status: "completed" } });

test("the Worker's own source meets the security baseline, with the same headers as the page's headers file", () => {
  assert.deepEqual(buildProblems("static-licensed", { "index.html": "x", _headers: headersFile() }, licenceWorkerSource()), []);
  assert.deepEqual(schemaProblems("static-licensed", PROCESSED_WEBHOOKS_SQL), []);
  assert.ok(!licenceWorkerSource().includes("console."), "nothing is logged, so no email or address can be");
  assert.ok(!/localStorage|sessionStorage/.test(licenceWorkerSource()));
});

test("a real notice makes one licence key, emailed once, that the page's code accepts with the public key and refuses when changed", async () => {
  const w = await worker();
  try {
    const raw = notice();
    const res = await w.send(raw, { "Paddle-Signature": sign(raw) });
    assert.equal(res.status, 200);
    assert.equal(w.mails.length, 1);
    assert.equal(w.mails[0]!.to, "buyer@example.test");
    assert.equal(w.mails[0]!.idem, "evt_1");
    const key = /CRSV1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.exec(w.mails[0]!.text)![0];
    // the page's checker, run as the browser would, with only the public key
    const win: Record<string, unknown> = { crypto: webcrypto, atob, YP_LICENCE: { prefix: "CRSV1", publicKey: PUBLIC_B64U } };
    vm.runInNewContext(LICENCE_CLIENT_SOURCE, { window: win, TextEncoder, TextDecoder, atob });
    const verify = (win.YimpimLicence as { verify(k: string): Promise<{ ok: boolean; txn?: string; reason?: string }> }).verify;
    const good = await verify(key);
    assert.deepEqual([good.ok, good.txn], [true, "txn_evt_1"]);
    const [prefix, payload, sig] = key.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, prod: "cutready-svg", txn: "txn_other", iat: 1 })).toString("base64url");
    assert.equal((await verify(`${prefix}.${forged}.${sig}`)).ok, false, "a changed payload does not verify");
    assert.equal((await verify(`${prefix}.${payload}.${sig!.slice(0, -2)}AA`)).ok, false, "a changed signature does not verify");
    assert.equal((await verify(`OTHER.${payload}.${sig}`)).ok, false);
    assert.equal((await verify("CRSV-DB95-21AE-FA3B")).ok, false, "the old checksum key is not a licence");
    const other = generateKeyPairSync("ed25519");
    win.YP_LICENCE = { prefix: "CRSV1", publicKey: String(other.publicKey.export({ format: "jwk" }).x) };
    assert.equal((await verify(key)).ok, false, "a key signed by anyone else's private key does not verify");
  } finally {
    w.done();
  }
});

test("a repeated delivery changes nothing: no second email, no second row", async () => {
  const w = await worker();
  try {
    const raw = notice();
    const headers = { "Paddle-Signature": sign(raw) };
    assert.equal((await w.send(raw, headers)).status, 200);
    const again = await w.send(raw, headers);
    assert.equal(again.status, 200);
    assert.equal(await again.text(), "already processed");
    assert.equal(w.mails.length, 1);
    assert.equal(w.rows.size, 1);
    const second = notice("evt_2");
    await w.send(second, { "Paddle-Signature": sign(second) });
    assert.equal(w.mails.length, 2, "a different notice is a different purchase");
  } finally {
    w.done();
  }
});

test("a forged, unsigned, stale or altered notice gets 401 and writes nothing, sends nothing", async () => {
  const w = await worker();
  try {
    const raw = notice("evt_forged");
    const stale = Math.floor(Date.now() / 1000) - 301;
    const cases: Record<string, Record<string, string>> = {
      "no signature": {},
      "wrong secret": { "Paddle-Signature": sign(raw, undefined, "pdl_ntfset_" + "z".repeat(32)) },
      "zeros": { "Paddle-Signature": `ts=${Math.floor(Date.now() / 1000)};h1=${"0".repeat(64)}` },
      "stale timestamp, correct signature": { "Paddle-Signature": sign(raw, stale) },
      "not hex": { "Paddle-Signature": `ts=${Math.floor(Date.now() / 1000)};h1=zzzz` },
      "signed for another body": { "Paddle-Signature": sign(notice("evt_other")) },
      "no timestamp": { "Paddle-Signature": `h1=${"a".repeat(64)}` },
    };
    for (const [name, headers] of Object.entries(cases)) {
      const res = await w.send(raw, headers);
      assert.equal(res.status, 401, name);
    }
    assert.equal(w.rows.size, 0);
    assert.equal(w.mails.length, 0);
    // a timestamp just inside five minutes is accepted
    const ok = await w.send(raw, { "Paddle-Signature": sign(raw, Math.floor(Date.now() / 1000) - 290) });
    assert.equal(ok.status, 200);
  } finally {
    w.done();
  }
});

test("if the email cannot be sent the claim is released and Paddle's retry delivers the key, once", async () => {
  const w = await worker({ mailFails: 1 });
  try {
    const raw = notice();
    const headers = { "Paddle-Signature": sign(raw) };
    const first = await w.send(raw, headers);
    assert.equal(first.status, 500);
    assert.equal(w.rows.size, 0, "the claim is removed, so the retry is not mistaken for a repeat");
    assert.equal(w.mails.length, 0);
    const retry = await w.send(raw, { "Paddle-Signature": sign(raw) });
    assert.equal(retry.status, 200);
    assert.equal(w.mails.length, 1);
  } finally {
    w.done();
  }
});

test("other notices and other requests are ignored, and every answer carries the security headers", async () => {
  const w = await worker();
  try {
    const raw = notice("evt_x", "transaction.created");
    const ignored = await w.send(raw, { "Paddle-Signature": sign(raw) });
    assert.equal(ignored.status, 200);
    assert.equal(w.rows.size, 0);
    assert.equal((await w.send("", {}, { path: "/other" })).status, 404);
    assert.equal((await w.send("", {}, { method: "GET" })).status, 405);
    const bad = "not json";
    assert.equal((await w.send(bad, { "Paddle-Signature": sign(bad) })).status, 400);
    for (const res of [ignored, await w.send("", {}, { path: "/other" }), await w.send(raw, {})]) {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(k), v, `${k} on a ${res.status}`);
    }
  } finally {
    w.done();
  }
});
