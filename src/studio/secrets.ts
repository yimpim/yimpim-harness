/**
 * The studio's secrets: the tokens the harness is given for the services it sets up (hosting, email, payments, a database). They live in one file in the person's own
 * home folder, readable only by them, and never inside a project folder, a repo, a generated app or a log. Nothing here ever returns a value to a caller that did not ask for
 * that exact one by name, and listing shows only which services are connected.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface SecretsFile {
  version: 1;
  providers: Record<string, Record<string, string>>;
}

/** Where the secrets live: ~/.yimpim/secrets.json (YIMPIM_HOME replaces the home folder, for tests). */
export function secretsPath(home: string = process.env.YIMPIM_HOME || os.homedir()): string {
  return path.join(home, ".yimpim", "secrets.json");
}

/** A file inside a git repo or a project is not a safe place: anything in a project can be committed, shared or read by a build. */
export function insideProject(file: string): string | null {
  let dir = path.dirname(path.resolve(file));
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Leaves the file to its owner alone: mode 0600 on Linux and macOS, only the current user on Windows. */
export function lockdown(file: string): void {
  if (process.platform === "win32") {
    const user = os.userInfo().username;
    execFileSync("icacls", [file, "/inheritance:r", "/grant:r", `${user}:(F)`], { stdio: "ignore", windowsHide: true });
  } else {
    fs.chmodSync(file, 0o600);
  }
}

/** Whether nobody but the owner can read the file. */
export function isLocked(file: string): boolean {
  if (process.platform === "win32") {
    try {
      const out = execFileSync("icacls", [file], { encoding: "utf8", windowsHide: true });
      return !/(Everyone|BUILTIN\\Users|Authenticated Users|\\Users:)/i.test(out);
    } catch {
      return false;
    }
  }
  return (fs.statSync(file).mode & 0o077) === 0;
}

export class SecretStore {
  constructor(readonly file: string = secretsPath()) {
    const inside = insideProject(file);
    if (inside) throw new Error(`The secrets file may not be inside a project (${inside}). Keep it in your home folder.`);
  }

  private read(): SecretsFile {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as SecretsFile;
      if (parsed && parsed.version === 1 && parsed.providers && typeof parsed.providers === "object") return parsed;
    } catch {
      // no file yet, or one that is not ours
    }
    return { version: 1, providers: {} };
  }

  private write(data: SecretsFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    lockdown(tmp);
    fs.renameSync(tmp, this.file);
    lockdown(this.file);
  }

  /** Whether the file is private to its owner. */
  isPrivate(): boolean {
    return !fs.existsSync(this.file) || isLocked(this.file);
  }

  set(provider: string, key: string, value: string): void {
    if (!/^[a-z][a-z0-9_-]*$/i.test(provider) || !/^[A-Za-z0-9_.:-]+$/.test(key)) throw new Error("A provider and key name use letters, digits and - _ . : only.");
    const data = this.read();
    data.providers[provider] = { ...(data.providers[provider] ?? {}), [key]: value };
    this.write(data);
  }

  get(provider: string, key: string): string | undefined {
    return this.read().providers[provider]?.[key];
  }

  /** Every value held for a service, for the one call that needs them. */
  credentials(provider: string): Record<string, string> {
    return { ...(this.read().providers[provider] ?? {}) };
  }

  /** Which services are connected: names only. */
  connected(): string[] {
    return Object.entries(this.read().providers).filter(([, v]) => Object.keys(v).length > 0).map(([k]) => k).sort();
  }

  /** Removes everything held for a service (or all of them): the access is gone from this computer; the token should also be revoked at the provider. */
  revoke(provider?: string): void {
    const data = this.read();
    if (provider) delete data.providers[provider];
    else data.providers = {};
    this.write(data);
  }

  /** Every stored value long enough to be a secret, so logs and scans can look for them. */
  values(): string[] {
    return Object.values(this.read().providers).flatMap((p) => Object.values(p)).filter((v) => typeof v === "string" && v.length >= 8);
  }
}

/** Replaces every stored secret in a text. */
export function mask(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) if (s) out = out.split(s).join("[secret]");
  return out;
}
