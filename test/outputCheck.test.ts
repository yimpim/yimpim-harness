/**
 * The output check for work with no screen: the builder says how to run what it built, which files come out and what they must be like; QA runs it, reads the output and has a model judge it.
 * Tested with real tiny node scripts and a stand-in model. A pass is only ever "semantic"; a clear contradiction is a failure; live output without its tools is "not checked".
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeOutputCheck, extractOutputCheck, readOutputFiles, sanitizeOutputCheck, type OutputCheck } from "../src/outputCheck.js";
import { MAX_BATCH_FILES } from "../src/readLimits.js";
import { TOOLS_SCHEMA } from "../src/agentTools.js";
import { AutonomousVerifier } from "../src/verifierTools.js";
import { EvidenceLedger } from "../src/evidence.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-oc-"));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe("the rubric the builder writes", () => {
  test("a full one is kept as written, and defaults to a fixture run", () => {
    const c = sanitizeOutputCheck({ command: "node convert.js sample.json", files: ["out.json"], expect: "one row per record" });
    assert.deepEqual(c, { command: "node convert.js sample.json", files: ["out.json"], expect: "one row per record", mode: "fixture", requires: [] });
  });

  test("listing what it needs makes it a live check; an explicit mode is honoured", () => {
    assert.equal(sanitizeOutputCheck({ command: "x", expect: "e", requires: [{ program: "ffmpeg" }] })?.mode, "live");
    assert.equal(sanitizeOutputCheck({ command: "x", expect: "e", mode: "fixture", requires: [{ program: "ffmpeg" }] })?.mode, "fixture");
    assert.equal(sanitizeOutputCheck({ command: "x", expect: "e", mode: "live" })?.mode, "live");
  });

  test("what needs it is kept only when it is a plain program name or a real port", () => {
    const c = sanitizeOutputCheck({ command: "x", expect: "e", requires: [{ program: "blender" }, { program: "a b; rm -rf /" }, { port: 8188 }, { port: 99999 }, { port: "80" }, "nope"] });
    assert.deepEqual(c?.requires, [{ kind: "program", name: "blender" }, { kind: "tcp", port: 8188 }]);
  });

  test("without expectations, or without anything to run or read, there is nothing to check", () => {
    assert.equal(sanitizeOutputCheck({ command: "x" }), undefined);
    assert.equal(sanitizeOutputCheck({ expect: "e" }), undefined);
    assert.equal(sanitizeOutputCheck({ expect: "  ", command: "x" }), undefined);
    assert.equal(sanitizeOutputCheck("text"), undefined);
    assert.equal(sanitizeOutputCheck(null), undefined);
    assert.ok(sanitizeOutputCheck({ expect: "e", files: ["a.txt"] }), "files alone is enough: they may already be there");
  });

  test("at most one batch of files", () => {
    const files = Array.from({ length: MAX_BATCH_FILES + 5 }, (_, i) => `f${i}.txt`);
    assert.equal(sanitizeOutputCheck({ expect: "e", files })?.files.length, MAX_BATCH_FILES);
  });

  test("it travels inside the how-to-verify text and is found again whatever is put after it", () => {
    const check: OutputCheck = { command: "node a.js", files: ["o.txt"], expect: "e", mode: "fixture", requires: [] };
    const text = `1. Tap Home.${encodeOutputCheck(check)}\n\nTest hook just added: more words\n[tests not needed] x`;
    assert.deepEqual(extractOutputCheck(text), check);
    assert.equal(extractOutputCheck("no block here"), undefined);
    assert.equal(extractOutputCheck("[OUTPUT CHECK]\nnot json"), undefined);
  });

  test("the builder's finishing tool offers it", () => {
    const conclude = TOOLS_SCHEMA.find((t) => t.function.name === "conclude_task")!.function.parameters as any;
    assert.ok(conclude.properties.outputCheck, "conclude_task has outputCheck");
    assert.deepEqual(conclude.properties.outputCheck.properties.mode.enum, ["fixture", "live"]);
    assert.deepEqual(conclude.properties.outputCheck.required, ["expect"]);
  });
});

describe("reading the output for the judge", () => {
  test("a small text or data file is shown whole", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "out.csv"), "a,b\n1,2\n");
    const [f] = await readOutputFiles(["out.csv"], { repoRoot: root });
    assert.equal(f!.kind, "text");
    assert.equal(f!.text, "a,b\n1,2\n");
  });

  test("a large file is cut at the existing per-file limit and says so, so it cannot flood the judge", async () => {
    const root = tmp();
    const rows = Array.from({ length: 50_000 }, (_, i) => `${i},value ${i}`).join("\n");
    fs.writeFileSync(path.join(root, "big.csv"), rows);
    const [f] = await readOutputFiles(["big.csv"], { repoRoot: root, maxFileBytes: 2000 });
    assert.equal(f!.kind, "text");
    assert.ok(f!.text!.length <= 2000, `shown ${f!.text!.length}`);
    assert.match(f!.note, /only the first/);
    assert.match(f!.text!, /^0,value 0\n1,value 1/);
  });

  test("the whole batch stays inside the existing combined budget", async () => {
    const root = tmp();
    const names: string[] = [];
    for (let i = 0; i < 8; i++) {
      fs.writeFileSync(path.join(root, `f${i}.txt`), "x".repeat(60_000));
      names.push(`f${i}.txt`);
    }
    const got = await readOutputFiles(names, { repoRoot: root, maxFileBytes: 60_000 });
    const shown = got.filter((f) => f.kind === "text").reduce((n, f) => n + f.text!.length, 0);
    assert.ok(shown <= 180_000, `shown ${shown}`);
    assert.ok(got.some((f) => f.kind === "skipped" && /combined size limit/.test(f.note)));
  });

  test("a binary file (a mesh, a model, an archive) is not read, only reported", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "head.stl"), Buffer.concat([Buffer.from("solid"), Buffer.alloc(200, 0), Buffer.from("tail")]));
    fs.writeFileSync(path.join(root, "head.glb"), Buffer.from([0x67, 0x6c, 0x54, 0x46, 0, 0, 0, 0, 2, 0, 0, 0]));
    const got = await readOutputFiles(["head.stl", "head.glb"], { repoRoot: root });
    for (const f of got) {
      assert.equal(f.kind, "binary", f.path);
      assert.equal(f.text, undefined);
      assert.match(f.note, /not read/);
    }
  });

  test("an empty, a missing, an outside and a secret file are each said to be what they are", async () => {
    const root = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(root, "empty.txt"), "");
    fs.writeFileSync(path.join(root, ".env"), "KEY=1");
    fs.writeFileSync(path.join(outside, "o.txt"), "hi");
    const got = await readOutputFiles(["empty.txt", "missing.txt", path.join(outside, "o.txt"), ".env"], { repoRoot: root });
    assert.deepEqual(got.map((f) => f.kind), ["text", "missing", "refused", "refused"]);
    assert.match(got[0]!.note, /empty/);
    assert.match(got[2]!.note, /outside the project/);
    assert.match(got[3]!.note, /secrets file/);
  });

  test("what the harness itself writes under .agent/ can be read, as can an output folder named build", async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, ".agent", "jobs"), { recursive: true });
    fs.mkdirSync(path.join(root, "build"), { recursive: true });
    fs.writeFileSync(path.join(root, ".agent", "jobs", "run.log"), "rendered 3 frames");
    fs.writeFileSync(path.join(root, "build", "result.txt"), "done");
    const got = await readOutputFiles([".agent/jobs/run.log", "build/result.txt"], { repoRoot: root });
    assert.deepEqual(got.map((f) => f.kind), ["text", "text"]);
  });

  test("a picture is passed on for the vision comparison", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "render.png"), PNG);
    const [f] = await readOutputFiles(["render.png"], { repoRoot: root });
    assert.equal(f!.kind, "image");
    assert.match(f!.dataUrl!, /^data:image\/png;base64,/);
  });
});

describe("QA judging the output", () => {
  const savedFile = process.env.YIMPIM_APPROVALS_FILE;
  before(() => {
    process.env.YIMPIM_APPROVALS_FILE = path.join(tmp(), "approvals.json");
  });
  after(() => {
    if (savedFile === undefined) delete process.env.YIMPIM_APPROVALS_FILE;
    else process.env.YIMPIM_APPROVALS_FILE = savedFile;
  });

  /** A project with a script that writes out.txt; `*.test.js` is a name the harness already lets run without asking. */
  const project = (body = "require('fs').writeFileSync('out.txt', 'hello from the run\\n')"): string => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "make.test.js"), body + "\n");
    return root;
  };
  const check = (extra: Partial<OutputCheck> = {}): OutputCheck => ({ command: "node make.test.js", files: ["out.txt"], expect: "out.txt says hello", mode: "fixture", requires: [], ...extra });
  const reply = (status: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ status, summary: `${status} summary`, criteria: [{ criterion: "out.txt says hello", status, note: "n" }], ...extra });

  interface Calls {
    texts: string[];
    visions: any[][];
  }
  const verifier = (root: string, answers: { text?: string; vision?: string }, calls: Calls = { texts: [], visions: [] }, config: Record<string, unknown> = {}): AutonomousVerifier => {
    const client = {
      complete: async (_m: string[], messages: any[]) => {
        const user = messages[1].content;
        if (Array.isArray(user)) {
          calls.visions.push(user);
          return { content: answers.vision ?? reply("PASS") };
        }
        calls.texts.push(String(user));
        return { content: answers.text ?? reply("PASS") };
      },
    };
    return new AutonomousVerifier(root, client as any, {} as any, { models: { verifier: ["m/v"] }, limits: { maxFileBytes: 60_000 }, ...config } as any);
  };
  const gate = async (v: AutonomousVerifier, c: OutputCheck): Promise<{ ledger: EvidenceLedger; note?: string }> => {
    const ledger = new EvidenceLedger();
    await (v as any).outputCheckGate("Build the thing", c, ledger);
    return { ledger, note: (v as any).outputCheckNote };
  };

  test("it runs the command, reads the file, and a pass is a semantic check only: never 'verified'", async () => {
    const calls: Calls = { texts: [], visions: [] };
    const { ledger, note } = await gate(verifier(project(), {}, calls), check());
    const verdict = ledger.verdict();
    assert.equal(verdict.passed, true);
    assert.notEqual(verdict.confidence, "verified");
    assert.match(note ?? "", /semantic only/);
    assert.match(note ?? "", /not independently verified/);
    assert.equal(calls.texts.length, 1);
    assert.match(calls.texts[0]!, /hello from the run/);
    assert.match(calls.texts[0]!, /EXIT: 0/);
  });

  test("output that clearly contradicts what was expected is a real failure that stops the run", async () => {
    const { ledger, note } = await gate(verifier(project(), { text: reply("FAIL") }), check());
    assert.equal(ledger.hasBlockingFailure(), true);
    assert.match(ledger.verdict().blockingFailures[0]!.detail, /FAIL summary/);
    assert.equal(note, undefined);
  });

  test("a judge that is unsure is a note, never a failure", async () => {
    const { ledger, note } = await gate(verifier(project(), { text: reply("INCONCLUSIVE") }), check());
    assert.equal(ledger.hasBlockingFailure(), false);
    assert.match(note ?? "", /inconclusive/);
  });

  test("a command that fails is a failure with its exit code, and the judge is not asked", async () => {
    const calls: Calls = { texts: [], visions: [] };
    const { ledger } = await gate(verifier(project("process.exit(3)"), {}, calls), check());
    assert.equal(ledger.hasBlockingFailure(), true);
    assert.match(ledger.verdict().blockingFailures[0]!.detail, /exited with 3/);
    assert.equal(calls.texts.length, 0);
  });

  test("live output without its tools is not checked: not a pass, not a failure, nothing run, nobody asked", async () => {
    const calls: Calls = { texts: [], visions: [] };
    const root = project("require('fs').writeFileSync('ran.txt', 'x')");
    const { ledger, note } = await gate(verifier(root, {}, calls), check({ mode: "live", requires: [{ kind: "program", name: "yimpim-no-such-tool-xyz" }] }));
    assert.equal(ledger.verdict().passed, true);
    assert.equal(ledger.hasBlockingFailure(), false);
    assert.match(note ?? "", /not checked/);
    assert.match(note ?? "", /yimpim-no-such-tool-xyz/);
    assert.equal(fs.existsSync(path.join(root, "ran.txt")), false, "the command was not run");
    assert.equal(calls.texts.length, 0);
    assert.ok(ledger.verdict().degradations.length > 0, "shown to the person as a degradation");
  });

  test("live output whose tools are there is run like any other", async () => {
    const { ledger } = await gate(verifier(project(), {}), check({ mode: "live", requires: [{ kind: "program", name: "node" }] }));
    assert.equal(ledger.verdict().passed, true);
    assert.equal(ledger.verdict().degradations.length, 0);
  });

  test("a command that was not already approved is not run here; files that are already there are still judged, and it says so", async () => {
    const calls: Calls = { texts: [], visions: [] };
    const root = tmp();
    fs.writeFileSync(path.join(root, "render.js"), "require('fs').writeFileSync('ran.txt', 'x')\n");
    fs.writeFileSync(path.join(root, "out.txt"), "hello from before");
    const { ledger, note } = await gate(verifier(root, {}, calls), check({ command: "node render.js" }));
    assert.equal(fs.existsSync(path.join(root, "ran.txt")), false, "the unapproved command was not run");
    assert.equal(ledger.verdict().passed, true);
    assert.match(calls.texts[0]!, /not run again here/);
    assert.match(note ?? "", /not run again/);
  });

  test("nothing to run and nothing to read is not checked", async () => {
    const { ledger, note } = await gate(verifier(tmp(), {}), check({ command: undefined, files: ["nope.txt"] }));
    assert.equal(ledger.hasBlockingFailure(), false);
    assert.match(note ?? "", /not checked/);
  });

  test("a binary output and an oversized text output never reach the judge as bytes", async () => {
    const calls: Calls = { texts: [], visions: [] };
    const root = project(
      "const fs = require('fs'); fs.writeFileSync('head.stl', Buffer.concat([Buffer.from('solid'), Buffer.alloc(300)])); fs.writeFileSync('rows.csv', Array.from({length: 40000}, (_, i) => i + ',row ' + i).join('\\n'))"
    );
    await gate(verifier(root, {}, calls, { limits: { maxFileBytes: 3000 } }), check({ files: ["head.stl", "rows.csv"] }));
    const sent = calls.texts[0]!;
    assert.match(sent, /FILE head\.stl — a binary \.stl/);
    assert.ok(!sent.includes("\u0000"), "no raw bytes");
    assert.match(sent, /only the first/);
    assert.ok(sent.length < 12_000, `the judge was sent ${sent.length} characters`);
  });

  test("a picture goes to the vision comparison beside the reference the user gave, and a clear mismatch fails (the wrong animal)", async () => {
    const calls: Calls = { texts: [], visions: [] };
    const root = project("require('fs').writeFileSync('render.png', Buffer.from('" + PNG.toString("base64") + "', 'base64'))");
    const v = verifier(root, { text: reply("PASS"), vision: reply("FAIL", { summary: "the output shows a cat, the reference is a dog" }) }, calls);
    (v as any).referenceImages = [{ kind: "image", content: "data:image/png;base64,REFERENCE", label: "dog.jpg" }];
    const { ledger } = await gate(v, check({ files: ["render.png"], expect: "the render shows the same animal as the reference photo" }));
    assert.equal(ledger.hasBlockingFailure(), true);
    assert.match(ledger.verdict().blockingFailures[0]!.detail, /cat, the reference is a dog/);
    const parts = calls.visions[0]!;
    const labels = parts.filter((p: any) => p.type === "text").map((p: any) => p.text);
    assert.ok(labels.includes("Picture 1: reference 1"));
    assert.ok(labels.includes("Picture 2: output: render.png"));
  });
});
