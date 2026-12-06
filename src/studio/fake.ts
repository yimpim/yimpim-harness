/**
 * Fake services for the studio: the same operations the real adapters will offer, kept in memory, so the whole flow (plans, tests, the audit log, the secret scan) can be run
 * with no account and no money. Each one behaves like the real thing in the ways that matter here: it needs a token, it gives back secrets it generates, and it only knows
 * the operations on the list. Nothing here makes a network call.
 */
import { generateKeyPairSync } from "node:crypto";
import type { OpSpec, Provider } from "./gateway.js";

export interface FakeState {
  pages: Record<string, Record<string, string>>;
  workers: Record<string, { script: string; secrets: string[]; d1?: string; vars?: Record<string, string> }>;
  d1: { id: string; name: string; migrations: string[] }[];
  zones: Record<string, Record<string, string>>;
  publicKeys: Record<string, string>;
  dns: { zone: string; type: string; name: string; content: string }[];
  paddle: { products: { id: string; name: string }[]; prices: { id: string; product: string; amountUsd: number }[]; hooks: { id: string; url: string }[] };
  resend: { domains: string[]; sent: { to: string; subject: string; text: string }[] };
  neon: { roles: { project: string; name: string; bypassRls: boolean }[]; projects: { id: string; name: string }[]; migrations: { project: string; sql: string }[] };
  /** What each fake service was handed as a secret, to check it is only ever handed what was meant. */
  handed: { service: string; key: string }[];
}

