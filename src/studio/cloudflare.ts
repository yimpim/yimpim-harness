/**
 * The real Cloudflare service for the gateway: the same operations the fake offers, made against Cloudflare's API with the token from the secrets file. It is the only code
 * that holds the token, and only for the length of one call; nothing it returns includes it. The network and the wrangler tool are passed in, so every operation can be tested
 * without an account.
 *
 * Reads and writes used: token verify, Workers scripts (multipart upload, secrets, the workers.dev address), D1, zone settings, DNS records, and Pages through wrangler's
 * direct upload (the upload protocol hashes every file; wrangler is the supported way to do it).
 */
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OpSpec, Provider } from "./gateway.js";

const API = "https://api.cloudflare.com/client/v4";

export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | FormData }) => Promise<{ status: number; json(): Promise<unknown> }>;
export type Wrangler = (args: string[], env: Record<string, string>, cwd: string) => Promise<{ code: number; out: string }>;

export interface CloudflareOptions {
  fetch?: Fetch;
  wrangler?: Wrangler;
  /** The date a Worker's runtime behaviour is pinned to. */
  compatibilityDate?: string;
}

interface Envelope {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: unknown;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${name} is required.`);
  return v;
};
const slug = (v: unknown, name: string): string => {
  const s = str(v, name);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(s)) throw new Error(`${name} must be lowercase letters, digits and dashes.`);
  return s;
};

/** Runs wrangler from npx with the credentials in its environment only (never in its arguments), and gives back what it printed. */
export const defaultWrangler: Wrangler = (args, env, cwd) =>
  new Promise((resolve) => {
    const win = process.platform === "win32";
    const child = spawn(win ? "npx.cmd" : "npx", ["--yes", "wrangler@4", ...(win ? args.map((a) => `"${a}"`) : args)], { cwd, env: { ...process.env, ...env }, shell: win, windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (out += String(d)));
    child.on("error", (err) => resolve({ code: 1, out: String(err.message) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });

export function cloudflareProvider(o: CloudflareOptions = {}): Provider {
  const doFetch: Fetch = o.fetch ?? ((url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetch>);
  const wrangler = o.wrangler ?? defaultWrangler;
  const compat = o.compatibilityDate ?? "2025-01-01";

  const client = (cred: Record<string, string>) => {
    const token = str(cred.api_token, "api_token");
    const account = str(cred.account_id, "account_id");
    const call = async (method: string, p: string, body?: unknown, form?: FormData): Promise<Envelope> => {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      if (body !== undefined) headers["content-type"] = "application/json";
      const r = await doFetch(`${API}${p}`, { method, headers, ...(form ? { body: form } : body !== undefined ? { body: JSON.stringify(body) } : {}) });
      let env: Envelope = {};
      try {
        env = (await r.json()) as Envelope;
      } catch {
        // not JSON: handled below
      }
      if (r.status >= 400 || env.success === false) throw new Error(`Cloudflare ${method} ${p.split("?")[0]} failed (${r.status}): ${(env.errors ?? []).map((e) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ") || "no detail"}`);
      return env;
    };
    return { token, account, call };
  };

  /** The zone's id, from its name. */
  const zoneId = async (c: ReturnType<typeof client>, name: string): Promise<string> => {
    const r = await c.call("GET", `/zones?name=${encodeURIComponent(name)}&account.id=${c.account}`);
    const z = (r.result as { id: string }[] | undefined)?.[0];
    if (!z) throw new Error(`The zone ${name} is not on this account.`);
    return z.id;
  };

  const op = (mutating: boolean, run: OpSpec["run"], costUsd = 0): OpSpec => ({ mutating, costUsd, run });

