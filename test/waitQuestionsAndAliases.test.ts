/**
 * A question that waits for a person to do something is not answered by an empty line, and python3 is python where only python exists.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askAnywhere, emptyLineIsNotAnAnswer, setPromptStarterForTest, runControl } from "../src/remote/control.js";
import { twinOf } from "../src/interpreterAlias.js";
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
    assert.deepEqual(twinOf("python3", resolveWith({ python: "C:/py/python.exe" }), () => "Python 3.11.9\n"), { bin: "C:/py/python.exe", name: "python" });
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
