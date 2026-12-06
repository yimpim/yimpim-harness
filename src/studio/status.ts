/**
 * `yimpim studio status`: which services are connected, whether the secrets file is closed to everyone but its owner, and whether a key is missing, still a placeholder, or
 * for the wrong mode. It reports names and yes/no only: a value is never printed.
 */
import fs from "node:fs";
import path from "node:path";
import { AuditLog } from "./audit.js";
import { cloudflareProvider } from "./cloudflare.js";
import { Gateway } from "./gateway.js";
import { KillSwitch } from "./killSwitch.js";
import { insideProject, isLocked, SecretStore } from "./secrets.js";

/** What each service needs, and what may stay empty until the studio fills it in. */
const NEEDS: Record<string, { required: string[]; optional?: string[] }> = {
  cloudflare: { required: ["account_id", "api_token"] },
  paddle: { required: ["api_key", "client_token", "environment"], optional: ["webhook_secret"] },
  resend: { required: ["api_key"] },
  neon: { required: ["database_url", "direct_url"] },
};

const placeholder = (v: string | undefined): boolean => !v || v.trim() === "" || /^\.{3}$|\.\.\.$|^<.*>$|^your[_-]/i.test(v.trim());

export interface StatusLine {
  level: "ok" | "warn" | "fail";
  text: string;
}

export function studioStatus(store: SecretStore, kill?: KillSwitch): { lines: StatusLine[]; ok: boolean } {
  const lines: StatusLine[] = [];
  const add = (level: StatusLine["level"], text: string): void => void lines.push({ level, text });
  add("ok", `File: ${store.file}`);
  if (!fs.existsSync(store.file)) {
    add("fail", "The secrets file does not exist.");
    return { lines, ok: false };
  }
  const project = insideProject(store.file);
  add(project ? "fail" : "ok", project ? `Inside a project (${project}): move it to your home folder.` : "Outside every project folder");
  add(isLocked(store.file) ? "ok" : "fail", isLocked(store.file) ? "Readable by your user only" : "Other users can read it");
  let held: Record<string, Record<string, string>> = {};
  try {
    for (const name of store.connected()) held[name] = store.credentials(name);
  } catch (err) {
    add("fail", (err as Error).message);
    return { lines, ok: false };
  }
  for (const [name, need] of Object.entries(NEEDS)) {
    const cred = held[name];
    if (!cred) {
      add("fail", `${name}: not connected`);
      continue;
    }
    const missing = need.required.filter((k) => placeholder(cred[k]));
    const optionalEmpty = (need.optional ?? []).filter((k) => placeholder(cred[k]));
    if (missing.length) add("fail", `${name}: missing or still a placeholder: ${missing.join(", ")}`);
    else add("ok", `${name}: connected (${Object.keys(cred).length} values)${optionalEmpty.length ? `; empty for now: ${optionalEmpty.join(", ")}` : ""}`);
  }
  const paddle = held.paddle;
  if (paddle && !placeholder(paddle.api_key)) {
    const sandboxKey = paddle.api_key!.startsWith("pdl_sdbx_");
    if (paddle.environment !== "sandbox" || !sandboxKey) add("fail", `paddle: this must be the sandbox (environment is "${paddle.environment ?? ""}", key ${sandboxKey ? "is" : "is not"} a sandbox key). The studio never holds a live key.`);
    else add("ok", "paddle: sandbox only");
  }
  const extra = Object.keys(held).filter((k) => !(k in NEEDS));
  if (extra.length) add("warn", `Other services stored (not used yet): ${extra.join(", ")}`);
  const stopped = kill?.engaged();
  add(stopped ? "warn" : "ok", stopped ? `Kill switch is ENGAGED: ${stopped}` : "Kill switch is off");
  return { lines, ok: lines.every((l) => l.level !== "fail") };
}

/** `yimpim studio verify cloudflare`: asks Cloudflare, through the gateway (so it is logged), whether the token is good and what it can reach. Reads only. */
async function verifyCloudflare(store: SecretStore): Promise<number> {
  const home = path.dirname(store.file);
  const gw = new Gateway({ providers: [cloudflareProvider()], store, audit: new AuditLog(path.join(home, "audit.log"), () => store.values()), kill: new KillSwitch(path.join(home, "KILL")) });
  const r = await gw.call("cloudflare", "account.verify");
  if (!r.ok) {
    console.log(`[FAIL] ${r.reason}`);
    return 1;
  }
  const out = r.result as { tokenStatus: string; checkedAs: string; ok: boolean; access: { what: string; ok: boolean; detail: string; warn?: boolean }[] };
  console.log(`[${out.tokenStatus === "active" ? "ok" : "FAIL"}]   token: ${out.tokenStatus} (checked as ${out.checkedAs} token)`);
  for (const a of out.access) console.log(`[${a.warn ? "warn" : a.ok ? "ok" : "FAIL"}]${a.warn ? " " : "  "} ${a.what}: ${a.detail}`);
  console.log(out.ok ? "\nCloudflare is ready." : "\nNot ready: fix the lines marked FAIL (the token is missing that permission).");
  return out.ok ? 0 : 1;
}

export async function studioCommand(args: string[]): Promise<number> {
  const sub = args[0] ?? "status";
  if (sub !== "status" && !(sub === "verify" && args[1] === "cloudflare")) {
    console.error("Usage: yimpim studio status | yimpim studio verify cloudflare");
    return 2;
  }
  let store: SecretStore;
  try {
    store = new SecretStore();
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
  if (sub === "verify") return verifyCloudflare(store);
  const { lines, ok } = studioStatus(store, new KillSwitch(store.file.replace(/secrets\.json$/, "KILL")));
  const mark = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]" };
  for (const l of lines) console.log(`${mark[l.level]} ${l.text}`);
  console.log(ok ? "\nAll green." : "\nNot ready: fix the lines marked FAIL.");
  return ok ? 0 : 1;
}
