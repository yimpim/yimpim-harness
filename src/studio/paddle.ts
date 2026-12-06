/**
 * The real Paddle service for the gateway, sandbox only: the studio never holds a live key, so a stored environment other than "sandbox" is refused before any call.
 * Creates the product, its price and the notification endpoint; the endpoint's signing secret is handed back to the store, never to the caller.
 * The request shapes follow Paddle Billing's API as documented; they have not been exercised against a live sandbox yet.
 */
import type { OpSpec, Provider } from "./gateway.js";
import type { Fetch } from "./cloudflare.js";

const SANDBOX = "https://sandbox-api.paddle.com";

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${name} is required.`);
  return v;
};

export function paddleProvider(o: { fetch?: Fetch } = {}): Provider {
  const doFetch: Fetch = o.fetch ?? ((url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetch>);
  const call = async (cred: Record<string, string>, method: string, p: string, body?: unknown): Promise<Record<string, unknown>> => {
    if (cred.environment !== "sandbox") throw new Error("Paddle is not set to sandbox. The studio only works with the sandbox.");
    const key = str(cred.api_key, "api_key");
    if (!key.startsWith("pdl_sdbx_")) throw new Error("The Paddle key is not a sandbox key.");
    const r = await doFetch(`${SANDBOX}${p}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    let env: { data?: Record<string, unknown>; error?: { code?: string; detail?: string } } = {};
    try {
      env = (await r.json()) as typeof env;
    } catch {
      // not JSON: handled below
    }
    if (r.status >= 400 || env.error) throw new Error(`Paddle ${method} ${p} failed (${r.status}): ${env.error?.code ?? ""} ${env.error?.detail ?? ""}`.trim());
    return env.data ?? {};
  };
  const op = (run: OpSpec["run"]): OpSpec => ({ mutating: true, costUsd: 0, run });
  return {
    id: "paddle",
    ops: {
      "product.create": op(async (a, { cred }) => {
        const d = await call(cred, "POST", "/products", { name: str(a.name, "name"), tax_category: "standard" });
        return { result: { id: d.id, name: d.name } };
      }),
      "price.create": op(async (a, { cred }) => {
        const usd = Number(a.amountUsd);
        if (!Number.isFinite(usd) || usd <= 0) throw new Error("amountUsd must be a positive number.");
        const d = await call(cred, "POST", "/prices", { product_id: str(a.product, "product"), description: String(a.description ?? "Licence"), unit_price: { amount: String(Math.round(usd * 100)), currency_code: "USD" } });
        return { result: { id: d.id, product: d.product_id } };
      }),
      "webhook.create": op(async (a, { cred }) => {
        const d = await call(cred, "POST", "/notification-settings", { description: "Studio licence notices", destination: str(a.url, "url"), type: "url", subscribed_events: ["transaction.completed"], active: true });
        const secret = d.endpoint_secret_key;
        if (typeof secret !== "string" || !secret) throw new Error("Paddle did not return the endpoint's signing secret.");
        return { result: { id: d.id, url: a.url, secret }, store: { webhook_secret: secret } };
      }),
    },
  };
}
