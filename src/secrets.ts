/**
 * API key storage.
 *
 * Prefers the OS credential store so the key never sits in a plaintext file:
 *   Windows  - Credential Manager, via PowerShell + DPAPI
 *   macOS    - Keychain, via `security`
 *   Linux    - Secret Service, via `secret-tool`
 *
 * Falls back to ~/.yimpim/credentials with 0600 permissions when no store is
 * available (headless Linux, minimal containers). The fallback is reported
 * honestly rather than silently.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** One saved credential: where it lives in each credential store, and the environment variable that overrides it. */
export interface SecretSlot {
  /** The service name in the macOS Keychain and Linux Secret Service. */
  service: string;
  /** The Windows DPAPI blob in ~/.yimpim. */
  dpapiFile: string;
  /** The line in the owner-only fallback file, and the environment variable that overrides the saved key. */
  variable: string;
  /** What the Linux keyring calls it. */
  label: string;
  /** What a person calls it, in messages. */
  name: string;
}

export const OPENROUTER_SLOT: SecretSlot = { service: "yimpim-openrouter", dpapiFile: "credential.dpapi", variable: "OPENROUTER_API_KEY", label: "YIMPIM OpenRouter key", name: "OpenRouter key" };
/** The Brave Search key the venture runner uses. Kept apart from the OpenRouter key: neither can overwrite or remove the other. */
export const BRAVE_SLOT: SecretSlot = { service: "yimpim-brave", dpapiFile: "credential-brave.dpapi", variable: "BRAVE_API_KEY", label: "YIMPIM Brave Search key", name: "Brave Search key" };

const ACCOUNT = "default";

export type SecretBackend = "keychain" | "credential-manager" | "secret-service" | "file" | "env";

export interface SecretStatus {
  present: boolean;
  backend?: SecretBackend;
  detail: string;
}

function yimpimDir(): string {
  return path.join(os.homedir(), ".yimpim");
}

function credentialFile(): string {
  return path.join(yimpimDir(), "credentials");
}

function run(bin: string, args: string[], input?: string): string {
  return execFileSync(bin, args, {
    encoding: "utf-8",
    input,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 15_000,
  });
}

