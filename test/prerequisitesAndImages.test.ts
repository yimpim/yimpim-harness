/**
 * The general pieces behind "stop and ask when something is missing" and "compare pictures against a rubric": the probes, the Retry loop, the refreshed PATH, which image files may be
 * named, how a vision reply is read, and the verifier's two methods with a stand-in model. No model is called and nothing is installed.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { prerequisiteName, probePrerequisite, refreshedEnv, which } from "../src/capabilities.js";
import { awaitPrerequisite, prerequisiteQuestion, RETRY, SKIP, type AskPerson } from "../src/prerequisites.js";
import { MAX_FILE_BYTES } from "../src/attachments.js";
import { formatImageCompare, loadImageInput, parseImageCompare } from "../src/imageInputs.js";
import { AutonomousVerifier } from "../src/verifierTools.js";
import { EvidenceLedger } from "../src/evidence.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-pi-"));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe("probing a prerequisite", () => {
  test("a program that exists is found, and one that does not is not", async () => {
    assert.equal((await probePrerequisite({ kind: "program", name: "node" })).ok, true);
    const missing = await probePrerequisite({ kind: "program", name: "yimpim-no-such-program-xyz" });
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /not found/);
  });

  test("a name that is not a plain program name is refused, never run", async () => {
    for (const bad of ["a b", "x; ls", "x|y", "$(id)", "", "'q'"]) assert.equal((await probePrerequisite({ kind: "program", name: bad })).ok, false, bad);
  });

  test("a service on this computer: listening is ok, nothing listening is not, and only loopback is ever contacted", async () => {
    const server = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as net.AddressInfo).port;
    assert.equal((await probePrerequisite({ kind: "tcp", port })).ok, true);
    server.close();
    await new Promise((r) => server.once("close", r));
    assert.equal((await probePrerequisite({ kind: "tcp", port })).ok, false);
    const remote = await probePrerequisite({ kind: "tcp", port: 80, host: "example.com" });
    assert.equal(remote.ok, false);
    assert.match(remote.detail, /only services on this computer/);
    assert.equal((await probePrerequisite({ kind: "tcp", port: 0 })).ok, false);
  });

  test("it reads naturally", () => {
    assert.equal(prerequisiteName({ kind: "program", name: "ffmpeg" }), "ffmpeg");
    assert.equal(prerequisiteName({ kind: "tcp", port: 8188 }), "the local service on port 8188");
  });
});

describe("the refreshed PATH", () => {
  test("keeps what the environment had, and adds a folder put on this process's PATH since", () => {
    const dir = tmp();
    const saved = process.env.PATH;
    try {
      const base = { PATH: "C:\\one" };
      process.env.PATH = `${dir}${path.delimiter}${saved}`;
      const env = refreshedEnv(base);
      const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH")!;
      const list = (env[key] ?? "").split(path.delimiter);
      assert.ok(list.includes(dir), "the new folder is there");
      assert.ok(list.includes("C:\\one"), "the original one is kept");
      assert.equal(list.length, new Set(list.map((d) => d.toLowerCase())).size, "no folder twice");
    } finally {
      process.env.PATH = saved;
    }
  });

  test("on Windows the machine's own folders come from the registry, so a fresh install is found", { skip: process.platform !== "win32" }, () => {
    const env = refreshedEnv({ PATH: "C:\\only" });
    assert.match(String(env.PATH ?? env.Path), /system32/i);
  });

  test("which can be given the environment to search", () => {
    const dir = tmp();
    const name = "yimpim-which-probe";
    fs.writeFileSync(path.join(dir, process.platform === "win32" ? `${name}.cmd` : name), process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", { mode: 0o755 });
    assert.equal(which(name), null);
    // one spelling of PATH only: a shell on Windows can leave both Path and PATH in the environment, and which one a program reads is its own business
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (k.toUpperCase() !== "PATH") env[k] = v;
    env[process.platform === "win32" ? "Path" : "PATH"] = `${dir}${path.delimiter}${process.env.PATH}`;
    assert.ok(which(name, env));
  });
});

describe("the Retry loop", () => {
  const ask = (answers: string[], asked: string[] = []): AskPerson => async (q) => (asked.push(q), answers.shift() ?? "");

  test("passes at once when the thing is there, and asks nobody", async () => {
    const asked: string[] = [];
    const r = await awaitPrerequisite({ kind: "program", name: "x" }, { ask: ask([], asked), check: async () => ({ ok: true, detail: "there" }) });
    assert.deepEqual(r, { available: true, skipped: false, asked: 0 });
    assert.equal(asked.length, 0);
  });

  test("Retry checks again and carries on once it is there", async () => {
    let calls = 0;
    const r = await awaitPrerequisite({ kind: "tcp", port: 8188 }, { ask: ask([RETRY]), check: async () => (++calls < 2 ? { ok: false, detail: "nothing is listening" } : { ok: true, detail: "up" }) });
    assert.deepEqual(r, { available: true, skipped: false, asked: 1 });
  });

  test("a second miss asks again and says it is still not there", async () => {
    const asked: string[] = [];
    const r = await awaitPrerequisite({ kind: "program", name: "x" }, { ask: ask([RETRY, SKIP], asked), check: async () => ({ ok: false, detail: "x was not found" }) });
    assert.equal(r.skipped, true);
    assert.equal(asked.length, 2);
    assert.match(asked[1]!, /still not there/);
  });

  test("no answer, an empty answer or anything but an explicit Retry means Skip, so an unattended run never waits or spins", async () => {
    for (const answer of ["", "no", "maybe", "skip", "yes", "y"]) {
      const r = await awaitPrerequisite({ kind: "program", name: "x" }, { ask: ask([answer]), check: async () => ({ ok: false, detail: "gone" }) });
      assert.equal(r.skipped, true, answer);
    }
  });

  test("a Retry that keeps coming back at once is something answering for the person, so it ends as Skip instead of looping", async () => {
    let checks = 0;
    const r = await awaitPrerequisite({ kind: "program", name: "x" }, { ask: async () => RETRY, check: async () => (checks++, { ok: false, detail: "gone" }) });
    assert.equal(r.skipped, true);
    assert.ok(checks <= 4, `checked ${checks} times`);
  });

  test("a Retry that takes a person's time counts as a real one, however many there are", async () => {
    let n = 0;
    const slow: AskPerson = async () => {
      await new Promise((res) => setTimeout(res, 450));
      return ++n < 5 ? RETRY : SKIP;
    };
    const r = await awaitPrerequisite({ kind: "program", name: "x" }, { ask: slow, check: async () => ({ ok: false, detail: "gone" }) });
    assert.equal(r.asked, 5);
  });

  test("the card names what is missing, why, and what to do", () => {
    const q = prerequisiteQuestion({ kind: "program", name: "ffmpeg" }, { ok: false, detail: "ffmpeg was not found on PATH" }, "turning the clip into frames", false);
    assert.match(q, /Missing dependency or unreachable service: ffmpeg\./);
    assert.match(q, /Needed for: turning the clip into frames/);
    assert.match(q, /install or start it, then tap Retry/);
  });
});

describe("which images may be named", () => {
  test("a picture inside the project is read, and so is one under .agent/, where the harness keeps its own screenshots, uploads and job output", async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, ".agent", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(root, "a.png"), PNG);
    fs.writeFileSync(path.join(root, ".agent", "attachments", "photo.JPG"), PNG);
    assert.equal((await loadImageInput("a.png", { repoRoot: root })).ok, true);
    const hidden = await loadImageInput(".agent/attachments/photo.JPG", { repoRoot: root });
    assert.equal(hidden.ok, true);
    if (hidden.ok) assert.match(hidden.dataUrl, /^data:image\/jpeg;base64,/);
  });

  test("outside the project is refused, until the folder is allowed", async () => {
    const root = tmp();
    const other = tmp();
    fs.writeFileSync(path.join(other, "p.png"), PNG);
    const file = path.join(other, "p.png");
    const closed = await loadImageInput(file, { repoRoot: root });
    assert.equal(closed.ok, false);
    assert.equal((await loadImageInput(file, { repoRoot: root, extraRoots: [other] })).ok, true);
    assert.equal((await loadImageInput("../" + path.basename(other) + "/p.png", { repoRoot: root })).ok, false, "a relative way out is the same");
  });

  test("a link that leads out of the project is followed to where it really points, and refused", { skip: process.platform === "win32" }, async () => {
    const root = tmp();
    const other = tmp();
    fs.writeFileSync(path.join(other, "p.png"), PNG);
    fs.symlinkSync(path.join(other, "p.png"), path.join(root, "link.png"));
    assert.equal((await loadImageInput("link.png", { repoRoot: root })).ok, false);
  });

  test("only picture files, and never a secrets file", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "notes.txt"), "x");
    fs.writeFileSync(path.join(root, ".env"), "K=1");
    fs.writeFileSync(path.join(root, "secret-key.png"), PNG);
    const reason = async (n: string): Promise<string> => {
      const r = await loadImageInput(n, { repoRoot: root });
      return r.ok ? "ok" : r.reason;
    };
    assert.match(await reason("notes.txt"), /not a picture/);
    assert.match(await reason(".env"), /not a picture/);
    assert.match(await reason("nope.png"), /does not exist/);
    assert.match(await reason(""), /no path/);
  });

  test("a picture that is too large to send is scaled down, never refused", async (t) => {
    let canvas: typeof import("@napi-rs/canvas");
    try {
      canvas = await import("@napi-rs/canvas");
    } catch {
      return t.skip("the canvas library is not available here");
    }
    const root = tmp();
    // noise does not compress, so this is well over the limit as a png
    const side = 2600;
    const c = canvas.createCanvas(side, side);
    const ctx = c.getContext("2d");
    const data = ctx.createImageData(side, side);
    for (let i = 0; i < data.data.length; i++) data.data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256);
    ctx.putImageData(data, 0, 0);
    const big = await c.encode("png");
    assert.ok(big.length > MAX_FILE_BYTES, `the test picture is ${big.length} bytes`);
    fs.writeFileSync(path.join(root, "big.png"), big);
    const r = await loadImageInput("big.png", { repoRoot: root });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.match(r.scaledNote ?? "", /scaled down from .* MB/);
    const bytes = Buffer.from(r.dataUrl.split(",")[1]!, "base64");
    assert.ok(bytes.length <= MAX_FILE_BYTES, `sent ${bytes.length} bytes`);
    const back = await canvas.loadImage(bytes);
    assert.ok(back.width < side && back.width > 100, `scaled to ${back.width} wide`);
    assert.equal(Math.abs(back.width / back.height - 1) < 0.01, true, "the shape is kept");
  });

  test("a picture under the limit is sent exactly as it is", async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "a.png"), PNG);
    const r = await loadImageInput("a.png", { repoRoot: root });
    assert.equal(r.ok && r.scaledNote, undefined);
    assert.equal(r.ok && r.dataUrl.split(",")[1], PNG.toString("base64"));
  });
});

describe("reading a vision reply", () => {
  test("a clean pass stays a pass", () => {
    const r = parseImageCompare(JSON.stringify({ status: "PASS", summary: "ok", criteria: [{ criterion: "a", status: "PASS", note: "n" }] }));
    assert.equal(r.status, "PASS");
  });

  test("a pass that has a failed or unjudged criterion is not a pass", () => {
    assert.equal(parseImageCompare(JSON.stringify({ status: "PASS", criteria: [{ criterion: "a", status: "PASS" }, { criterion: "b", status: "FAIL" }] })).status, "FAIL");
    assert.equal(parseImageCompare(JSON.stringify({ status: "PASS", criteria: [{ criterion: "a", status: "INCONCLUSIVE" }] })).status, "INCONCLUSIVE");
  });

  test("anything unreadable, or an unknown status, is inconclusive, never a pass", () => {
    assert.equal(parseImageCompare("not json").status, "INCONCLUSIVE");
    assert.equal(parseImageCompare(JSON.stringify({ status: "LOOKS GOOD" })).status, "INCONCLUSIVE");
    assert.equal(parseImageCompare("{}").status, "INCONCLUSIVE");
  });

  test("what the agent reads says it is advisory and how many comparisons are left", () => {
    const text = formatImageCompare({ status: "FAIL", summary: "the output is square", criteria: [{ criterion: "round", status: "FAIL", note: "has corners" }] }, 2, 6);
    assert.match(text, /advisory/);
    assert.match(text, /Verdict: FAIL — the output is square/);
    assert.match(text, /\[FAIL\] round — has corners/);
    assert.match(text, /2 of 6/);
  });
});

describe("the verifier's two new methods", () => {
  const verifier = (reply: string, seen: any[] = []): AutonomousVerifier => {
    const client = { complete: async (_models: string[], messages: any[]) => (seen.push(messages), { content: reply }) };
    const config = { models: { verifier: ["m/verifier"] }, verification: { requires: [{ program: "yimpim-no-such-program-xyz" }, { port: 1 }] } };
    return new AutonomousVerifier(tmp(), client as any, {} as any, config as any);
  };

  test("compareImages sends every picture with its label and the rubric, and reads the verdict", async () => {
    const seen: any[] = [];
    const v = verifier(JSON.stringify({ status: "PASS", summary: "match", criteria: [{ criterion: "same", status: "PASS", note: "yes" }] }), seen);
    const r = await v.compareImages({ rubric: "Is the output the same as the reference?", images: [{ label: "reference", dataUrl: "data:image/png;base64,AAA" }, { label: "output", dataUrl: "data:image/png;base64,BBB" }] });
    assert.equal(r.status, "PASS");
    const user = seen[0][1].content;
    assert.match(user[0].text, /Is the output the same as the reference\?/);
    assert.deepEqual(user.filter((p: any) => p.type === "text").slice(1).map((p: any) => p.text), ["Picture 1: reference", "Picture 2: output"]);
    assert.equal(user.filter((p: any) => p.type === "image_url").length, 2);
  });

  test("compareImages that cannot get an answer is inconclusive, not a pass", async () => {
    const client = { complete: async () => { throw new Error("model down"); } };
    const v = new AutonomousVerifier(tmp(), client as any, {} as any, { models: { verifier: ["m"] } } as any);
    const r = await v.compareImages({ rubric: "x", images: [{ label: "a", dataUrl: "data:image/png;base64,AAA" }] });
    assert.equal(r.status, "INCONCLUSIVE");
    assert.match(r.summary, /model down/);
  });

  test("a required thing that is missing stops and asks; Skip is recorded as not checked and not asked again", async () => {
    const asked: string[] = [];
    const v = verifier("{}");
    v.setPrerequisiteAsk(async (q) => (asked.push(q), SKIP));
    const ledger = new EvidenceLedger();
    await (v as any).checkRequiredPrerequisites(ledger);
    assert.equal(asked.length, 2);
    assert.match(asked[0]!, /yimpim-no-such-program-xyz/);
    assert.match(asked[1]!, /port 1/);
    await (v as any).checkRequiredPrerequisites(ledger);
    assert.equal(asked.length, 2, "not asked again");
    assert.equal((ledger as any).entries.filter((e: any) => e.gate === "prerequisite").length, 4);
  });

  test("with nothing listed, nothing is checked", async () => {
    const client = { complete: async () => ({ content: "{}" }) };
    const v = new AutonomousVerifier(tmp(), client as any, {} as any, { models: { verifier: ["m"] } } as any);
    const asked: string[] = [];
    v.setPrerequisiteAsk(async (q) => (asked.push(q), SKIP));
    await (v as any).checkRequiredPrerequisites(new EvidenceLedger());
    assert.equal(asked.length, 0);
  });
});
