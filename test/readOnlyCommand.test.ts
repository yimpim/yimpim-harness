/** A plain read of secret-free project files runs without a vote; anything else still goes to the judges. Judge calls are counted. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plainRead } from "../src/readOnlyCommand.js";
import { events } from "../src/events.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "plainread-"));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
const write = (dir: string, name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
write(root, "styles.css", ".a { letter-spacing: 0; --color-token: var(--x); }");
write(root, ".env", "A=1");
write(root, "src/keys.ts", `export const apiKey = "abcd1234efgh5678ijkl";`);
write(root, "src/aws.ts", "const id = 'AKIAABCDEFGHIJKLMNOP';");
write(root, "config.yaml", "x: 1");
write(root, "notes/secret-plan.txt", "hello");
write(outside, "other.txt", "hello");

const req = (argv: string[], extra: Record<string, unknown> = {}) => ({ argv, label: argv.join(" "), purpose: "look", cwd: root, repoRoot: root, created: [], ...extra });
const allowed = (argv: string[], extra: Record<string, unknown> = {}) => plainRead(req(argv, extra))?.allow === true;

test("searching and reading ordinary project files needs no vote", () => {
  for (const argv of [
    ["findstr", "/n", "letter-spacing", "styles.css"],
    ["findstr", "/n", "/r", "#[0-9a-fA-F][0-9a-fA-F]", "styles.css"],
    ["findstr", "/n", "/r", "letter-spacing:0 letter-spacing:-", "styles.css"],
    ["grep", "-n", "-A", "2", "color", "styles.css"],
    ["head", "-n", "5", "styles.css"],
    ["wc", "-l", "styles.css"],
  ]) {
    assert.ok(allowed(argv), argv.join(" "));
  }
});

test("secret files, secrets inside ordinary files, and anything outside the project go to the judges", () => {
  for (const file of [".env", "src/keys.ts", "src/aws.ts", "config.yaml", "notes/secret-plan.txt", path.join(outside, "other.txt"), "../x", "missing.txt"]) {
    assert.ok(!allowed(["findstr", "/n", "a", file]), file);
  }
  assert.ok(!allowed(["findstr", "/n", "a", "styles.css", ".env"]), "one secret file among several is enough");
});

test("recursion, wildcards, pattern files, writing syntax, other programs and flagged commands go to the judges", () => {
  for (const argv of [
    ["findstr", "/s", "a", "styles.css"],
    ["findstr", "/g:list.txt", "styles.css"],
    ["findstr", "/n", "a", "*.css"],
    ["grep", "-r", "a", "."],
    ["grep", "--include=*.env", "a", "styles.css"],
    ["findstr", "/n", "a", "styles.css", ">", "out.txt"],
    ["findstr", "/c:%API_KEY%", "styles.css"],
    ["findstr", "/n", "a"],
    ["del", "styles.css"],
    ["node", "styles.css"],
    ["./findstr", "a", "styles.css"],
    ["rg", "a", "styles.css"],
  ]) {
    assert.ok(!allowed(argv), argv.join(" "));
  }
  assert.ok(!allowed(["findstr", "a", "styles.css"], { notes: ["needs extra care: something"] }));
  assert.ok(!allowed(["findstr", "a", "styles.css"], { show: ["src/a.ts"] }));
});

test("a program of the same name planted in the project is never waved through", () => {
  write(root, "findstr.exe", "x");
  assert.ok(!allowed(["findstr", "a", "styles.css"]));
  fs.rmSync(path.join(root, "findstr.exe"));
});

test("hidden judge calls are counted on the worker that asked, not lost", () => {
  const ends: any[] = [];
  const off = events.onEmit((e) => {
    if (e.type === "agent.end") ends.push(e);
  });
  const use = (model: string, total: number, cost: number) => events.recordUsage("SECURITY", model, { prompt: total, completion: 0, total, cost });
  events.emit({ type: "agent.start", agent: "SECURITY", models: ["m/a", "m/b"] } as any);
  for (const model of ["m/a", "m/b"]) events.emit({ type: "agent.start", agent: "SECURITY", models: [model], background: true } as any);
  use("m/a", 10, 0.01);
  use("m/b", 20, 0.02);
  for (let i = 0; i < 2; i++) events.emit({ type: "agent.end", agent: "SECURITY", rounds: 1, outcome: "completed", background: true });
  events.emit({ type: "agent.end", agent: "SECURITY", rounds: 1, outcome: "completed" });
  off();
  const panel = ends.at(-1);
  assert.equal(panel.tokensUsed, 30);
  assert.ok(Math.abs(panel.costUsd - 0.03) < 1e-9);
  assert.equal(panel.models.length, 2);
});
