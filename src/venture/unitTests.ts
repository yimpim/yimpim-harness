/**
 * The unit tests every build carries. A build's core logic (parsers, calculators, simplifiers, validators, state changes, license checks) has no window or document in it, and
 * three to six focused tests in __tests__/ run with Node's own runner, with nothing installed. They must run and pass before the build is signed off, and the passing count is
 * written to QA_REVIEW.md and the run's summary.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const TESTS_DIR = "__tests__";
export const MIN_TESTS = 3;

export interface TestRun {
  /** Test files found and run. */
  files: number;
  passed: number;
  failed: number;
  /** The tail of what the runner printed, for a repair to read. */
  output: string;
  timedOut?: boolean;
}

/** `# pass 4` and `# fail 0` from the TAP summary; the spec reporter's "pass 4" lines are read too. */
export function parseCounts(output: string): { passed: number; failed: number } {
  const n = (word: string): number => {
    const m = new RegExp("^[#ℹ]?\\s*" + word + "\\s+(\\d+)\\s*$", "im").exec(output);
    return m ? Number(m[1]) : 0;
  };
  return { passed: n("pass"), failed: n("fail") };
}

/** The environment a build's tests run in: this process's, without the flag that makes a nested test runner report to a parent runner instead of printing. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_NO_WARNINGS: "1" };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

export function runUnitTests(dir: string, timeoutMs = 60_000): TestRun {
  const folder = path.join(dir, TESTS_DIR);
  let files: string[] = [];
  try {
    files = fs.readdirSync(folder).filter((f) => /\.(m|c)?js$/i.test(f)).map((f) => path.join(TESTS_DIR, f));
  } catch {
    // no folder
  }
  if (files.length === 0) return { files: 0, passed: 0, failed: 0, output: "" };
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { cwd: dir, encoding: "utf8", timeout: timeoutMs, windowsHide: true, env: cleanEnv() });
  const output = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const { passed, failed } = parseCounts(output);
  const timedOut = r.error !== undefined && /ETIMEDOUT/.test(String((r.error as NodeJS.ErrnoException).code));
  return { files: files.length, passed, failed: failed || (r.status !== 0 && passed === 0 ? 1 : 0), output: output.trim().split("\n").slice(-30).join("\n").slice(-2000), ...(timedOut ? { timedOut: true } : {}) };
}

/** What a build is told to fix about its tests, one line each; none when they run and pass and there are enough. */
export function testIssues(run: TestRun): string[] {
  if (run.files === 0) return [`There are no unit tests: move the core logic into a file with no window or document in it, and write ${MIN_TESTS} to 6 focused tests of it in ${TESTS_DIR}/ for Node's built-in runner (node:test and node:assert, nothing to install).`];
  if (run.timedOut) return [`node --test did not finish: a test hangs. Make each test finish on its own.`];
  if (run.failed > 0) return [`node --test fails (${run.failed} failing, ${run.passed} passing). Fix the logic or the test: ${run.output.split("\n").filter((l) => /not ok|error|expected|actual/i.test(l)).slice(0, 3).join(" / ").slice(0, 300)}`];
  if (run.passed < MIN_TESTS) return [`Only ${run.passed} unit test${run.passed === 1 ? "" : "s"} pass: write at least ${MIN_TESTS} focused tests of the core logic in ${TESTS_DIR}/.`];
  return [];
}

/** The passing count, written where a reviewer looks. */
export function recordTests(dir: string, run: TestRun): void {
  try {
    const file = path.join(dir, "QA_REVIEW.md");
    const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# QA Review Log\n";
    const line = `\n## Unit tests (node --test)\n\n${run.failed > 0 ? `${run.failed} failing, ${run.passed} passing` : `${run.passed} passing`} in ${run.files} file${run.files === 1 ? "" : "s"}.\n`;
    fs.writeFileSync(file, old.replace(/\n## Unit tests \(node --test\)[\s\S]*$/, "").trimEnd() + "\n" + line);
  } catch {
    // a log that cannot be written is no reason to stop
  }
}
