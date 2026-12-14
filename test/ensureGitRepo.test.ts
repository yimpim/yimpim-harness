/** A project without a repository gets one with a baseline commit, so the branch check has a HEAD to read. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureGitRepo } from "../src/ensureGitRepo.js";

const branch = (cwd: string) => execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" }).trim();

test("creates a repository with a commit, again after .git is removed, and leaves an existing one alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-ensuregit-"));
  try {
    assert.equal(await ensureGitRepo(dir, () => {}), true, "an empty folder gets a repository");
    assert.ok(branch(dir).length > 0, "HEAD resolves");
    assert.equal(await ensureGitRepo(dir, () => {}), false);
    fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
    assert.equal(await ensureGitRepo(dir, () => {}), true, "recreated after being removed");
    assert.ok(branch(dir).length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