function has(bin: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [bin], {
      stdio: "ignore",
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ Windows

/** DPAPI-encrypt to a per-user blob; only this Windows account can read it. */
function winStore(slot: SecretSlot, secret: string): boolean {
  const target = path.join(yimpimDir(), slot.dpapiFile);
  const ps = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b=[System.Text.Encoding]::UTF8.GetBytes($env:YIMPIM_SECRET_IN)
$e=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')
[System.IO.File]::WriteAllBytes($env:YIMPIM_SECRET_PATH,$e)
`;
  try {
    fs.mkdirSync(yimpimDir(), { recursive: true });
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      stdio: "ignore",
      timeout: 20_000,
      env: { ...process.env, YIMPIM_SECRET_IN: secret, YIMPIM_SECRET_PATH: target },
    });
    return fs.existsSync(target);
  } catch {
    return false;
  }
}

function winLoad(slot: SecretSlot): string | undefined {
  const target = path.join(yimpimDir(), slot.dpapiFile);
  if (!fs.existsSync(target)) return undefined;
  const ps = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$e=[System.IO.File]::ReadAllBytes($env:YIMPIM_SECRET_PATH)
$b=[System.Security.Cryptography.ProtectedData]::Unprotect($e,$null,'CurrentUser')
[System.Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($b))
`;
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 20_000,
      env: { ...process.env, YIMPIM_SECRET_PATH: target },
    });
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------- the owner-only fallback file

/** The fallback file holds one NAME=value line for each saved key, so saving or removing one never touches another. */
export function readCredentialLines(): string[] {
  try {
    return fs.readFileSync(credentialFile(), "utf-8").split(/\r?\n/).filter((l) => l.trim().length > 0);
  } catch {
    return [];
  }
}

export function writeCredentialLines(lines: string[]): void {
  const file = credentialFile();
  if (lines.length === 0) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {}
    return;
  }
  fs.mkdirSync(yimpimDir(), { recursive: true });
  fs.writeFileSync(file, `${lines.join("\n")}\n`, { encoding: "utf-8", mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
}

export const withoutVariable = (lines: string[], variable: string): string[] => lines.filter((l) => !l.startsWith(`${variable}=`));

// -------------------------------------------------------------------- Store

/** Saves a key to the best credential store this machine has. */
export function storeSecret(slot: SecretSlot, secret: string): SecretBackend {
  fs.mkdirSync(yimpimDir(), { recursive: true });

  if (process.platform === "darwin" && has("security")) {
    try {
      try {
        run("security", ["delete-generic-password", "-s", slot.service, "-a", ACCOUNT]);
      } catch {}
      run("security", ["add-generic-password", "-s", slot.service, "-a", ACCOUNT, "-w", secret]);
      return "keychain";
    } catch {}
  }

  if (process.platform === "win32" && winStore(slot, secret)) return "credential-manager";

  if (process.platform === "linux" && has("secret-tool")) {
    try {
      run("secret-tool", ["store", `--label=${slot.label}`, "service", slot.service, "account", ACCOUNT], secret);
      return "secret-service";
    } catch {}
  }

  // Fallback: owner-only file.
  writeCredentialLines([...withoutVariable(readCredentialLines(), slot.variable), `${slot.variable}=${secret}`]);
  return "file";
}

/** Every backend except the environment variable: the actual saved credential. */
export function loadStoredSecret(slot: SecretSlot): { key?: string; backend?: SecretBackend } {
  if (process.platform === "darwin" && has("security")) {
    try {
      const out = run("security", ["find-generic-password", "-s", slot.service, "-a", ACCOUNT, "-w"]);
      if (out.trim()) return { key: out.trim(), backend: "keychain" };
    } catch {}
  }

  if (process.platform === "win32") {
    const k = winLoad(slot);
    if (k) return { key: k, backend: "credential-manager" };
  }

  if (process.platform === "linux" && has("secret-tool")) {
    try {
      const out = run("secret-tool", ["lookup", "service", slot.service, "account", ACCOUNT]);
      if (out.trim()) return { key: out.trim(), backend: "secret-service" };
    } catch {}
  }

  const line = readCredentialLines().find((l) => l.startsWith(`${slot.variable}=`));
  if (line) {
    const value = line.slice(slot.variable.length + 1).trim();
    if (value) return { key: value, backend: "file" };
  }

  return {};
}

/** An explicit environment variable always wins, for CI and one-off overrides; otherwise the saved key. */
export function loadSecret(slot: SecretSlot): { key?: string; backend?: SecretBackend } {
  const fromEnv = process.env[slot.variable]?.trim();
  if (fromEnv) return { key: fromEnv, backend: "env" };
  return loadStoredSecret(slot);
}

/** Removes one saved key from every store, leaving the other keys alone. */
export function clearSecret(slot: SecretSlot): void {
  try {
    if (process.platform === "darwin") run("security", ["delete-generic-password", "-s", slot.service, "-a", ACCOUNT]);
  } catch {}
  try {
    if (process.platform === "linux") run("secret-tool", ["clear", "service", slot.service, "account", ACCOUNT]);
  } catch {}
  try {
    const blob = path.join(yimpimDir(), slot.dpapiFile);
    if (fs.existsSync(blob)) fs.unlinkSync(blob);
  } catch {}
  try {
    const lines = readCredentialLines();
    const kept = withoutVariable(lines, slot.variable);
    if (kept.length !== lines.length) writeCredentialLines(kept);
  } catch {}
}

export function storeApiKey(secret: string): SecretBackend {
  return storeSecret(OPENROUTER_SLOT, secret);
}

export function loadApiKey(): { key?: string; backend?: SecretBackend } {
  // An explicit environment variable always wins, for CI and one-off overrides.
  if (process.env.OPENROUTER_API_KEY) return { key: process.env.OPENROUTER_API_KEY, backend: "env" };
  return loadStoredKey();
}

/** Every backend except the environment variable — the actual saved credential. */
export function loadStoredKey(): { key?: string; backend?: SecretBackend } {
  return loadStoredSecret(OPENROUTER_SLOT);
}

/**
 * Detects the trap that turns "I rotated my key" into a recurring mystery:
 * OPENROUTER_API_KEY always wins over the credential store (by design, for
 * CI/one-off overrides), so a stale value left behind in a shell — e.g. from
 * `$env:OPENROUTER_API_KEY = ...`, or a `setx`/System Properties entry that
 * was later cleared without a reboot — keeps silently overriding a correctly
 * rotated key, since Windows does not retroactively purge an already-running
 * session's inherited environment when the registry value changes. Every
 * later call still 401s no matter how many times the "real" key is rotated.
 */
export function detectStaleEnvKey(): { envPreview: string; storedBackend: SecretBackend; storedPreview: string } | undefined {
  const envKey = process.env.OPENROUTER_API_KEY;
  if (!envKey) return undefined;

  const stored = loadStoredKey();
  if (!stored.key || stored.key === envKey) return undefined;

  const preview = (k: string) => (k.length > 12 ? `${k.slice(0, 8)}…${k.slice(-4)}` : "***");
  return { envPreview: preview(envKey), storedBackend: stored.backend!, storedPreview: preview(stored.key) };
}

export function clearApiKey(): void {
  clearSecret(OPENROUTER_SLOT);
}

// ------------------------------------------------------------------ the Brave Search key

export const storeBraveKey = (secret: string): SecretBackend => storeSecret(BRAVE_SLOT, secret);
export const loadBraveKey = (): { key?: string; backend?: SecretBackend } => loadSecret(BRAVE_SLOT);
export const loadStoredBraveKey = (): { key?: string; backend?: SecretBackend } => loadStoredSecret(BRAVE_SLOT);
export const clearBraveKey = (): void => clearSecret(BRAVE_SLOT);

export function describeBackend(b?: SecretBackend): string {
  switch (b) {
    case "keychain": return "macOS Keychain";
    case "credential-manager": return "Windows Credential Manager (DPAPI, this user only)";
    case "secret-service": return "Linux Secret Service";
    case "file": return `file ${credentialFile()} (owner-only)`;
    case "env": return "environment variable";
    default: return "not stored";
  }
}

export function braveKeyStatus(): SecretStatus {
  const { key, backend } = loadBraveKey();
  return {
    present: Boolean(key),
    backend,
    detail: key ? (backend === "env" ? "BRAVE_API_KEY environment variable" : describeBackend(backend)) : "no Brave Search key saved",
  };
}

export function apiKeyStatus(): SecretStatus {
  const { key, backend } = loadApiKey();
  return {
    present: Boolean(key),
    backend,
    detail: key ? describeBackend(backend) : "no API key saved yet",
  };
}

export { yimpimDir };
