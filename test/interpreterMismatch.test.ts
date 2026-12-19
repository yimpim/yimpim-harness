/**
 * A wrong-Python install failure is the machine's, not the project's: it is recognised, a better Python is found or asked for, and the agent is told not to edit the project's
 * version constraint to fit the machine.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ENVIRONMENT_FAILURE_MARKER,
  findInterpreter,
  parseInterpreterMismatch,
  pathWithInterpreter,
  versionSatisfies,
  withInterpreterGuard,
  type FoundInterpreters,
  type InstallResult,
} from "../src/interpreterMismatch.js";
import { RETRY, SKIP, type AskPerson } from "../src/prerequisites.js";

const PIP_FAIL = "Processing C:\\proj\n  Preparing metadata (pyproject.toml): finished with status 'done'\nERROR: Package 'my-package' requires a different Python: 3.9.21 not in '>=3.11'\n";

describe("recognising the failure", () => {
  test("pip, poetry and uv word it differently", () => {
    assert.deepEqual(parseInterpreterMismatch(PIP_FAIL), { language: "python", found: "3.9.21", spec: ">=3.11" });
    assert.deepEqual(parseInterpreterMismatch("The currently activated Python version 3.9.21 is not supported by the project (^3.11)."), { language: "python", found: "3.9.21", spec: "^3.11" });
    assert.deepEqual(parseInterpreterMismatch("error: No interpreter found for Python >=3.11, <3.13 in managed installations or search path"), { language: "python", spec: ">=3.11,<3.13" });
  });
  test("other install failures are not this one", () => {
    for (const out of ["ERROR: Could not find a version that satisfies the requirement foo==9.9", "npm ERR! code E404", "ERROR: No matching distribution found for bar", ""]) {
      assert.equal(parseInterpreterMismatch(out), undefined, out);
    }
  });
});

describe("which versions meet a spec", () => {
  const cases: [string, string, boolean][] = [
    ["3.11.0", ">=3.11", true],
    ["3.9.21", ">=3.11", false],
    ["3.12.4", ">=3.11", true],
    ["3.9.21", ">=3.9,<3.10", true],
    ["3.11.5", ">=3.9,<3.10", false],
    ["3.11.5", "==3.11.*", true],
    ["3.12.0", "==3.11.*", false],
    ["3.11.5", "~=3.11", true],
    ["4.0.0", "~=3.11", false],
    ["3.11.5", "~=3.11.2", true],
    ["3.12.0", "~=3.11.2", false],
    ["3.11.5", "^3.11", true],
    ["4.0.0", "^3.11", false],
    ["3.11.9", "~3.11", true],
    ["3.12.0", "~3.11", false],
    ["3.12.1", ">=3.11,!=3.12.1", false],
    ["3.12.2", ">=3.11,!=3.12.1", true],
    ["3.10.0", "<3.11", true],
    ["3.11.0", "<3.11", false],
    ["3.9.21", ">=3.11, nonsense", false],
  ];
  for (const [version, spec, want] of cases) test(`${version} against ${spec} is ${want}`, () => assert.equal(versionSatisfies(version, spec), want));
});

describe("finding a Python on the machine", () => {
  const fake = (installed: Record<string, string>) => (bin: string, args: string[]): string | undefined => (args[0] === "--version" && installed[bin] ? `Python ${installed[bin]}\n` : undefined);

  test("the highest version that satisfies is chosen, and the newest overall is reported", () => {
    // the versioned programs are found by what is on PATH, not from a list in the harness
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "found-py-"));
    try {
      for (const f of ["python3.11", "python3.12"]) fs.writeFileSync(path.join(dir, f), "");
      const r = findInterpreter(">=3.11", { run: fake({ python: "3.9.21", "python3.11": "3.11.5", "python3.12": "3.12.1" }), env: { PATH: dir }, platform: "linux" });
      assert.equal(r.satisfying?.version, "3.12.1");
      assert.equal(r.newest?.version, "3.12.1");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  test("with nothing good enough, only the newest is reported", () => {
    const r = findInterpreter(">=3.11", { run: fake({ python: "3.9.21", python3: "3.9.21" }), env: {}, platform: "linux" });
    assert.equal(r.satisfying, undefined);
    assert.equal(r.newest?.version, "3.9.21");
  });
  test("on Windows the launcher's list of installs is read too", () => {
    const run = (bin: string, args: string[]): string | undefined => {
      if (bin === "py" && args[0] === "-0p") return " -V:3.11 *        C:\\Python311\\python.exe\n -V:3.9          C:\\Python39\\python.exe\n";
      if (args[0] === "--version") return bin === "C:\\Python311\\python.exe" ? "Python 3.11.9\n" : bin === "python" ? "Python 3.9.21\n" : undefined;
      return undefined;
    };
    const r = findInterpreter(">=3.11", { run, env: {}, platform: "win32" });
    assert.equal(r.satisfying?.bin, "C:\\Python311\\python.exe");
  });
  test("an interpreter goes first on PATH with its Scripts folder, and other variables are untouched", () => {
    const env = pathWithInterpreter({ PATH: "C:\\old", Path: "C:\\old2", KEEP: "1" } as NodeJS.ProcessEnv, path.join("C:\\Python311", "python.exe"));
    const keys = Object.keys(env).filter((k) => k.toUpperCase() === "PATH");
    assert.equal(keys.length, 1);
    assert.ok(String(env[keys[0]!]).startsWith(`C:\\Python311${path.delimiter}`) || String(env[keys[0]!]).startsWith("C:\\Python311"));
    assert.match(String(env[keys[0]!]), /Scripts/);
    assert.equal(env.KEEP, "1");
  });
});

describe("the guard around an install", () => {
  const ok = (output = "installed"): InstallResult => ({ ok: true, output });
  const bad = (output = "ERROR: something else broke"): InstallResult => ({ ok: false, output });
  const better: FoundInterpreters = { satisfying: { bin: "C:\\Python311\\python.exe", version: "3.11.9" }, newest: { bin: "C:\\Python311\\python.exe", version: "3.11.9" } };
  const only39: FoundInterpreters = { newest: { bin: "C:\\Python39\\python.exe", version: "3.9.21" } };
  const noAsk: AskPerson = async () => {
    throw new Error("nobody should be asked");
  };

  test("a success, and a failure that is something else, pass straight through without a question", async () => {
    const calls: string[] = [];
    const guard = withInterpreterGuard(async (c) => (calls.push(c), c === "good" ? ok() : bad()), { ask: noAsk, find: () => only39 });
    assert.deepEqual(await guard("good", "."), ok());
    assert.deepEqual(await guard("other", "."), bad());
    assert.equal(calls.length, 2);
  });

  test("when a Python that meets the spec is already on the machine, the install is run again with it first on PATH, and nobody is asked", async () => {
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    const run = async (_c: string, _cwd: string, env?: NodeJS.ProcessEnv): Promise<InstallResult> => (envs.push(env), env ? ok("installed with 3.11") : bad(PIP_FAIL));
    const guard = withInterpreterGuard(run, { ask: noAsk, find: () => better });
    const result = await guard("pip install .", ".");
    assert.deepEqual(result, ok("installed with 3.11"));
    assert.equal(envs.length, 2);
    const pathKey = Object.keys(envs[1]!).find((k) => k.toUpperCase() === "PATH")!;
    assert.ok(String(envs[1]![pathKey]).startsWith("C:\\Python311"));
  });

  test("when there is none, the person is asked to install one and tap Retry; once it is there the install runs with it", async () => {
    const asked: string[] = [];
    let looks = 0;
    const find = (): FoundInterpreters => (++looks <= 2 ? only39 : better); // the first look, then the check on the pause, then after the install
    const ask: AskPerson = async (q) => (asked.push(q), RETRY);
    let installs = 0;
    const run = async (_c: string, _cwd: string, env?: NodeJS.ProcessEnv): Promise<InstallResult> => (++installs, env ? ok("installed") : bad(PIP_FAIL));
    // a real person takes time; an answer that comes back at once three times running is treated as a machine answering
    const slow: AskPerson = async (q, f, k, o) => (await new Promise((r) => setTimeout(r, 450)), ask(q, f, k, o));
    const guard = withInterpreterGuard(run, { ask: slow, find });
    const result = await guard("pip install .", ".");
    assert.equal(result.ok, true);
    assert.equal(asked.length, 1);
    assert.match(asked[0]!, /Missing dependency or unreachable service: Python >=3\.11/);
    assert.match(asked[0]!, /the newest Python found is 3\.9\.21/);
    assert.match(asked[0]!, /tap Retry/);
    assert.equal(installs, 2);
  });

  test("a Skip hands the failure back as the machine's, with the instruction not to touch the version constraint, and is not asked again", async () => {
    let asks = 0;
    const ask: AskPerson = async () => (asks++, SKIP);
    const guard = withInterpreterGuard(async () => bad(PIP_FAIL), { ask, find: () => only39 });
    const first = await guard("pip install .", ".");
    assert.equal(first.ok, false);
    assert.ok(first.output.includes(ENVIRONMENT_FAILURE_MARKER));
    assert.match(first.output, /do NOT change requires-python/);
    assert.match(first.output, /Python >=3\.11/);
    assert.match(first.output, /flag_manual_step/);
    assert.match(first.output, /ERROR: Package 'my-package' requires a different Python/);
    const second = await guard("pip install .", ".");
    assert.ok(second.output.includes(ENVIRONMENT_FAILURE_MARKER));
    assert.equal(asks, 1);
  });
});
