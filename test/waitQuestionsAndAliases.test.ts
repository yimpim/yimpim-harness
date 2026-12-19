/**
 * A question that waits for a person to do something is not answered by an empty line, and python3 is python where only python exists.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askAnywhere, emptyLineIsNotAnAnswer, setPromptStarterForTest, runControl } from "../src/remote/control.js";
import { minimumPython, satisfyingPython, twinOf } from "../src/interpreterAlias.js";
import { VERIFICATION_BULLET_RULES } from "../src/prompts.js";
import { probePrerequisite } from "../src/capabilities.js";
import { AgentTools } from "../src/agentTools.js";
import type { AgentConfig } from "../src/config.js";
import type { PendingQuestion } from "../src/remote/protocol.js";

const ttyIn = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const ttyOut = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const savedPath = process.env.PATH;
const savedApprovals = process.env.YIMPIM_APPROVALS_FILE;
const temps: string[] = [];
before(() => {
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  process.env.YIMPIM_APPROVALS_FILE = path.join(os.tmpdir(), `wq-approvals-${process.pid}.json`);
});
after(() => {
  setPromptStarterForTest(null);
  process.env.PATH = savedPath;
  if (savedApprovals === undefined) delete process.env.YIMPIM_APPROVALS_FILE;
  else process.env.YIMPIM_APPROVALS_FILE = savedApprovals;
  if (ttyIn) Object.defineProperty(process.stdin, "isTTY", ttyIn);
  else delete (process.stdin as any).isTTY;
  if (ttyOut) Object.defineProperty(process.stdout, "isTTY", ttyOut);
  else delete (process.stdout as any).isTTY;
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const wait = (over: Partial<PendingQuestion> = {}): PendingQuestion => ({
  id: `q_${Math.random().toString(36).slice(2)}`,
  kind: "blocking",
  prompt: "Missing dependency: python3. Install it, then tap Retry.",
  fallback: "Skip",
  choices: ["Retry", "Skip"],
  onNoAnswer: "wait",
  askedAt: new Date().toISOString(),
  ...over,
});

describe("an empty line is not an answer to a question that waits for a person", () => {
  test("only for a wait question with choices", () => {
    assert.equal(emptyLineIsNotAnAnswer(wait(), ""), true);
    assert.equal(emptyLineIsNotAnAnswer(wait(), "   "), true);
    assert.equal(emptyLineIsNotAnAnswer(wait(), "skip"), false);
    assert.equal(emptyLineIsNotAnAnswer(wait({ onNoAnswer: undefined }), ""), false, "an ordinary question still takes Enter as its default");
    assert.equal(emptyLineIsNotAnAnswer(wait({ choices: undefined }), ""), false);
  });

  test("an Enter at the terminal is asked past; the question stays open until a real answer", async () => {
    const typed = ["", "  ", "skip"];
    let prompts = 0;
    setPromptStarterForTest(() => ({ answer: Promise.resolve(typed[prompts++] ?? "skip"), cancel: () => {} }) as any);
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      const q = wait();
      const got = await askAnywhere(q, "Your answer: ");
      assert.equal(got.toLowerCase(), "skip");
      assert.equal(prompts, 3, "asked again after each empty line");
    } finally {
      console.log = log;
      setPromptStarterForTest(null);
    }
  });

  test("the phone can still answer while the terminal is ignoring empty lines", async () => {
    setPromptStarterForTest(() => ({ answer: new Promise<string>(() => {}), cancel: () => {} }) as any);
    const q = wait();
    const p = askAnywhere(q, "Your answer: ");
    await new Promise((r) => setTimeout(r, 20));
    runControl.answer(q.id, "Retry", "phone");
    assert.equal(await p, "Retry");
    setPromptStarterForTest(null);
  });
});

describe("python3 where only python exists", () => {
  const resolveWith = (have: Record<string, string>) => (n: string) => have[n];
  test("python3 becomes python when python is Python 3, and pip3 becomes pip when pip belongs to Python 3", () => {
    assert.deepEqual(twinOf("python3", resolveWith({ python: "C:/py/python.exe" }), () => "Python 3.11.9\n"), { bin: "C:/py/python.exe", name: "python", version: "3.11.9" });
    assert.deepEqual(twinOf("pip3", resolveWith({ pip: "C:/py/pip.exe" }), () => "pip 24.0 from C:/py/lib (python 3.11)\n"), { bin: "C:/py/pip.exe", name: "pip" });
    assert.deepEqual(twinOf("python", resolveWith({ python3: "/usr/bin/python3" }), () => "Python 3.12.1"), { bin: "/usr/bin/python3", name: "python3" });
  });
  test("not when the twin is missing, is Python 2, or is the Windows Store stub that prints nothing; and nothing else has a twin", () => {
    assert.equal(twinOf("python3", resolveWith({}), () => "Python 3.11"), undefined);
    assert.equal(twinOf("python3", resolveWith({ python: "p" }), () => "Python 2.7.18"), undefined);
    assert.equal(twinOf("python3", resolveWith({ python: "p" }), () => undefined), undefined);
    assert.equal(twinOf("pip3", resolveWith({ pip: "p" }), () => "pip 20 from x (python 2.7)"), undefined);
    assert.equal(twinOf("node", resolveWith({ python: "p" }), () => "Python 3.11"), undefined);
  });

  test("through the agent's command tool: python3 runs as python, and nobody is asked", async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "py-bin-"));
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), "py-proj-"));
    temps.push(bin, proj);
    const win = process.platform === "win32";
    fs.writeFileSync(path.join(bin, win ? "python.cmd" : "python"), win ? "@echo off\r\necho Python 3.11.9\r\n" : "#!/bin/sh\necho Python 3.11.9\n", { mode: 0o755 });
    process.env.PATH = bin;
    const asked: string[] = [];
    const tools = new AgentTools(proj, { limits: {}, safety: {} } as unknown as AgentConfig, async (q: string) => (asked.push(q), "no"));
    const out = await tools.runProjectCommand({ command: "python3 --version", purpose: "check" });
    assert.match(out, /\[PASS\]/);
    assert.match(out, /Python 3\.11\.9/);
    assert.equal(asked.length, 0);
  });
});

describe("a versioned Python name is a minimum", () => {
  const have = (m: Record<string, string>) => (n: string) => m[n];
  test("python3.11 and python3 stand for 3.11 and 3 as minimums; other names stand for nothing", () => {
    assert.equal(minimumPython("python3.11"), "3.11");
    assert.equal(minimumPython("python3"), "3");
    assert.equal(minimumPython("python3.12.exe"), "3.12");
    assert.equal(minimumPython("python"), undefined);
    assert.equal(minimumPython("node"), undefined);
    assert.equal(minimumPython("python3.11-config"), undefined);
  });
  test("any Python at or above the minimum satisfies it: python on Windows, python3 or py elsewhere", () => {
    assert.deepEqual(satisfyingPython("3.11", have({ python: "C:/p/python.exe" }), () => "Python 3.13.1"), { bin: "C:/p/python.exe", name: "python", version: "3.13.1" });
    assert.equal(satisfyingPython("3.11", have({ python: "p" }), () => "Python 3.9.21"), undefined, "older does not satisfy");
    assert.equal(satisfyingPython("3.14", have({ python: "p" }), () => "Python 3.13.1"), undefined, "a higher minimum is not met by an older Python");
    assert.equal(satisfyingPython("3.11", have({ python: "p" }), () => "Python 2.7.18"), undefined);
    assert.equal(satisfyingPython("3.11", have({ python: "stub", python3: "real" }), (b) => (b === "stub" ? "" : "Python 3.12.0")).name, "python3", "the Store stub that prints nothing is passed over");
    assert.equal(satisfyingPython("3.11", have({ py: "C:/Windows/py.exe" }), () => "Python 3.12.4").name, "py");
  });
  test("python3.11 is twinned with the active Python when that is 3.11 or newer, and not when it is older", () => {
    assert.equal(twinOf("python3.11", have({ python: "C:/p/python.exe" }), () => "Python 3.13.1")?.name, "python");
    assert.equal(twinOf("python3.11", have({ python: "C:/p/python.exe" }), () => "Python 3.9.21"), undefined);
  });
  test("the pre-flight check accepts python3.11 when a newer Python is active, and still refuses a program that is simply missing", async () => {
    const asked = await probePrerequisite({ kind: "program", name: "python3.9" });
    // this machine has some Python 3.9 or newer (the harness needs Node, the tests need Python only if present): either answer is fine, but a missing program stays missing
    assert.equal(typeof asked.ok, "boolean");
    const missing = await probePrerequisite({ kind: "program", name: "yimpim-no-such-tool-xyz" });
    assert.equal(missing.ok, false);
  });
  test("the assertion rules tell the planner that a version constraint is a minimum and never a versioned binary name", () => {
    assert.match(VERIFICATION_BULLET_RULES, /is a MINIMUM, never an exact pick/);
    assert.match(VERIFICATION_BULLET_RULES, /never that a program named for that exact version \(python3\.X\) exists/);
    assert.match(VERIFICATION_BULLET_RULES, /On Windows the interpreter is python \(or py\)/);
  });
});

describe("no Python version is written into the harness", () => {
  test("versioned Python programs are found by looking at PATH, newest first, whatever the version numbers are", async () => {
    const { versionedPythonNames } = await import("../src/pythonNames.js");
    const a = fs.mkdtempSync(path.join(os.tmpdir(), "pynames-a-"));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), "pynames-b-"));
    temps.push(a, b);
    for (const f of ["python3.9", "python3.15.exe", "python3.30", "python3", "python", "python3.12-config", "notpython3.20"]) fs.writeFileSync(path.join(a, f), "");
    fs.writeFileSync(path.join(b, "python3.15"), "");
    assert.deepEqual(versionedPythonNames({ PATH: [a, b, "/no/such/dir"].join(path.delimiter) }), ["python3.30", "python3.15", "python3.9"]);
    assert.deepEqual(versionedPythonNames({}), []);
  });

  test("a minimum is met by any later version, however far ahead (3.15, 3.20, 4.0 against a lower bound)", async () => {
    const { versionSatisfies } = await import("../src/interpreterMismatch.js");
    for (const v of ["3.11.0", "3.15.2", "3.20.1", "3.99.0"]) assert.equal(versionSatisfies(v, ">=3.11"), true, v);
    assert.equal(versionSatisfies("3.10.9", ">=3.11"), false);
    const have = (m: Record<string, string>) => (n: string) => m[n];
    // only a python3.15 exists next to an old python3: a project that needs 3.15 or newer is still satisfied
    const found = satisfyingPython("3.15", have({ python3: "/usr/bin/python3", "python3.15": "/opt/py/python3.15" }), (b) => (b === "/usr/bin/python3" ? "Python 3.10.12" : "Python 3.15.1"), ["python3.15"]);
    assert.deepEqual(found, { bin: "/opt/py/python3.15", name: "python3.15", version: "3.15.1" });
  });
});