export const emptyFakeState = (): FakeState => ({ pages: {}, workers: {}, d1: [], zones: {}, publicKeys: {}, dns: [], paddle: { products: [], prices: [], hooks: [] }, resend: { domains: [], sent: [] }, neon: { roles: [], projects: [], migrations: [] }, handed: [] });

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${name} is required.`);
  return v;
};
const rand = (n = 24): string => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");

export function fakeProviders(state: FakeState = emptyFakeState()): { providers: Provider[]; state: FakeState } {
  const op = (mutating: boolean, run: OpSpec["run"], costUsd = 0): OpSpec => ({ mutating, costUsd, run });
  const cloudflare: Provider = {
    id: "cloudflare",
    ops: {
      "pages.deploy": op(true, (a, { cred }) => {
        state.handed.push({ service: "cloudflare", key: "api_token" });
        void str(cred.api_token, "api_token");
        const project = str(a.project, "project");
        state.pages[project] = (a.files as Record<string, string>) ?? {};
        return { result: { url: `https://${project}.pages.dev`, files: Object.keys(state.pages[project]!).length } };
      }),
      "worker.deploy": op(true, (a) => {
        const name = str(a.name, "name");
        state.workers[name] = { script: str(a.script, "script"), secrets: state.workers[name]?.secrets ?? [], ...(a.d1 ? { d1: String(a.d1) } : {}), ...(a.vars ? { vars: a.vars as Record<string, string> } : {}) };
        return { result: { url: `https://${name}.workers.dev` } };
      }),
      "worker.setSecret": op(true, (a) => {
        const w = state.workers[str(a.name, "name")];
        if (!w) throw new Error("That worker is not deployed.");
        // the value is received here and kept by the service; it is never returned
        w.secrets.push(str(a.key, "key"));
        void str(a.value, "value");
        return { result: { set: a.key } };
      }),
      "worker.generateKeypair": op(true, (a) => {
        const w = state.workers[str(a.name, "name")];
        if (!w) throw new Error("That worker is not deployed.");
        const key = str(a.key, "key");
        const pubName = `public:${a.name}.${key}`;
        if (w.secrets.includes(key)) return { result: { key, kept: true, publicKey: state.publicKeys[pubName] } };
        const { publicKey } = generateKeyPairSync("ed25519");
        const raw = String(publicKey.export({ format: "jwk" }).x);
        w.secrets.push(key);
        state.publicKeys[pubName] = raw;
        return { result: { key, kept: false, publicKey: raw }, store: { [pubName]: raw } };
      }),
      "worker.generateSecret": op(true, (a) => {
        const w = state.workers[str(a.name, "name")];
        if (!w) throw new Error("That worker is not deployed.");
        const key = str(a.key, "key");
        if (w.secrets.includes(key)) return { result: { key, kept: true } };
        w.secrets.push(key);
        return { result: { key, kept: false, bits: 256 } };
      }),
      "d1.create": op(true, (a) => {
        const same = state.d1.find((x) => x.name === a.name);
        if (same) return { result: { id: same.id, name: same.name, reused: true } };
        const d = { id: `d1_${rand(8)}`, name: str(a.name, "name"), migrations: [] as string[] };
        state.d1.push(d);
        return { result: { id: d.id, name: d.name, reused: false } };
      }),
      "d1.migrate": op(true, (a) => {
        const d = state.d1.find((x) => x.id === a.database);
        if (!d) throw new Error("No such database.");
        d.migrations.push(str(a.sql, "sql"));
        return { result: { applied: d.migrations.length } };
      }),
      "zone.setting": op(true, (a) => {
        const z = (state.zones[str(a.zone, "zone")] ??= {});
        z[str(a.setting, "setting")] = str(a.value, "value");
        return { result: { zone: a.zone, [String(a.setting)]: a.value } };
      }),
      "dns.add": op(true, (a) => {
        state.dns.push({ zone: str(a.zone, "zone"), type: str(a.type, "type"), name: str(a.name, "name"), content: str(a.content, "content") });
        return { result: { added: state.dns.length } };
      }),
      "dns.list": op(false, (a) => ({ result: state.dns.filter((d) => d.zone === a.zone) })),
    },
  };
  const paddle: Provider = {
    id: "paddle",
    ops: {
      "product.create": op(true, (a) => {
        const p = { id: `pro_${rand(8)}`, name: str(a.name, "name") };
        state.paddle.products.push(p);
        return { result: p };
      }),
      "price.create": op(true, (a) => {
        const p = { id: `pri_${rand(8)}`, product: str(a.product, "product"), amountUsd: Number(a.amountUsd) };
        if (!Number.isFinite(p.amountUsd) || p.amountUsd <= 0) throw new Error("amountUsd must be a positive number.");
        state.paddle.prices.push(p);
        return { result: p };
      }),
      "webhook.create": op(true, (a) => {
        const h = { id: `ntfset_${rand(8)}`, url: str(a.url, "url") };
        state.paddle.hooks.push(h);
        const secret = `pdl_ntfset_${rand(32)}`;
        state.handed.push({ service: "paddle", key: "webhook_secret" });
        return { result: { ...h, secret }, store: { webhook_secret: secret } };
      }),
    },
  };
  const resend: Provider = {
    id: "resend",
    ops: {
      "domain.verify": op(true, (a) => {
        const d = str(a.domain, "domain");
        state.resend.domains.push(d);
        return { result: { domain: d, records: [{ type: "TXT", name: `send.${d}`, content: "v=spf1 include:amazonses.com ~all" }, { type: "TXT", name: `resend._domainkey.${d}`, content: `p=${rand(40)}` }] } };
      }),
      "email.send": op(true, (a) => {
        state.resend.sent.push({ to: str(a.to, "to"), subject: str(a.subject, "subject"), text: str(a.text, "text") });
        return { result: { id: `em_${rand(8)}` } };
      }),
    },
  };
  const neon: Provider = {
    id: "neon",
    ops: {
      "project.create": op(true, (a) => {
        const p = { id: `proj_${rand(8)}`, name: str(a.name, "name") };
        state.neon.projects.push(p);
        const url = `postgres://owner:${rand(20)}@${p.id}.neon.example/db`;
        state.handed.push({ service: "neon", key: `dbUrl:${p.id}` });
        return { result: { ...p, connectionString: url }, store: { [`dbUrl:${p.id}`]: url } };
      }),
      "migration.run": op(true, (a) => {
        if (!state.neon.projects.some((p) => p.id === a.project)) throw new Error("No such project.");
        state.neon.migrations.push({ project: String(a.project), sql: str(a.sql, "sql") });
        return { result: { applied: state.neon.migrations.length } };
      }),
      "role.create": op(true, (a) => {
        if (!state.neon.projects.some((p) => p.id === a.project)) throw new Error("No such project.");
        const name = str(a.name, "name");
        state.neon.roles.push({ project: String(a.project), name, bypassRls: false });
        const url = `postgres://${name}:${rand(20)}@${a.project}-pooler.neon.example/db`;
        state.handed.push({ service: "neon", key: `appDbUrl:${a.project}` });
        return { result: { role: name, project: a.project, connectionString: url }, store: { [`appDbUrl:${a.project}`]: url } };
      }),
      "project.list": op(false, () => ({ result: state.neon.projects })),
    },
  };
  return { providers: [cloudflare, paddle, resend, neon], state };
}
