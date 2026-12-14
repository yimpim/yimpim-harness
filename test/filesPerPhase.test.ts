/** How many files a phase may hold is a setting; PROGRESS.md is never its own phase; a worker reports what it read. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLANNER_SYSTEM, plannerSystem } from "../src/prompts.js";
import { withoutProgressPhases } from "../src/planner.js";
import { ConfigSchema } from "../src/config.js";
import { events } from "../src/events.js";

test("one file keeps the strict rule; more files share a phase, up to the number set", () => {
  assert.equal(plannerSystem(1), PLANNER_SYSTEM);
  const grouped = plannerSystem(3);
  assert.match(grouped, /UP TO 3 files/);
  assert.doesNotMatch(grouped, /MUST contain EXACTLY ONE file/);
  assert.match(grouped, /NEVER plan a phase for PROGRESS\.md/);
  assert.match(grouped, /SHARED SYMBOL RENAME/);
  assert.match(plannerSystem(), /UP TO 3 files/);
});

test("the setting defaults to 3 and is bounded", () => {
  assert.equal(ConfigSchema.parse({}).planning.filesPerPhase, 3);
  assert.equal(ConfigSchema.safeParse({ planning: { filesPerPhase: 0 } }).success, false);
});

test("a phase that only edits PROGRESS.md is dropped, unless it is all there is", () => {
  const edit = (...files: string[]) => ({ executor: "EDITOR", files });
  const qa = { executor: "QA", files: [] };
  assert.deepEqual(withoutProgressPhases([edit("a.css"), edit("PROGRESS.md"), qa]), [edit("a.css"), qa]);
  assert.deepEqual(withoutProgressPhases([edit("PROGRESS.md"), qa]), [edit("PROGRESS.md"), qa]);
});

test("a worker's end lists the files it read", () => {
  let end: any;
  const off = events.onEmit((e) => {
    if (e.type === "agent.end") end = e;
  });
  events.emit({ type: "agent.start", agent: "DISCOVERY", models: [] } as any);
  events.emit({ type: "tool.call", agent: "DISCOVERY", tool: "read_file", target: "index.html" });
  events.emit({ type: "tool.call", agent: "DISCOVERY", tool: "read_file", target: "index.html" });
  events.emit({ type: "tool.call", agent: "DISCOVERY", tool: "get_file_outline", paths: ["a.css", "b.css"] });
  events.emit({ type: "tool.call", agent: "DISCOVERY", tool: "search_code", target: "about" });
  events.emit({ type: "agent.end", agent: "DISCOVERY", rounds: 1, outcome: "completed" });
  off();
  assert.deepEqual(end.filesRead, ["index.html", "a.css", "b.css"]);
});
