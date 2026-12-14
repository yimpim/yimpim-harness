/** Results that travel with a worker's end: an answer's summary, files written, and the already-built check. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { answerSummary, existenceSummary, filesIn, reportWork } from "../src/workerReport.js";
import { events } from "../src/events.js";

test("an answer is trimmed and capped; discovery's notes give their description, not raw JSON", () => {
  assert.equal(answerSummary("REPAIR_PLANNER", "  Root cause: a missing import.  "), "Root cause: a missing import.");
  assert.equal(answerSummary("SETUP", "x".repeat(5000))?.length, 900);
  assert.equal(answerSummary("SETUP", "   "), undefined);
  assert.equal(answerSummary("DISCOVERY", '\`\`\`json\n{"shortDescription": "A static site.", "techStack": []}\n\`\`\`'), "A static site.");
});

test("a reported result lists the files written inside the repo", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "report-"));
  fs.mkdirSync(path.join(repo, "design"));
  fs.writeFileSync(path.join(repo, "design", "tokens.css"), "a\nb");
  const seen: any[] = [];
  const off = events.onEmit((e) => seen.push(e));
  reportWork(repo, "DESIGNER", "Chose a warm look.", [...filesIn(path.join(repo, "design")), "../outside.txt", "missing.css"]);
  off();
  assert.deepEqual(seen.map((e) => e.type), ["agent.start", "file.write", "agent.end"]);
  assert.equal(seen[1].path, "design/tokens.css");
  assert.equal(seen[1].added, 2);
  assert.equal(seen[2].summary, "Chose a warm look.");
  fs.rmSync(repo, { recursive: true, force: true });
});

test("the already-built check says how much is left and what", () => {
  const item = (verdict: string, text: string) => ({ verdict, req: { text } });
  const summary = existenceSummary([item("built", "header"), item("missing", "dark mode"), item("manual", "approve")]);
  assert.match(summary, /1 of 2 already in the code, 1 still to do/);
  assert.match(summary, /- missing: dark mode/);
});