  const ops: Record<string, OpSpec> = {
    /** Checks the token itself and what it can reach, with read-only calls. */
    "account.verify": op(false, async (_a, { cred }) => {
      const c = client(cred);
      let token: { status?: string } | undefined;
      let via = "user";
      try {
        token = (await c.call("GET", "/user/tokens/verify")).result as { status?: string };
      } catch {
        via = "account";
        token = (await c.call("GET", `/accounts/${c.account}/tokens/verify`)).result as { status?: string };
      }
      const probe = async (label: string, p: string, count?: (r: unknown) => string): Promise<{ what: string; ok: boolean; detail: string; warn?: boolean }> => {
        try {
          const r = await c.call("GET", p);
          return { what: label, ok: true, detail: count ? count(r.result) : "reachable" };
        } catch (err) {
          // not a missing permission: the account has not made its workers.dev address yet, which one visit to Workers & Pages does
          if (/10007/.test(String((err as Error).message))) return { what: label, ok: true, warn: true, detail: "not created yet: open Workers & Pages once in the Cloudflare dashboard, which creates it, before the first Worker is deployed" };
          return { what: label, ok: false, detail: String((err as Error).message).replace(/^Cloudflare GET \S+ failed /, "") };
        }
      };
      const n = (r: unknown): string => `${Array.isArray(r) ? r.length : 0} found`;
      const access = [
        await probe("account", `/accounts/${c.account}`, (r) => String((r as { name?: string })?.name ?? "reachable")),
        await probe("workers", `/accounts/${c.account}/workers/scripts`, n),
        await probe("workers.dev address", `/accounts/${c.account}/workers/subdomain`, (r) => ((r as { subdomain?: string })?.subdomain ? "set" : "not set yet")),
        await probe("pages", `/accounts/${c.account}/pages/projects`, n),
        await probe("d1", `/accounts/${c.account}/d1/database`, n),
        await probe("zones", `/zones?account.id=${c.account}&per_page=50`, (r) => (Array.isArray(r) ? (r as { name: string }[]).map((z) => z.name).join(", ") || "none" : "none")),
      ];
      return { result: { tokenStatus: token?.status ?? "unknown", checkedAs: via, access, ok: token?.status === "active" && access.every((x) => x.ok) } };
    }),

    "worker.deploy": op(true, async (a, { cred }) => {
      const c = client(cred);
      const name = slug(a.name, "name");
      const script = str(a.script, "script");
      // Before anything is uploaded: a Worker needs the account's workers.dev subdomain for its address. Without one, say so and make nothing (no half-made Worker).
      let sub: string | undefined;
      try {
        sub = ((await c.call("GET", `/accounts/${c.account}/workers/subdomain`)).result as { subdomain?: string } | undefined)?.subdomain;
      } catch (err) {
        if (!/10007/.test(String((err as Error).message))) throw err;
      }
      if (!sub) throw new Error("This account has no workers.dev address yet, so nothing was uploaded. Run `yimpim studio verify cloudflare --subdomain <name>` to register one (it asks first), or open Workers & Pages once in the Cloudflare dashboard.");
      const meta: Record<string, unknown> = { main_module: "worker.js", compatibility_date: compat, keep_bindings: ["secret_text", "secret_key"] };
      const bindings: Record<string, unknown>[] = [];
      if (a.d1 !== undefined) bindings.push({ type: "d1", name: "DB", id: str(a.d1, "d1") });
      // plain settings the code reads from env (not secrets): names in capitals, text values
      for (const [k, v] of Object.entries((a.vars as Record<string, unknown> | undefined) ?? {})) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(k) || typeof v !== "string") throw new Error(`The setting ${k} must have a CAPITAL_NAME and a text value.`);
        bindings.push({ type: "plain_text", name: k, text: v });
      }
      if (bindings.length) meta.bindings = bindings;
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }), "metadata.json");
      form.append("worker.js", new Blob([script], { type: "application/javascript+module" }), "worker.js");
      await c.call("PUT", `/accounts/${c.account}/workers/scripts/${name}`, undefined, form);
      await c.call("POST", `/accounts/${c.account}/workers/scripts/${name}/subdomain`, { enabled: true });
      return { result: { url: `https://${name}.${sub}.workers.dev` } };
    }),

    "worker.setSecret": op(true, async (a, { cred }) => {
      const c = client(cred);
      await c.call("PUT", `/accounts/${c.account}/workers/scripts/${slug(a.name, "name")}/secrets`, { name: str(a.key, "key"), text: str(a.value, "value"), type: "secret_text" });
      return { result: { set: a.key } };
    }),

    /**
     * Makes a random 256-bit key (base64) in memory and uploads it as a Worker secret. It is not returned, stored or logged, and the Worker keeps the only copy, so a
     * secret that already exists is left alone: replacing it would make everything already encrypted with it unreadable.
     */
    "worker.generateSecret": op(true, async (a, { cred }) => {
      const c = client(cred);
      const name = slug(a.name, "name");
      const key = str(a.key, "key");
      const have = ((await c.call("GET", `/accounts/${c.account}/workers/scripts/${name}/secrets`)).result as { name: string }[] | undefined) ?? [];
      if (have.some((s) => s.name === key)) return { result: { key, kept: true } };
      await c.call("PUT", `/accounts/${c.account}/workers/scripts/${name}/secrets`, { name: key, text: randomBytes(32).toString("base64"), type: "secret_text" });
      return { result: { key, kept: false, bits: 256 } };
    }),

    /**
     * Makes an Ed25519 signing key pair in memory. The private half goes straight into the Worker as a secret (PKCS8, base64) and is never returned, stored or logged;
     * the public half, which is meant to be in the page, is returned and kept in the store as public:<worker>.<key> so a retry can give it again. A private key that
     * already exists is never replaced (what it signed would stop verifying), and if its public half was not kept it cannot be found again, so that is an error.
     */
    "worker.generateKeypair": op(true, async (a, { cred }) => {
      const c = client(cred);
      const name = slug(a.name, "name");
      const key = str(a.key, "key");
      const pubName = `public:${name}.${key}`;
      const have = ((await c.call("GET", `/accounts/${c.account}/workers/scripts/${name}/secrets`)).result as { name: string }[] | undefined) ?? [];
      if (have.some((s) => s.name === key)) {
        if (!cred[pubName]) throw new Error(`${key} already exists on ${name} and its public key was not kept; delete that secret in the dashboard to make a new pair (every key signed with the old one stops verifying).`);
        return { result: { key, kept: true, publicKey: cred[pubName] } };
      }
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
      const publicRaw = String(publicKey.export({ format: "jwk" }).x);
      await c.call("PUT", `/accounts/${c.account}/workers/scripts/${name}/secrets`, { name: key, text: pkcs8, type: "secret_text" });
      return { result: { key, kept: false, publicKey: publicRaw }, store: { [pubName]: publicRaw } };
    }),

    /** Registers the account's workers.dev subdomain, once. It is public and hard to change, so only on the person's say-so; it does nothing if one is already set. */
    "account.subdomain": op(true, async (a, { cred }) => {
      const c = client(cred);
      const name = slug(a.name, "name");
      try {
        const have = ((await c.call("GET", `/accounts/${c.account}/workers/subdomain`)).result as { subdomain?: string } | undefined)?.subdomain;
        if (have) return { result: { subdomain: have, kept: true } };
      } catch {
        // not set yet: the lookup says so with an error
      }
      const r = (await c.call("PUT", `/accounts/${c.account}/workers/subdomain`, { subdomain: name })).result as { subdomain?: string } | undefined;
      return { result: { subdomain: r?.subdomain ?? name, kept: false } };
    }),

    /** Makes a D1 database, or finds the one with that name already on the account, so a promotion that is run again does not fail or make a second one. */
    "d1.create": op(true, async (a, { cred }) => {
      const c = client(cred);
      const name = slug(a.name, "name");
      const list = ((await c.call("GET", `/accounts/${c.account}/d1/database?name=${encodeURIComponent(name)}`)).result as { uuid: string; name: string }[] | undefined) ?? [];
      const same = list.find((d) => d.name === name);
      if (same) return { result: { id: same.uuid, name: same.name, reused: true } };
      const r = (await c.call("POST", `/accounts/${c.account}/d1/database`, { name })).result as { uuid: string; name: string };
      return { result: { id: r.uuid, name: r.name, reused: false } };
    }),

    "d1.migrate": op(true, async (a, { cred }) => {
      const c = client(cred);
      await c.call("POST", `/accounts/${c.account}/d1/database/${str(a.database, "database")}/query`, { sql: str(a.sql, "sql") });
      return { result: { applied: true } };
    }),

    /** A read of a D1 database: only a single SELECT is accepted, so the live checks can count rows and nothing can be changed through it. */
    "d1.query": op(false, async (a, { cred }) => {
      const c = client(cred);
      const sql = str(a.sql, "sql").trim();
      if (!/^select\s/i.test(sql) || sql.replace(/;\s*$/, "").includes(";")) throw new Error("Only a single SELECT is allowed here.");
      const r = (await c.call("POST", `/accounts/${c.account}/d1/database/${str(a.database, "database")}/query`, { sql })).result as { results?: unknown[] }[] | undefined;
      return { result: r?.[0]?.results ?? [] };
    }),

    "zone.setting": op(true, async (a, { cred }) => {
      const c = client(cred);
      const id = await zoneId(c, str(a.zone, "zone"));
      const setting = str(a.setting, "setting");
      if (!["ssl", "always_use_https"].includes(setting)) throw new Error(`The setting ${setting} is not one the studio changes.`);
      await c.call("PATCH", `/zones/${id}/settings/${setting}`, { value: str(a.value, "value") });
      return { result: { zone: a.zone, [setting]: a.value } };
    }),

    "dns.add": op(true, async (a, { cred }) => {
      const c = client(cred);
      const id = await zoneId(c, str(a.zone, "zone"));
      // a record that is already there (same type, name and value, with or without quotes round a text value) is kept, so running the step again changes nothing
      const type = str(a.type, "type");
      const full = (n: string): string => (n.endsWith(`.${a.zone}`) || n === a.zone ? n : `${n}.${a.zone}`).toLowerCase();
      const plain = (v: string): string => v.trim().replace(/^"|"$/g, "");
      const here = ((await c.call("GET", `/zones/${id}/dns_records?name=${encodeURIComponent(full(str(a.name, "name")))}&per_page=100`)).result as { id: string; type: string; content: string }[] | undefined) ?? [];
      const same = here.find((x) => x.type === type && plain(x.content) === plain(str(a.content, "content")));
      if (same) return { result: { added: same.id, reused: true } };
      const r = (await c.call("POST", `/zones/${id}/dns_records`, { type: str(a.type, "type"), name: str(a.name, "name"), content: str(a.content, "content"), ttl: 1, ...(a.priority !== undefined ? { priority: Number(a.priority) } : {}) })).result as { id: string };
      return { result: { added: r.id } };
    }),

    "dns.list": op(false, async (a, { cred }) => {
      const c = client(cred);
      const id = await zoneId(c, str(a.zone, "zone"));
      const r = (await c.call("GET", `/zones/${id}/dns_records?per_page=100`)).result as { type: string; name: string; content: string }[];
      return { result: r.map((x) => ({ type: x.type, name: x.name, content: x.content })) };
    }),

    "pages.deploy": op(true, async (a, { cred }) => {
      const c = client(cred);
      const project = slug(a.project, "project");
      const files = a.files as Record<string, string> | undefined;
      if (!files || typeof files !== "object" || Object.keys(files).length === 0) throw new Error("files is required.");
      try {
        await c.call("GET", `/accounts/${c.account}/pages/projects/${project}`);
      } catch {
        await c.call("POST", `/accounts/${c.account}/pages/projects`, { name: project, production_branch: "main" });
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yp-pages-"));
      try {
        for (const [rel, text] of Object.entries(files)) {
          if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..") || rel.includes(":")) throw new Error(`The file name ${rel} is not allowed.`);
          const to = path.join(dir, rel);
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.writeFileSync(to, String(text));
        }
        const r = await wrangler(["pages", "deploy", dir, "--project-name", project, "--branch", "main", "--commit-dirty=true"], { CLOUDFLARE_API_TOKEN: c.token, CLOUDFLARE_ACCOUNT_ID: c.account }, dir);
        if (r.code !== 0) throw new Error(`wrangler pages deploy failed: ${r.out.split(/\r?\n/).filter(Boolean).slice(-3).join(" ")}`);
        return { result: { url: `https://${project}.pages.dev`, files: Object.keys(files).length } };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }),
  };
  return { id: "cloudflare", ops };
}
