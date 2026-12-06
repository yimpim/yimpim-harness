/**
 * The licence service for a product that is bought once: a Cloudflare Worker that receives Paddle's "transaction.completed" notice, checks it is really Paddle's, signs a
 * licence key with an Ed25519 private key that only the Worker holds, and emails it with Resend. The page checks the key offline with the matching public key.
 *
 * What it relies on (all set by the studio's plan): secrets PADDLE_WEBHOOK_SECRET, PADDLE_API_KEY, RESEND_API_KEY, LICENSE_SIGNING_KEY; settings PRODUCT_ID, KEY_PREFIX,
 * PADDLE_ENV, MAIL_FROM, PRODUCT_NAME; and a D1 database bound as DB with a processed_webhooks table.
 *
 * The notice's event id is claimed first with INSERT ... ON CONFLICT DO NOTHING, so a repeat delivery is a no-op. If anything after that fails (the customer lookup, the
 * email) the claim is removed and the Worker answers 500, so Paddle sends the notice again and the customer is not left without a key. No email or IP address is logged.
 *
 * The code is written without backslashes or template strings so it can be carried as plain text.
 */
import { SECURITY_HEADERS } from "./headers.js";

export const PROCESSED_WEBHOOKS_SQL = "create table if not exists processed_webhooks (event_id text primary key, seen_at text not null);";

const BODY = String.raw`
var enc = new TextEncoder();

function reply(text, status) {
  var headers = new Headers(SECURITY_HEADERS);
  headers.set("content-type", "text/plain; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(text, { status: status, headers: headers });
}

function isHex(s) {
  if (s.length === 0 || s.length % 2 !== 0) return false;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    var digit = c >= 48 && c <= 57;
    var lower = c >= 97 && c <= 102;
    var upper = c >= 65 && c <= 70;
    if (!digit && !lower && !upper) return false;
  }
  return true;
}

function hexToBytes(hex) {
  var out = new Uint8Array(hex.length / 2);
  for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function toBase64Url(bytes) {
  var bin = "";
  var view = new Uint8Array(bytes);
  for (var i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
  return btoa(bin).split("+").join("-").split("/").join("_").split("=").join("");
}

function fromBase64(text) {
  var bin = atob(text);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* Paddle-Signature is "ts=<seconds>;h1=<hex hmac>" (h1 may appear twice while a secret is being rotated). The signed text is ts + ":" + the raw body. */
async function verifyPaddle(raw, header, secret) {
  if (!header || !secret) return false;
  var ts = "";
  var hashes = [];
  var parts = header.split(";");
  for (var i = 0; i < parts.length; i++) {
    var at = parts[i].indexOf("=");
    if (at < 1) continue;
    var name = parts[i].slice(0, at).trim();
    var value = parts[i].slice(at + 1).trim();
    if (name === "ts") ts = value;
    if (name === "h1" && isHex(value)) hashes.push(value);
  }
  var seconds = Number(ts);
  if (!ts || !isFinite(seconds) || hashes.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  var key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  var signed = enc.encode(ts + ":" + raw);
  for (var j = 0; j < hashes.length; j++) {
    if (await crypto.subtle.verify("HMAC", key, hexToBytes(hashes[j]), signed)) return true;
  }
  return false;
}

async function signLicence(env, transactionId) {
  var key = await crypto.subtle.importKey("pkcs8", fromBase64(env.LICENSE_SIGNING_KEY), { name: "Ed25519" }, false, ["sign"]);
  var payload = JSON.stringify({ v: 1, prod: env.PRODUCT_ID, txn: transactionId, iat: Math.floor(Date.now() / 1000) });
  var body = toBase64Url(enc.encode(payload));
  var signature = await crypto.subtle.sign({ name: "Ed25519" }, key, enc.encode(body));
  return env.KEY_PREFIX + "." + body + "." + toBase64Url(signature);
}

async function customerEmail(env, customerId) {
  if (!customerId) throw new Error("no customer on the notice");
  var base = env.PADDLE_ENV === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  var res = await fetch(base + "/customers/" + encodeURIComponent(customerId), { headers: { authorization: "Bearer " + env.PADDLE_API_KEY } });
  if (!res.ok) throw new Error("customer lookup failed");
  var body = await res.json();
  if (!body || !body.data || !body.data.email) throw new Error("customer has no email");
  return body.data.email;
}

async function sendLicence(env, to, licence, eventId) {
  var text = "Thank you for buying " + env.PRODUCT_NAME + "." + String.fromCharCode(10) + String.fromCharCode(10) +
    "Your licence key:" + String.fromCharCode(10) + licence + String.fromCharCode(10) + String.fromCharCode(10) +
    "Paste it into the licence box in the app. It is checked on your own computer, so it keeps working offline." + String.fromCharCode(10);
  var res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json", "idempotency-key": eventId },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: "Your " + env.PRODUCT_NAME + " licence key", text: text })
  });
  if (!res.ok) throw new Error("email not sent");
}

export default {
  async fetch(request, env) {
    var url = new URL(request.url);
    if (url.pathname !== "/webhooks/paddle") return reply("not found", 404);
    if (request.method !== "POST") return reply("method not allowed", 405);
    var raw = await request.text();
    if (!(await verifyPaddle(raw, request.headers.get("Paddle-Signature"), env.PADDLE_WEBHOOK_SECRET))) return reply("invalid signature", 401);
    var event;
    try {
      event = JSON.parse(raw);
    } catch (err) {
      return reply("bad request", 400);
    }
    if (!event || typeof event.event_id !== "string" || event.event_id === "") return reply("bad request", 400);
    if (event.event_type !== "transaction.completed") return reply("ignored", 200);
    var claim = await env.DB.prepare("INSERT INTO processed_webhooks (event_id, seen_at) VALUES (?1, ?2) ON CONFLICT(event_id) DO NOTHING")
      .bind(event.event_id, new Date().toISOString())
      .run();
    if (!claim.meta || claim.meta.changes !== 1) return reply("already processed", 200);
    try {
      var data = event.data || {};
      var email = await customerEmail(env, data.customer_id);
      var licence = await signLicence(env, String(data.id || event.event_id));
      await sendLicence(env, email, licence, event.event_id);
    } catch (err) {
      await env.DB.prepare("DELETE FROM processed_webhooks WHERE event_id = ?1").bind(event.event_id).run();
      return reply("try again", 500);
    }
    return reply("ok", 200);
  }
};
`;

/** The Worker's source: the shared security headers, then the code. */
export function licenceWorkerSource(): string {
  return `const SECURITY_HEADERS = ${JSON.stringify(SECURITY_HEADERS)};\n${BODY}`;
}
