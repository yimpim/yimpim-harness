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
 * The email is HTML in the product's own colours (the brand), with a plain-text copy. The brand is fixed into the Worker's code when it is made, from a small checked set of
 * values, so nothing from a request or a customer reaches the markup except the key (base64url, which cannot hold markup).
 *
 * The code is written without backslashes or template strings so it can be carried as plain text.
 */
import { SECURITY_HEADERS } from "./headers.js";

export const PROCESSED_WEBHOOKS_SQL = "create table if not exists processed_webhooks (event_id text primary key, seen_at text not null);";

/** The colours and type of a product's email. Every value is checked before it is put in the Worker. */
export interface EmailBrand {
  accent: string;
  onAccent: string;
  background: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  font: string;
}

export const DEFAULT_BRAND: EmailBrand = {
  accent: "#3b5bdb",
  onAccent: "#ffffff",
  background: "#f4f5f7",
  surface: "#ffffff",
  text: "#1b1f24",
  muted: "#5b6470",
  border: "#dde1e6",
  font: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
};

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const FONT = /^[A-Za-z0-9 ,'"_-]{1,120}$/;

/** A brand with every field present and valid; anything missing falls back to the default, anything invalid is an error (nothing odd is ever written into markup). */
export function checkBrand(b: Partial<EmailBrand> = {}): EmailBrand {
  const out = { ...DEFAULT_BRAND };
  for (const k of Object.keys(DEFAULT_BRAND) as (keyof EmailBrand)[]) {
    const v = b[k];
    if (v === undefined) continue;
    if (k === "font" ? !FONT.test(v) : !HEX.test(v)) throw new Error(`brand.${k} is not a ${k === "font" ? "plain font list" : "hex colour like #3b5bdb"}.`);
    out[k] = v;
  }
  return out;
}

const BODY = String.raw`
var enc = new TextEncoder();
var NL = String.fromCharCode(10);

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

function esc(text) {
  return String(text).split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;").split('"').join("&quot;").split("'").join("&#39;");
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

function emailText(env, licence) {
  return "Thank you for buying " + env.PRODUCT_NAME + "." + NL + NL +
    "Your licence key:" + NL + licence + NL + NL +
    "1. Open the app." + NL + "2. Paste the key into the licence box and press Unlock." + NL + NL +
    "The key is checked on your own device, so it keeps working offline. Keep this email: it is your proof of purchase." + NL;
}

/* The licence email in the product's colours. Layout is a table with inline styles because mail programs ignore style sheets. */
function emailHtml(env, licence) {
  var b = BRAND;
  var name = esc(env.PRODUCT_NAME);
  var font = "font-family:" + b.font + ";";
  var key = "font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:1.55;word-break:break-all;overflow-wrap:anywhere;";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>' + name + ' licence key</title></head>' +
    '<body style="margin:0;padding:0;background:' + b.background + ';">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:' + b.background + ';"><tr><td align="center" style="padding:32px 16px;">' +
    '<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:' + b.surface + ';border:1px solid ' + b.border + ';border-radius:12px;">' +
    '<tr><td style="height:6px;background:' + b.accent + ';border-radius:12px 12px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>' +
    '<tr><td style="padding:28px 32px 4px;' + font + 'color:' + b.text + ';">' +
    '<div style="font-size:12px;letter-spacing:0.1em;text-transform:uppercase;font-weight:700;color:' + b.accent + ';">' + name + '</div>' +
    '<h1 style="margin:10px 0 0;font-size:24px;line-height:1.25;font-weight:700;color:' + b.text + ';">Your licence key</h1>' +
    '<p style="margin:12px 0 0;font-size:15px;line-height:1.6;color:' + b.muted + ';">Thank you for buying ' + name + '. Here is your key.</p></td></tr>' +
    '<tr><td style="padding:20px 32px 8px;"><div style="' + key + 'background:' + b.background + ';border:1px solid ' + b.border + ';border-left:4px solid ' + b.accent + ';border-radius:8px;padding:14px 16px;color:' + b.text + ';">' + esc(licence) + '</div></td></tr>' +
    '<tr><td style="padding:12px 32px 4px;' + font + 'color:' + b.text + ';font-size:15px;line-height:1.6;">' +
    '<p style="margin:0 0 8px;font-weight:700;">To unlock</p>' +
    '<ol style="margin:0;padding-left:20px;color:' + b.text + ';"><li style="margin:0 0 4px;">Open the app.</li><li style="margin:0;">Paste the key into the licence box and press <strong>Unlock</strong>.</li></ol></td></tr>' +
    '<tr><td style="padding:16px 32px 28px;' + font + 'font-size:13px;line-height:1.6;color:' + b.muted + ';">The key is checked on your own device, so it keeps working offline. Keep this email: it is your proof of purchase.</td></tr>' +
    '</table></td></tr></table></body></html>';
}

async function sendLicence(env, to, licence, eventId) {
  var res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json", "idempotency-key": eventId },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: "Your " + env.PRODUCT_NAME + " licence key", text: emailText(env, licence), html: emailHtml(env, licence) })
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

/** The Worker's source: the shared security headers, the product's email brand, then the code. */
export function licenceWorkerSource(brand: Partial<EmailBrand> = {}): string {
  return `const SECURITY_HEADERS = ${JSON.stringify(SECURITY_HEADERS)};\nconst BRAND = ${JSON.stringify(checkBrand(brand))};\n${BODY}`;
}
