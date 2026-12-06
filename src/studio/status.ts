/**
 * `yimpim studio status`: which services are connected, whether the secrets file is closed to everyone but its owner, and whether a key is missing, still a placeholder, or
 * for the wrong mode. It reports names and yes/no only: a value is never printed.
 */
import fs from "node:fs";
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

export function studioCommand(args: string[]): number {
  const sub = args[0] ?? "status";
  if (sub !== "status") {
    console.error("Usage: yimpim studio status");
    return 2;
  }
  let store: SecretStore;
  try {
    store = new SecretStore();
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
  const { lines, ok } = studioStatus(store, new KillSwitch(store.file.replace(/secrets\.json$/, "KILL")));
  const mark = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]" };
  for (const l of lines) console.log(`${mark[l.level]} ${l.text}`);
  console.log(ok ? "\nAll green." : "\nNot ready: fix the lines marked FAIL.");
  return ok ? 0 : 1;
}
