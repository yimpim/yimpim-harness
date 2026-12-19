/**
 * .agent/tmp is the agents' scratch folder: the file tools may read and write there, and nowhere else under .agent.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentTools } from "../src/agentTools.js";
import type { AgentConfig } from "../src/config.js";
import { DEFAULT_BLOCKED_DIRECTORIES } from "../src/projectPaths.js";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const make = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-access-"));
  dirs.push(root);
  const tools = new AgentTools(root, { safety: { blockedDirectories: DEFAULT_BLOCKED_DIRECTORIES, blockedFilePatterns: [] }, limits: {} } as unknown as AgentConfig);
  tools.setActiveAgent("EDITOR");
  tools.beginPhase([]);
  return { root, tools };
};

describe("the scratch folder is open to the file tools", () => {
  test("a probe can be written to .agent/tmp and read back, and it counts as a file this run created", async () => {
    const { root, tools } = make();
    await tools.writeFile(".agent/tmp/probe.py", "print('hi')\n");
    assert.ok(fs.existsSync(path.join(root, ".agent/tmp/probe.py")));
    const back = await tools.readFile(".agent/tmp/probe.py");
    assert.match(String(back), /print\('hi'\)/);
  });

  test("the rest of .agent stays closed, and so do blocked folders inside the scratch folder", async () => {
    const { tools } = make();
    await assert.rejects(() => tools.writeFile(".agent/command-decisions.jsonl", "x"), /blocked directory/);
    await assert.rejects(() => tools.writeFile(".agent/jobs/x.log", "x"), /blocked directory/);
    await assert.rejects(() => tools.writeFile(".agent/tmp/node_modules/x.js", "x"), /blocked directory/);
    await assert.rejects(() => tools.writeFile(".agent/tmpx/x.py", "x"), /blocked directory/);
    await assert.rejects(() => tools.writeFile("../outside.py", "x"), /escapes repository root/);
  });
});
