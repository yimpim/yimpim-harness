/** A dirty file keeps its name; a build request does not read whole files for nothing; pages and styles reach the Planner. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dirtyPathsOf } from "../src/porcelain.js";
import { candidateTargets } from "../src/targetPick.js";
import { checkRequirements, type Msg, type Requirement } from "../src/existence.js";

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "three-"));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

test("the first unstaged file keeps its first letter, from real git output that was trimmed", () => {
  const dir = project({ "QA_REVIEW.md": "one", "src/a b.ts": "one" });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir }).toString();
  git("init", "-q");
  git("add", ".");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x");
  fs.writeFileSync(path.join(dir, "QA_REVIEW.md"), "two");
  fs.writeFileSync(path.join(dir, "src/a b.ts"), "two");
  const raw = git("status", "--porcelain=v1", "--untracked-files=all");
  assert.deepEqual(dirtyPathsOf(raw.trim()).sort(), ["QA_REVIEW.md", "src/a b.ts"]);
  assert.deepEqual(dirtyPathsOf(raw).sort(), ["QA_REVIEW.md", "src/a b.ts"]);
  assert.deepEqual(dirtyPathsOf("R  old.ts -> new.ts\n?? n.ts\nMM both.ts"), ["old.ts", "new.ts", "n.ts", "both.ts"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("pages, styles and settings are handed on; lock files and notes are not", () => {
  const dir = project({ "index.html": "", "styles.css": "", "app.json": "{}", "src/a.ts": "", "package-lock.json": "{}", "NOTES.md": "" });
  const read = ["index.html", "styles.css", "app.json", "src/a.ts", "package-lock.json", "NOTES.md", 'search:"about"'];
  assert.deepEqual(candidateTargets(read, dir), ["index.html", "styles.css", "app.json", "src/a.ts"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("whole files are read for a build request only when something suggests it exists; an audit always reads them", async () => {
  const dir = project({ "src/LoginScreen.tsx": "export function LoginScreen() { signInWithEmail(); }\n".repeat(3) });
  const requirements: Requirement[] = [{ id: "R1", text: "Users can sign in with email", terms: ["LoginScreen", "signInWithEmail"] }];
  const calls = async (thorough: boolean, verdict: object) => {
    let count = 0;
    await checkRequirements({ repoRoot: dir, requirements, thorough, call: async (_m: Msg[]) => (count++, JSON.stringify({ results: [{ id: "R1", ...verdict }] })) });
    return count;
  };
  const nothing = { verdict: "unclear", note: "cannot tell" };
  assert.ok((await calls(true, nothing)) > (await calls(false, nothing)), "a build request skips the whole-file round");
  const claimed = { verdict: "built", note: "yes", evidence: [{ file: "src/LoginScreen.tsx", quote: "not really in the file at all" }] };
  assert.equal(await calls(false, claimed), await calls(true, claimed), "an unproven built claim is still looked at properly");
  fs.rmSync(dir, { recursive: true, force: true });
});
