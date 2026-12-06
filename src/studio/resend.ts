/**
 * The real Resend service for the gateway: registers a sending domain and hands back the DNS records that prove it (in the shape the DNS operation takes), and sends mail.
 * The request shapes follow Resend's API as documented; they have not been exercised against a live account yet.
 */
import type { OpSpec, Provider } from "./gateway.js";
import type { Fetch } from "./cloudflare.js";

const API = "https://api.resend.com";

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${name} is required.`);
  return v;
};

interface ResendRecord {
  type?: string;
  name?: string;
  value?: string;
  priority?: number;
}
interface ResendDomain {
  id?: string;
  name?: string;
  status?: string;
  records?: ResendRecord[];
}

export function resendProvider(o: { fetch?: Fetch } = {}): Provider {
  const doFetch: Fetch = o.fetch ?? ((url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetch>);
  const call = async (cred: Record<string, string>, method: string, p: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> => {
    // Setting up a domain needs the full-access key (admin_key, kept on this computer); mail uses the sending key (api_key), the narrower one the licence service is given.
    // There is no fallback: a sending key that is asked to do domain work should fail, not be swapped for the full one.
    const key = p.startsWith("/domains") ? cred.admin_key : cred.api_key;
    const r = await doFetch(`${API}${p}`, { method, headers: { authorization: `Bearer ${str(key, p.startsWith("/domains") ? "admin_key" : "api_key")}`, "content-type": "application/json", ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    let b: Record<string, unknown> = {};
    try {
      b = (await r.json()) as Record<string, unknown>;
    } catch {
      // not JSON
    }
    return { status: r.status, body: b };
  };
  const fail = (what: string, r: { status: number; body: Record<string, unknown> }): Error => new Error(`Resend ${what} failed (${r.status}): ${String(r.body.message ?? r.body.name ?? "no detail")}`);
  const op = (run: OpSpec["run"]): OpSpec => ({ mutating: true, costUsd: 0, run });
  return {
    id: "resend",
    ops: {
      /** Checks the two keys are what they should be: the admin key can list domains, and the sending key cannot (it is restricted to sending). */
      "key.verify": { mutating: false, costUsd: 0, run: async (_a, { cred }) => {
        const asAdmin = await call(cred, "GET", "/domains");
        const sending = await doFetch(`${API}/domains`, { method: "GET", headers: { authorization: `Bearer ${str(cred.api_key, "api_key")}` } });
        return { result: { adminKey: asAdmin.status < 300 ? "full access" : `not accepted (${asAdmin.status})`, sendingKey: sending.status === 401 || sending.status === 403 ? "restricted to sending" : sending.status < 300 ? "FULL ACCESS (should be sending-only)" : `unexpected (${sending.status})`, ok: asAdmin.status < 300 && (sending.status === 401 || sending.status === 403) } };
      } },
      "domain.verify": op(async (a, { cred }) => {
        const name = str(a.domain, "domain");
        let d: ResendDomain;
        const made = await call(cred, "POST", "/domains", { name });
        if (made.status < 300) d = made.body as ResendDomain;
        else {
          // already registered: find it
          const list = await call(cred, "GET", "/domains");
          const found = ((list.body.data as ResendDomain[] | undefined) ?? []).find((x) => x.name === name);
          if (!found?.id) throw fail("add the domain", made);
          const got = await call(cred, "GET", `/domains/${found.id}`);
          if (got.status >= 300) throw fail("read the domain", got);
          d = got.body as ResendDomain;
        }
        const id = str(d.id, "the domain id");
        const verify = await call(cred, "POST", `/domains/${id}/verify`);
        if (verify.status >= 300) throw fail("start verification", verify);
        const records = (d.records ?? []).map((r) => ({ type: String(r.type), name: String(r.name), content: String(r.value), ...(r.priority !== undefined ? { priority: r.priority } : {}) }));
        return { result: { domain: name, id, status: d.status ?? "not_started", records } };
      }),
      "email.send": op(async (a, { cred }) => {
        const r = await call(cred, "POST", "/emails", { from: str(a.from, "from"), to: [str(a.to, "to")], subject: str(a.subject, "subject"), text: str(a.text, "text") });
        if (r.status >= 300) throw fail("send", r);
        return { result: { id: r.body.id } };
      }),
    },
  };
}
