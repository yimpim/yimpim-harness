/**
 * The three general tools a long-running or media-style project needs, tested through the agent's own tools with real (tiny) node processes and a stand-in for the person:
 * a command's time allowance and background jobs; stopping to ask for a missing program or service and carrying on after Retry; and a vision comparison of labelled pictures
 * against a rubric. Nothing is installed, no model is called.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { AgentTools } from "../src/agentTools.js";
import type { AgentConfig } from "../src/config.js";
import type { ImageCompareRequest, ImageCompareResult } from "../src/imageInputs.js";

const tempDirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-long-"));
  tempDirs.push(d);
  return d;
};
// the smallest valid png, enough for a stand-in picture
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const savedApprovals = process.env.YIMPIM_APPROVALS_FILE;
const ttyIn = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const ttyOut = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const savedPath = process.env.PATH;
before(() => {
  process.env.YIMPIM_APPROVALS_FILE = path.join(os.tmpdir(), `long-approvals-${process.pid}.json`);
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
});
after(() => {
  if (savedApprovals === undefined) delete process.env.YIMPIM_APPROVALS_FILE;
  else process.env.YIMPIM_APPROVALS_FILE = savedApprovals;
  process.env.PATH = savedPath;
  if (ttyIn) Object.defineProperty(process.stdin, "isTTY", ttyIn);
  else delete (process.stdin as any).isTTY;
  if (ttyOut) Object.defineProperty(process.stdout, "isTTY", ttyOut);
  else delete (process.stdout as any).isTTY;
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

/** A project folder holding a few tiny scripts, so no test passes code on the command line. */
const scripted = (): string => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "sleep.js"), "setTimeout(function () {}, 5000);\n");
  fs.writeFileSync(path.join(root, "quick.js"), "process.exit(0);\n");
  fs.writeFileSync(path.join(root, "render.js"), "console.log('rendered');\n");
  fs.writeFileSync(path.join(root, "serve.js"), "setInterval(function () {}, 1000);\n");
  return root;
};
const config = (extra: Record<string, unknown> = {}): AgentConfig => ({ prompts: { systemPersona: "You are YIMPIM." }, ...extra }) as unknown as AgentConfig;
/** Says yes to approvals, and answers anything else with `onChoice`. */
const person = (asked: string[], onChoice: () => string = () => "Skip") => async (q: string, _f: string, kind?: string, o?: { choices?: string[] }): Promise<string> => {
  asked.push(q);
  if (kind === "approval") return "yes";
  return o?.choices ? onChoice() : "yes";
};

describe("a command's time allowance", () => {
  test("a command that runs past its allowance is stopped, and the message says how to run it longer", async () => {
    const asked: string[] = [];
    const tools = new AgentTools(scripted(), config(), person(asked));
    const out = await tools.runProjectCommand({ command: "node sleep.js", purpose: "wait", timeoutSeconds: 1 });
    assert.match(out, /\[FAIL: timed out\]/);
    assert.match(out, /start_background_command/);
  });

  test("a longer allowance is capped by the configuration, and the person is told when they approve", async () => {
    const asked: string[] = [];
    const tools = new AgentTools(scripted(), config({ limits: { maxCommandMinutes: 10 } }), person(asked));
    const out = await tools.runProjectCommand({ command: "node quick.js", purpose: "a long one", timeoutSeconds: 999999 });
    assert.match(out, /\[PASS\]/);
    assert.ok(asked.some((q) => /may run up to 10 minutes/.test(q)), "the approval says how long it may run");
  });
});

describe("background jobs through the agent's tools", () => {
  test("start, poll until it finishes, and read the exit code and output", async () => {
    const tools = new AgentTools(scripted(), config(), person([]));
    const started = await tools.startBackgroundCommand({ command: "node render.js", purpose: "a long render" });
    const id = /(job_\w+)/.exec(started)?.[1];
    assert.ok(id, started);
    const done = await tools.pollJob({ job_id: id, wait_seconds: 10 });
    assert.match(done, /\[PASS\]/);
    assert.match(done, /rendered/);
    tools.stopJob({ job_id: id });
  });

  test("a job that is still running is reported as running, and stop_job ends it", async () => {
    const tools = new AgentTools(scripted(), config(), person([]));
    const started = await tools.startBackgroundCommand({ command: "node serve.js", purpose: "a server" });
    const id = /(job_\w+)/.exec(started)?.[1]!;
    assert.match(await tools.pollJob({ job_id: id }), /\[RUNNING\]/);
    assert.match(tools.stopJob({ job_id: id }), /\[STOPPED\]/);
    assert.match(await tools.pollJob({ job_id: id }), /\[STOPPED: by stop_job\]/);
  });

  test("an unknown job id says so", async () => {
    const tools = new AgentTools(tmp(), config(), person([]));
    assert.match(await tools.pollJob({ job_id: "job_x" }), /No background job/);
    assert.match(tools.stopJob({ job_id: "job_x" }), /No background job/);
  });

  test("the same policy applies: a command that is not allowed does not start, and an install is not run in the background", async () => {
    const tools = new AgentTools(tmp(), config(), person([]));
    assert.match(await tools.startBackgroundCommand({ command: "sudo ls", purpose: "x" }), /Not run/);
    assert.match(await tools.startBackgroundCommand({ command: "npm install left-pad", purpose: "x" }), /Not run/);
  });
});

