/** Small stand-ins for a built product that meet the security baseline: they hold the strings the build lint looks for, not working code. */
import { TENANT_TABLES } from "../src/studio/baseline.js";

export const HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' https://cdn.paddle.com; style-src 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com; style-src-elem 'self' https://cdn.paddle.com https://sandbox-cdn.paddle.com 'sha256-DZJGI9GW1KarnkjWFGQEtAWrfY4TQZwE9gIsAtq6sTk='; style-src-attr 'unsafe-inline'; frame-src 'self' https://buy.paddle.com https://sandbox-buy.paddle.com https://api.paddle.com https://sandbox-api.paddle.com; connect-src 'self' https://buy.paddle.com https://sandbox-buy.paddle.com https://api.paddle.com https://sandbox-api.paddle.com; frame-ancestors 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export const headersFile = (h: Record<string, string> = HEADERS): string => "/*\n" + Object.entries(h).map(([k, v]) => `  ${k}: ${v}`).join("\n") + "\n";

const headersCode = (h: Record<string, string> = HEADERS): string => `const SECURITY_HEADERS = ${JSON.stringify(h)};`;

const paddleCode = `
async function verifyPaddle(request, secret) {
  const sig = request.headers.get("Paddle-Signature") ?? "";
  const [ts, h1] = sig.split(";").map((x) => x.split("=")[1]);
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, hexToBytes(h1), new TextEncoder().encode(ts + ":" + (await request.clone().text())));
}`;

export const staticWorker = `${headersCode()}\n${paddleCode}\nexport default { fetch() { return new Response("ok", { headers: SECURITY_HEADERS }); } };`;

export const hostedWorker = `${staticWorker}
const cookie = "sid=" + token + "; HttpOnly; Secure; SameSite=Lax; Path=/";
const encKey = env.APP_ENCRYPTION_KEY;
const okOrigin = request.headers.get("origin") === env.APP_ORIGIN;
const limited = rateLimit(request, "/auth");
const hash = await crypto.subtle.digest("SHA-256", bytes);
const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);`;

export const goodFiles = (h?: Record<string, string>): Record<string, string> => ({ "index.html": "<h1>CutReady SVG</h1>", _headers: headersFile(h) });

export const liteSql = "create table notes (id text primary key, tenant_id text not null, body text); create table processed_webhooks (event_id text not null unique, seen_at text);";

export const pgSql = (): string => {
  const parts = [...TENANT_TABLES.map((t) => `create table ${t} (id uuid primary key, owner_id text not null);`), "create table processed_webhooks (event_id text primary key, seen_at timestamptz default now());"];
  for (const t of TENANT_TABLES) {
    parts.push(`alter table ${t} enable row level security;`, `alter table ${t} force row level security;`, `create policy ${t}_own on ${t} using (owner_id = current_setting('app.current_user_id', true));`);
  }
  parts.push("grant select, insert, update, delete on all tables in schema public to app_user;");
  return parts.join("\n");
};
