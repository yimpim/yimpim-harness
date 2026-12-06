/**
 * The secret scan for what the studio makes: a folder (a generated app, its logs) is read for any stored secret written out, and for the shapes real tokens have, so a
 * token that ended up in a file is found before the file is shared, committed or deployed.
 */
import fs from "node:fs";
import path from "node:path";

const SKIP = new Set(["node_modules", ".git"]);
const TEXT = /\.(js|mjs|cjs|ts|tsx|jsx|json|html?|css|md|txt|env|ya?ml|toml|log|jsonl|sql|svg)$/i;

/** The shapes of real credentials: a live or test payment key, an email key, a database URL with a password, a private key. */
const SHAPES: { name: string; re: RegExp }[] = [
  { name: "a payment key", re: /\b(sk|rk)_(live|test)_[A-Za-z0-9]{16,}/ },
  { name: "a payment webhook secret", re: /\bpdl_(ntfset|sdbx)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9]{16,}/ },
  { name: "an email service key", re: /\bre_[A-Za-z0-9_]{20,}/ },
  { name: "a database URL with a password", re: /postgres(ql)?:\/\/[^:\s/]+:[^@\s]+@/i },
  { name: "a private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "an access token", re: /\b(ghp|gho|ghs)_[A-Za-z0-9]{30,}|\bsk-or-[A-Za-z0-9-]{20,}/ },
];

export interface Finding {
  file: string;
  what: string;
}

/** The same check for one text held in memory (a file about to be deployed): what it contains, by name. */
export function scanText(text: string, stored: readonly string[] = []): string[] {
  const out: string[] = [];
  if (stored.some((s) => s.length >= 8 && text.includes(s))) out.push("a stored secret");
  for (const s of SHAPES) if (s.re.test(text)) out.push(s.name);
  return out;
}

export function scanForSecrets(dir: string, stored: readonly string[] = []): Finding[] {
  const out: Finding[] = [];
  const walk = (d: string, depth: number): void => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && depth < 8) walk(full, depth + 1);
        continue;
      }
      if (!TEXT.test(e.name) && e.name !== ".env") continue;
      let text = "";
      try {
        if (fs.statSync(full).size > 2_000_000) continue;
        text = fs.readFileSync(full, "utf8");
      } catch {
        continue;
      }
      if (stored.some((s) => s.length >= 8 && text.includes(s))) out.push({ file: path.relative(dir, full), what: "a stored secret" });
      for (const s of SHAPES) if (s.re.test(text)) out.push({ file: path.relative(dir, full), what: s.name });
    }
  };
  walk(dir, 0);
  return out;
}