describe("a missing program or service pauses the run and asks for Retry", () => {
  const fakeName = "yimpim-fake-tool-xyz";
  /** Puts a tiny program of that name on PATH, as an install would. */
  const install = (dir: string): void => {
    const file = path.join(dir, process.platform === "win32" ? `${fakeName}.cmd` : fakeName);
    fs.writeFileSync(file, process.platform === "win32" ? "@echo off\r\necho fake 1.0\r\n" : "#!/bin/sh\necho fake 1.0\n", { mode: 0o755 });
    process.env.PATH = `${dir}${path.delimiter}${savedPath}`;
  };

  test("the person is asked, installs it, taps Retry, and the same command then runs", async () => {
    const bin = tmp();
    const asked: string[] = [];
    let installed = false;
    const tools = new AgentTools(
      tmp(),
      config(),
      person(asked, () => {
        if (!installed) {
          install(bin);
          installed = true;
        }
        return "Retry";
      })
    );
    const out = await tools.runProjectCommand({ command: `${fakeName} --version`, purpose: "make a thing" });
    assert.match(out, /\[PASS\]/);
    assert.match(out, /fake 1\.0/);
    assert.equal(asked.length, 1);
    assert.match(asked[0]!, /Missing dependency or unreachable service: yimpim-fake-tool-xyz/);
    assert.match(asked[0]!, /Needed for: make a thing/);
    assert.match(asked[0]!, /tap Retry/);
  });

  test("an everyday shell utility the machine lacks (grep on Windows) does not ask anyone to install it: the agent is pointed at its own tools", async () => {
    process.env.PATH = tmp(); // a PATH with nothing on it, as a machine without grep
    try {
      const asked: string[] = [];
      const tools = new AgentTools(tmp(), config(), person(asked, () => "Retry"));
      for (const command of ["grep -rn config docs", "sed -n 1,5p README.md", "cat README.md"]) {
        const out = await tools.runProjectCommand({ command, purpose: "read the spec" });
        assert.match(out, /Not run/);
        assert.match(out, /nobody needs to install it/);
        assert.match(out, /search_code/);
      }
      assert.equal(asked.length, 0, "nobody was asked");
    } finally {
      process.env.PATH = savedPath;
    }
  });

  test("Skip carries on without it, says so, and is not asked again", async () => {
    process.env.PATH = savedPath;
    const asked: string[] = [];
    const tools = new AgentTools(tmp(), config(), person(asked, () => "Skip"));
    const first = await tools.runProjectCommand({ command: `${fakeName} --version`, purpose: "x" });
    assert.match(first, /chose to go on without it/);
    const again = await tools.runProjectCommand({ command: `${fakeName} --version`, purpose: "x" });
    assert.match(again, /Not run/);
    assert.equal(asked.length, 1);
  });

  test("a still-missing program after Retry is asked about again, and says so", async () => {
    process.env.PATH = savedPath;
    const asked: string[] = [];
    const answers = ["Retry", "Skip"];
    const tools = new AgentTools(tmp(), config(), person(asked, () => answers.shift() ?? "Skip"));
    await tools.runProjectCommand({ command: `${fakeName} --version`, purpose: "x" });
    assert.equal(asked.length, 2);
    assert.match(asked[1]!, /still not there/);
  });

  test("require_prerequisite: a port that is open is available at once; a closed one asks and honours Skip", async () => {
    const server = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const open = (server.address() as net.AddressInfo).port;
    const asked: string[] = [];
    const tools = new AgentTools(tmp(), config(), person(asked, () => "Skip"));
    assert.match(await tools.requirePrerequisite({ kind: "port", port: open, purpose: "the local service" }), /\[AVAILABLE\]/);
    assert.equal(asked.length, 0);
    server.close();
    await new Promise((r) => server.once("close", r));
    const out = await tools.requirePrerequisite({ kind: "port", port: open, purpose: "the local service" });
    assert.match(out, /\[SKIPPED\]/);
    assert.equal(asked.length, 1);
    assert.match(asked[0]!, new RegExp(`port ${open}`));
  });

  test("require_prerequisite rejects what it cannot check", async () => {
    const tools = new AgentTools(tmp(), config(), person([]));
    assert.match(await tools.requirePrerequisite({ kind: "program", name: "a b; rm -rf /", purpose: "x" }), /Not checked/);
    assert.match(await tools.requirePrerequisite({ kind: "port", port: 99999, purpose: "x" }), /Not checked/);
  });
});

