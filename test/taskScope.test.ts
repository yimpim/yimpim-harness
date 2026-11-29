import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { TaskScopeController, isPrePlanStage } from "../src/taskScope.js";
import { translateForRemote, DISCOVER_AND_PLAN_PHASE_ID } from "../src/remoteEventTranslator.js";

describe("TaskScopeController", () => {
  it("tracks open -> setRoadmap -> setPhase -> close coordinate transitions cleanly", () => {
    const scope = new TaskScopeController();
    assert.equal(scope.running, false);
    assert.equal(scope.activeTaskId, null);
    assert.deepEqual(scope.coordinates(), {
      jobId: null,
      taskId: null,
      roadmapId: null,
      roadmapUnitId: null,
      phaseId: null,
    });

    const id = scope.open({ taskId: "task-100", roadmapId: "rm-1", roadmapUnitId: "u-1", jobId: "job-7" });
    assert.equal(id, "task-100");
    assert.equal(scope.running, true);
    assert.equal(scope.activeTaskId, "task-100");
    assert.equal(scope.currentTaskId, "task-100");
    assert.deepEqual(scope.coordinates(), {
      jobId: "job-7",
      taskId: "task-100",
      roadmapId: "rm-1",
      roadmapUnitId: "u-1",
      phaseId: null,
    });

    scope.setPhase("phase-1");
    assert.equal(scope.phaseId, "phase-1");
    assert.equal(scope.coordinates().phaseId, "phase-1");

    scope.setRoadmap("rm-2", "u-2");
    assert.equal(scope.roadmapId, "rm-2");
    assert.equal(scope.roadmapUnitId, "u-2");

    const closedId = scope.close();
    assert.equal(closedId, "task-100");
    assert.equal(scope.running, false);
    assert.equal(scope.activeTaskId, null);
    assert.equal(scope.currentTaskId, "task-100");
    // The job is kept after close (like the last task id), for the idle-time wire.
    assert.deepEqual(scope.coordinates(), {
      jobId: "job-7",
      taskId: null,
      roadmapId: null,
      roadmapUnitId: null,
      phaseId: null,
    });
  });

  it("identifies pre-plan stages accurately", () => {
    assert.equal(isPrePlanStage("intake"), true);
    assert.equal(isPrePlanStage("pre_plan"), true);
    assert.equal(isPrePlanStage("planning"), true);
    assert.equal(isPrePlanStage("execution"), false);
    assert.equal(isPrePlanStage("polish"), false);
    assert.equal(isPrePlanStage("cleanup"), false);
    assert.equal(isPrePlanStage(undefined), false);
  });
});

describe("translateForRemote with unified stage & roadmap coordinates", () => {
  it("folds intake and pre_plan workers into Discover & Plan and forwards roadmap coordinates", () => {
    const translated = translateForRemote(
      {
        type: "agent.start",
        at: "2026-11-28T18:00:00.000Z",
        agent: "ROADMAP_PLANNER",
        role: "planner",
        stage: "intake",
      },
      undefined,
      "task-rm-plan",
      "w-1",
      true,
      { roadmapId: "rm-2026", roadmapUnitId: null },
    );

    assert.ok(translated);
    assert.equal(translated.kind, "worker.start");
    assert.equal(translated.payload.taskId, "task-rm-plan");
    assert.equal(translated.payload.stage, "intake");
    assert.equal(translated.payload.parentPhaseId, DISCOVER_AND_PLAN_PHASE_ID);
    assert.equal(translated.payload.roadmapId, "rm-2026");
    assert.equal(translated.payload.roadmapUnitId, undefined);
  });

  it("preserves polish stage without forcing Discover & Plan parentPhaseId", () => {
    const translated = translateForRemote(
      {
        type: "agent.start",
        at: "2026-11-28T18:05:00.000Z",
        agent: "DESIGNER",
        role: "editor",
        stage: "polish",
      },
      undefined,
      "task-build-1",
      "w-2",
      true,
      { roadmapId: "rm-2026", roadmapUnitId: "u-1" },
    );

    assert.ok(translated);
    assert.equal(translated.kind, "worker.start");
    assert.equal(translated.payload.stage, "polish");
    assert.equal(translated.payload.parentPhaseId, undefined);
    assert.equal(translated.payload.roadmapId, "rm-2026");
    assert.equal(translated.payload.roadmapUnitId, "u-1");
  });
});

describe("index.ts TaskScope lifecycle invariants", () => {
  const indexSrc = fs.readFileSync(path.resolve("src/index.ts"), "utf8");

  it("runs polishAfter before endTask('done') so post-build DESIGNER never leaks taskId: ''", () => {
    const polishIdx = indexSrc.indexOf('const { polishAfter } = await import("./uiPolish.js");');
    const doneIdx = indexSrc.indexOf('endTask("done",', polishIdx);
    assert.ok(polishIdx > 0, "Expected polishAfter block in src/index.ts");
    assert.ok(doneIdx > polishIdx, "Expected endTask('done', ...) to occur after polishAfter block");
  });

  it("wraps changeRoadmap calls in asOwnTask so roadmap revisions never emit taskId: ''", () => {
    const matches = [...indexSrc.matchAll(/changeRoadmap\(/g)];
    assert.ok(matches.length >= 2, "Expected at least 2 changeRoadmap call sites");
    for (const m of matches) {
      const start = Math.max(0, (m.index ?? 0) - 240);
      const snippet = indexSrc.slice(start, (m.index ?? 0) + 40);
      assert.ok(
        snippet.includes("asOwnTask("),
        `Expected changeRoadmap call to be wrapped in asOwnTask: ${snippet}`,
      );
    }
  });
});
