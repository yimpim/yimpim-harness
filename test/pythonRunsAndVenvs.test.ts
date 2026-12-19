/**
 * Python runs that cost a person a question for no reason: the project's own test files through pytest, the interpreter of a virtual environment this run made, `python -m` a project
 * module the judges could not see, and what a reviewer is told about folders the run created.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateCommand, tokenizeCommand } from "../src/commandPolicy.js";
import { filesToRead, pythonDashM, type ReviewRequest } from "../src/commandReview.js";
import { TrustedInterpreters, interpreterIn, venvCreationDir } from "../src/trustedInterpreters.js";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const argv = (c: string) => (tokenizeCommand(c) as { argv: string[] }).argv;
function project(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-py-"));
  dirs.push(r);
  const w = (rel: string, text = "x\n") => {
    fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true });
    fs.writeFileSync(path.join(r, rel), text);
  };
  w("tests/test_config.py");
  w("tests/test_cli.py");
  w("tests/conftest.py", "import pytest\n");
  w("tool.py");
  w("my_package/__init__.py", "");
  w("my_package/cli.py", "from my_package import util\nprint(util.X)\n");
  w("my_package/util.py", "X = 1\n");
  w("pkg_main/__init__.py", "");
  w("pkg_main/__main__.py", "print('main')\n");
  return r;
}
const verdict = (r: string, c: string, extra: Record<string, unknown> = {}) => evaluateCommand(c, { repoRoot: r, platform: "linux", ...extra }).verdict;

describe("python -m pytest on the project's own tests needs no approval", () => {
  test("existing test files and folders, harmless flags, a ::test_name", () => {
    const r = project();
    for (const c of [
      "python -m pytest tests/test_config.py",
      "python -m pytest tests/test_config.py tests -q",
      "python -m pytest tests -q -s -x -p no:cacheprovider",
      "python -m pytest tests/test_cli.py::test_doctor -v --tb=short",
      "python3 -m pytest tests -k doctor --maxfail=2",
      "python -m pytest --collect-only -q -p no:cacheprovider --no-header tests/test_config.py",
      "python -m pytest --co tests",
    ]) assert.equal(verdict(r, c), "allow", c);
  });
  test("a bare run, a path that is not there, other flags and plugins, and anything else still ask (or are refused outright when the path leaves the project)", () => {
    const r = project();
    for (const c of [
      "python -m pytest",
      "python -m pytest -q",
      "python -m pytest tests/test_missing.py",
      "python -m pytest tests -p myplugin",
      "python -m pytest tests -c other.ini",
      "python -m pytest tests --rootdir=/etc",
      "python -m pytest tool.py -q",
      "python -m pytest tests -k \"a; b\"",
    ]) assert.notEqual(verdict(r, c), "allow", c);
  });
});

describe("a virtual environment this run made", () => {
  test("python -m venv, virtualenv and uv venv name the folder they make", () => {
    const cwd = path.resolve("proj");
    assert.equal(venvCreationDir(argv("python -m venv .venv-verify"), cwd), path.resolve(cwd, ".venv-verify"));
    assert.equal(venvCreationDir(argv("python3 -m venv --clear envs/x"), cwd), path.resolve(cwd, "envs/x"));
    assert.equal(venvCreationDir(argv("virtualenv v"), cwd), path.resolve(cwd, "v"));
    assert.equal(venvCreationDir(argv("uv venv"), cwd), path.resolve(cwd, ".venv"));
    assert.equal(venvCreationDir(argv("python -m pip install x"), cwd), undefined);
  });

  function fakeVenv(root: string, name = ".venv-verify"): string {
    const exe = path.join(root, name, process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, "MZ-pretend-interpreter");
    return exe;
  }

  test("the interpreter is trusted while its bytes are what they were, and not after a change", () => {
    const r = project();
    const exe = fakeVenv(r);
    const t = new TrustedInterpreters();
    assert.equal(t.trusts(exe), false, "not before it is recorded");
    assert.equal(t.recordVenv(path.join(r, ".venv-verify")), true);
    assert.equal(interpreterIn(path.join(r, ".venv-verify")), exe);
    assert.equal(t.trusts(exe), true);
    fs.writeFileSync(exe, "MZ-something-else");
    assert.equal(t.trusts(exe), false, "a replaced file is asked about again");
  });

  test("the policy asks about a compiled program in the project, unless it is the recorded interpreter of a venv this run made", () => {
    const r = project();
    const rel = process.platform === "win32" ? ".venv-verify/Scripts/python.exe" : ".venv-verify/bin/python";
    const exe = fakeVenv(r);
    const cmd = `${rel} -m pytest tests/test_config.py -q`;
    // an .exe is only treated as native by name, so give the linux file the same suffix for the test
    const named = process.platform === "win32" ? rel : `${rel}.exe`;
    if (process.platform !== "win32") fs.copyFileSync(exe, path.join(r, named));
    const asked = evaluateCommand(`${named} -m pytest tests/test_config.py -q`, { repoRoot: r, platform: "linux" });
    assert.equal(asked.verdict, "ask");
    assert.ok(asked.verdict === "ask" && asked.nativeProgram === true);
    const t = new TrustedInterpreters();
    fs.mkdirSync(path.join(r, ".venv-verify"), { recursive: true });
    if (process.platform === "win32") t.recordVenv(path.join(r, ".venv-verify"));
    else {
      // the recorded file is the one the command names
      (t as any).hashes.set(path.resolve(r, named).toLowerCase(), require("node:crypto").createHash("sha256").update(fs.readFileSync(path.join(r, named))).digest("hex"));
    }
    const free = evaluateCommand(`${named} -m pytest tests/test_config.py -q`, { repoRoot: r, platform: "linux", trustedInterpreters: t });
    assert.equal(free.verdict, "allow");
    void cmd;
  });

  test("a folder the run made is reported to a reviewer, relative to the project, and recognised beneath", () => {
    const r = project();
    fakeVenv(r);
    const t = new TrustedInterpreters();
    t.recordVenv(path.join(r, ".venv-verify"));
    assert.deepEqual(t.foldersRelativeTo(r), [".venv-verify"]);
    assert.equal(t.madeByThisRun(path.join(r, ".venv-verify", "Lib")), true);
    assert.equal(t.madeByThisRun(path.join(r, "src")), false);
  });
});

describe("the judges are shown what `python -m` runs", () => {
  const req = (r: string, argvText: string[]): ReviewRequest => ({ argv: argvText, label: argvText.join(" "), purpose: "x", cwd: r, repoRoot: r, created: [] });
  const rels = (files: { rel: string }[]) => files.map((f) => f.rel).sort();

  test("python -m <module> shows the module and what it imports; a package shows its __main__.py", () => {
    const r = project();
    assert.deepEqual(pythonDashM(["python", "-m", "pkg.mod", "a", "b"]), { module: "pkg.mod", rest: ["a", "b"] });
    assert.equal(pythonDashM(["python", "script.py"]), undefined);
    assert.deepEqual(rels(filesToRead(req(r, ["python", "-m", "my_package.cli", "doctor", "--mock"])).files), ["my_package/__init__.py", "my_package/cli.py", "my_package/util.py"]);
    assert.deepEqual(rels(filesToRead(req(r, ["python", "-m", "pkg_main"])).files), ["pkg_main/__init__.py", "pkg_main/__main__.py"]);
  });
  test("python -m pytest <folder> shows its conftest.py and test files; the standard library shows nothing", () => {
    const r = project();
    assert.deepEqual(rels(filesToRead(req(r, ["python", "-m", "pytest", "tests", "-q"])).files), ["tests/conftest.py", "tests/test_cli.py", "tests/test_config.py"]);
    assert.deepEqual(filesToRead(req(r, ["python", "-m", "http.server"])).files, []);
  });
  test("a compiled program named as the command is not a file to read: that is what the file card is for", () => {
    const r = project();
    fs.mkdirSync(path.join(r, "venv", "Scripts"), { recursive: true });
    fs.writeFileSync(path.join(r, "venv", "Scripts", "python.exe"), Buffer.alloc(300_000, 1));
    const out = filesToRead(req(r, ["venv/Scripts/python.exe", "-m", "my_package.cli"]));
    assert.equal(out.unreadable, undefined);
    assert.ok(rels(out.files).includes("my_package/cli.py"));
  });
});
