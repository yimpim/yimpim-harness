/**
 * Retry must see a program installed (or put on PATH) while the harness is running: the PATH is read afresh from the registry on Windows, this process's own entries keep their
 * place (an active Conda environment wins over a system Python), and what was added is said.
 */
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyRefreshedPath, refreshedEnv } from "../src/capabilities.js";
import { awaitPrerequisite, RETRY } from "../src/prerequisites.js";

const win = process.platform === "win32";
const saved = { PATH: process.env.PATH, Path: process.env.Path };
afterEach(() => {
  if (saved.PATH === undefined) delete process.env.PATH;
  else process.env.PATH = saved.PATH;
  if (saved.Path === undefined) delete process.env.Path;
  else process.env.Path = saved.Path;
});
const listOf = (env: NodeJS.ProcessEnv): string[] => String(env.Path ?? env.PATH ?? "").split(path.delimiter);
const keyOf = (env: NodeJS.ProcessEnv): string => Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";

describe("the PATH read again on Retry", () => {
  test("on Windows the machine's and the user's folders come from the registry, even when this process started without them", { skip: !win }, () => {
    const only = fs.mkdtempSync(path.join(os.tmpdir(), "only-"));
    try {
      for (const k of Object.keys(process.env)) if (k.toUpperCase() === "PATH") delete process.env[k];
      process.env.Path = only;
      const list = listOf(refreshedEnv({ Path: only })).map((d) => d.toLowerCase());
      assert.ok(list.some((d) => d.endsWith("system32")), "the machine's PATH was read from the registry");
      assert.ok(list.length > 3, `the registry added its folders (got ${list.length})`);
    } finally {
      fs.rmSync(only, { recursive: true, force: true });
    }
  });

  test("this process's own entries keep their place ahead of what the registry adds (an active Conda environment is not displaced)", () => {
    const first = fs.mkdtempSync(path.join(os.tmpdir(), "first-"));
    const second = fs.mkdtempSync(path.join(os.tmpdir(), "second-"));
    try {
      process.env[keyOf(process.env)] = [first, second].join(path.delimiter);
      const list = listOf(refreshedEnv({ PATH: second }));
      assert.equal(list[0], first);
      assert.equal(list[1], second);
      assert.equal(list.length, new Set(list.map((d) => d.toLowerCase())).size, "no folder twice");
    } finally {
      fs.rmSync(first, { recursive: true, force: true });
      fs.rmSync(second, { recursive: true, force: true });
    }
  });

  test("outside Windows the usual user bin folders that exist are added at the end", { skip: win }, () => {
    process.env.PATH = "/nonexistent-only";
    const list = listOf(refreshedEnv({ PATH: "/nonexistent-only" }));
    const usual = [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter((d) => fs.existsSync(d));
    for (const d of usual) assert.ok(list.includes(d), d);
    assert.equal(list[0], "/nonexistent-only");
  });

  test("applyRefreshedPath puts it on this process and reports only what is new", () => {
    const extra = fs.mkdtempSync(path.join(os.tmpdir(), "extra-"));
    try {
      const before = new Set(listOf(process.env).map((d) => d.toLowerCase()).filter(Boolean));
      const again = applyRefreshedPath();
      const after = new Set(listOf(process.env).map((d) => d.toLowerCase()));
      for (const d of before) assert.ok(after.has(d), `${d} was dropped`);
      process.env[keyOf(process.env)] = `${process.env[keyOf(process.env)] ?? ""}${path.delimiter}${extra}`;
      assert.ok(!applyRefreshedPath().includes(extra), "a folder already on PATH is not reported as new");
      assert.ok(Array.isArray(again));
    } finally {
      fs.rmSync(extra, { recursive: true, force: true });
    }
  });

  test("a Retry says the PATH was re-read, and finds a program put on it meanwhile", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-"));
    const name = "yimpim-retry-tool";
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      let installed = false;
      const out = await awaitPrerequisite(
        { kind: "program", name },
        {
          ask: async () => {
            if (!installed) {
              fs.writeFileSync(path.join(dir, win ? `${name}.cmd` : name), win ? "@echo off\r\n" : "#!/bin/sh\n", { mode: 0o755 });
              process.env[keyOf(process.env)] = `${process.env[keyOf(process.env)] ?? ""}${path.delimiter}${dir}`; // what an installer's change to PATH looks like after the re-read
              installed = true;
            }
            await new Promise((r) => setTimeout(r, 450)); // a person takes a moment
            return RETRY;
          },
        }
      );
      assert.equal(out.available, true);
      assert.ok(lines.some((l) => /PATH re-read before checking again/.test(l)), lines.join("\n"));
    } finally {
      console.log = log;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
