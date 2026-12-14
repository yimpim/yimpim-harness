/**
 * Every task depends on git: verification, checkpoints, auto-commit and the branch check. A project without a repository (never
 * initialized, or its .git removed while a session is open) gets one, with the current state as its baseline commit.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Kept out of the first commit: vendor and build output would bloat every later diff, and a stray secret would be in history
// for good. The same sensitive-file patterns as config.ts's safety.blockedFilePatterns (config is not loaded this early).
const STARTER_GITIGNORE = [
  "node_modules/", "dist/", "build/", ".venv/", "venv/", "__pycache__/", ".agent/", ".DS_Store",
  ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.keystore", "*.jks",
  "id_rsa", "id_ed25519",
];

/** Returns true when a repository had to be created. Throws when git cannot create one. */
export async function ensureGitRepo(repoRoot: string, log: (line: string) => void = (l) => console.log(l)): Promise<boolean> {
  if (fs.existsSync(path.join(repoRoot, ".git"))) return false;
  log(`\n[GIT] "${repoRoot}" is not a git repository yet — initializing one automatically`);
  log(`[GIT] (verification, checkpoints and auto-commit all depend on it).`);
  const run = (gitArgs: string[]) => execFileAsync("git", gitArgs, { cwd: repoRoot });

  const gitignorePath = path.join(repoRoot, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, STARTER_GITIGNORE.join("\n") + "\n", "utf-8");
    log(`[GIT] Wrote a starter .gitignore (node_modules, build output, .agent/, secrets, etc.)`);
  }

  await run(["init"]);
  await run(["add", "-A"]);
  const message = ["commit", "--allow-empty", "-m", "Initial commit (auto-created by yimpim)"];
  try {
    await run(message);
  } catch {
    // A fresh machine may have no git identity at all: a throwaway one, for this commit only.
    await run(["-c", "user.name=yimpim", "-c", "user.email=yimpim@localhost", ...message]);
  }
  log(`[GIT] ✓ Initialized and committed the current state as a baseline.\n`);
  return true;
}