describe("compare_images", () => {
  const judged: ImageCompareRequest[] = [];
  const comparer = async (req: ImageCompareRequest): Promise<ImageCompareResult> => {
    judged.push(req);
    return { status: "PASS", summary: "close", criteria: [{ criterion: "same shape", status: "PASS", note: "both round" }] };
  };
  const project = (): string => {
    const root = tmp();
    fs.mkdirSync(path.join(root, ".agent", "screenshots"), { recursive: true });
    fs.writeFileSync(path.join(root, "reference.png"), PNG);
    fs.writeFileSync(path.join(root, ".agent", "screenshots", "out.png"), PNG);
    return root;
  };

  test("compares a reference with an output kept under .agent/, the folder the harness writes its own pictures to", async () => {
    judged.length = 0;
    const tools = new AgentTools(project(), config(), person([]));
    tools.setImageComparer(comparer);
    const out = await tools.compareImages({
      images: [
        { path: "reference.png", label: "reference" },
        { path: ".agent/screenshots/out.png", label: "output" },
      ],
      rubric: "The output is the same shape as the reference.",
    });
    assert.match(out, /advisory/);
    assert.match(out, /Verdict: PASS/);
    assert.match(out, /1 of 6 comparisons used/);
    assert.equal(judged.length, 1);
    assert.deepEqual(judged[0]!.images.map((i) => i.label), ["reference", "output"]);
    assert.match(judged[0]!.images[0]!.dataUrl, /^data:image\/png;base64,/);
  });

  test("a picture outside the project is refused unless its folder is allowed in verification.imageRoots", async () => {
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "photo.png"), PNG);
    const args = { images: [{ path: path.join(outside, "photo.png"), label: "photo" }], rubric: "x" };
    const closed = new AgentTools(project(), config(), person([]));
    closed.setImageComparer(comparer);
    assert.match(await closed.compareImages(args), /outside the project/);
    const open = new AgentTools(project(), config({ verification: { imageRoots: [outside] } }), person([]));
    open.setImageComparer(comparer);
    assert.match(await open.compareImages(args), /Verdict: PASS/);
  });

  test("only picture files, and not secrets", async () => {
    const root = project();
    fs.writeFileSync(path.join(root, "notes.txt"), "hello");
    fs.writeFileSync(path.join(root, ".env"), "KEY=1");
    const tools = new AgentTools(root, config(), person([]));
    tools.setImageComparer(comparer);
    assert.match(await tools.compareImages({ images: [{ path: "notes.txt", label: "a" }], rubric: "x" }), /not a picture/);
    assert.match(await tools.compareImages({ images: [{ path: "missing.png", label: "a" }], rubric: "x" }), /does not exist/);
    assert.match(await tools.compareImages({ images: [], rubric: "x" }), /between 1 and 4/);
    assert.match(await tools.compareImages({ images: [{ path: "reference.png", label: "a" }], rubric: "" }), /write a rubric/);
  });

  test("the same comparison is not repeated, and six per run is the limit", async () => {
    judged.length = 0;
    const tools = new AgentTools(project(), config(), person([]));
    tools.setImageComparer(comparer);
    const images = [{ path: "reference.png", label: "reference" }];
    await tools.compareImages({ images, rubric: "rubric 0" });
    assert.match(await tools.compareImages({ images, rubric: "rubric 0" }), /Not re-run/);
    for (let i = 1; i < 6; i++) await tools.compareImages({ images, rubric: `rubric ${i}` });
    assert.equal(judged.length, 6);
    assert.match(await tools.compareImages({ images, rubric: "rubric 7" }), /6 image comparisons have been used/);
    assert.equal(judged.length, 6);
  });

  test("without a comparer the tool says it is not available", async () => {
    const tools = new AgentTools(project(), config(), person([]));
    assert.match(await tools.compareImages({ images: [{ path: "reference.png", label: "a" }], rubric: "x" }), /not available/);
  });
});
