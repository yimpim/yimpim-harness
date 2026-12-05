/**
 * What earlier runs found is kept across runs: a ledger seeded from the run folders already on disk, a first search that is not the same every time, and a check that
 * marks down or throws out a pitch that repeats something already built. It is only ever an exclusion list, never an example.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyBlacklist } from "../src/venture/funnel.js";
import { ANGLES, blacklistText } from "../src/venture/prompts.js";
import { entryOf, HISTORY_FILE, LEGACY_FIRST_ANGLE, loadHistory, noveltyOf, pickAngle, readHistory, recentBuildLines, recentlyBuilt, recordAngle, recordHistory, seedBlacklist, verticalOf } from "../src/venture/history.js";

const roots: string[] = [];
const tmp = (): string => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "history-"));
  roots.push(r);
  return r;
};
after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

interface Fixture {
  slug: string;
  name: string;
  audience: string;
  pain: string;
  cleared?: boolean;
  built?: { ok: boolean };
}
/** A run folder as a discovery run leaves it: just what the ledger reads. */
function runFolder(out: string, runId: string, candidates: Fixture[], extra: Record<string, unknown> = {}): void {
  const dir = path.join(out, runId);
  fs.mkdirSync(dir, { recursive: true });
  const at = `2026-12-0${(runId.length % 5) + 1}T10:00:00.000Z`;
  fs.writeFileSync(
    path.join(dir, "candidates.json"),
    JSON.stringify({
      runId,
      createdAt: runId.startsWith("2026") ? runId.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3") + ".000Z" : at,
      bar: 6,
      ...extra,
      candidates: candidates.map((c, i) => ({
        slug: c.slug,
        rank: i + 1,
        clearedBar: c.cleared ?? !!c.built,
        kept: !!c.built,
        name: c.name,
        oneLiner: c.pain,
        audience: c.audience,
        pain: c.pain,
        idea: { id: c.slug, name: c.name },
        ...(c.built ? { built: { at: "2026-12-04T12:00:00.000Z", folder: path.join(dir, c.slug), ok: c.built.ok } } : {}),
      })),
    })
  );
}

/** Folders shaped like the ones the real runs left. */
function realistic(out: string): void {
  runFolder(out, "2026-12-04T00-14-28", [
    { slug: "dotpayxml", name: "DotPayXML", audience: "electrical subcontractors", pain: "weekly certified payroll WH-347 for prevailing wage jobs", built: { ok: true } },
    { slug: "flowcertify", name: "FlowCertify", audience: "plumbers", pain: "annual backflow assembly test certificates to the water district", cleared: false },
  ]);
  runFolder(out, "2026-12-04T03-34-02", [{ slug: "subprevail", name: "SubPrevail WH-347", audience: "subcontractors on federal jobs", pain: "certified payroll forms under Davis-Bacon", built: { ok: true } }]);
  runFolder(out, "2026-12-04T19-16-18", [
    { slug: "septicselfinspect", name: "SepticSelfInspect", audience: "septic pumpers", pain: "septic system inspection reports for the county", built: { ok: false } },
    { slug: "backflowpass", name: "BackflowPass", audience: "irrigation contractors", pain: "backflow test results filed by hand", cleared: false },
  ]);
  runFolder(out, "2026-12-05T00-34-12", [{ slug: "prevailform", name: "PrevailForm 2025", audience: "electrical subcontractors", pain: "certified payroll WH-347 every week", built: { ok: true } }]);
}

describe("which corner a venture is in", () => {
  test("the ventures the runner kept re-finding are each in their own corner, and other kinds of work are told apart from them", () => {
    const tag = (name: string, audience: string, problem: string) => verticalOf({ name, audience, problem });
    assert.equal(tag("PrevailForm 2025", "electrical subcontractors", "certified payroll WH-347 every week"), "construction-payroll");
    assert.equal(tag("DotPayrollXML", "contractors", "payroll XML for the DOL"), "construction-payroll");
    assert.equal(tag("SepticFieldNote", "septic pumpers", "field notes for septic system manifests"), "septic-wastewater");
    assert.equal(tag("FlowCertify", "plumbers", "annual backflow assembly test certificates"), "backflow-plumbing");
    assert.equal(tag("AgSprayLog", "farm operators", "pesticide spray records"), "ag-pesticide-logs");
    assert.equal(tag("Quote Pad", "small agencies", "comparing supplier quotes by hand"), "supplier-quotes");
    assert.equal(tag("Reorder Pal", "shop owners", "inventory reorder forecasting in spreadsheets"), "inventory-reorder");
    assert.equal(tag("Job Pricer", "home services crews", "estimating a job takes an evening"), "job-estimating");
    assert.equal(tag("Odd One", "beekeepers", "tracking hive health"), "beekeepers");
  });
});

describe("the ledger on disk", () => {
  test("is seeded from the run folders already there: built, failed and judged-out ventures, and not the ones that cleared the bar and were never built", () => {
    const out = tmp();
    realistic(out);
    runFolder(out, "2026-12-05T01-00-00", [{ slug: "waiting", name: "Waiting Tool", audience: "x", pain: "y", cleared: true }]);
    const h = loadHistory(out);
    const by = Object.fromEntries(h.entries.map((e) => [e.name, e.outcome]));
    assert.deepEqual(by, { DotPayXML: "built", FlowCertify: "rejected", "SubPrevail WH-347": "built", SepticSelfInspect: "failed", BackflowPass: "rejected", "PrevailForm 2025": "built" });
    assert.ok(fs.existsSync(path.join(out, HISTORY_FILE)), "written beside the runs");
    for (const e of h.entries) assert.ok(e.audience && e.verticalTag && e.problemSummary && e.runId && e.at, e.name + " is complete");
    assert.equal(h.angles.length, 5, "every run that had no topic is counted as having started from the one angle there was");
    assert.ok(h.angles.every((a) => a.angle === LEGACY_FIRST_ANGLE));
  });

  test("is not added to twice, takes a run folder that appears later, and survives a missing or broken file", () => {
    const out = tmp();
    realistic(out);
    const first = loadHistory(out);
    assert.equal(loadHistory(out).entries.length, first.entries.length);
    runFolder(out, "2026-12-06T09-00-00", [{ slug: "newer", name: "Newer Tool", audience: "a", pain: "b", cleared: false }]);
    assert.equal(loadHistory(out).entries.length, first.entries.length + 1);
    fs.writeFileSync(path.join(out, HISTORY_FILE), "{ broken");
    assert.deepEqual(readHistory(out).entries, []);
    assert.equal(loadHistory(tmp()).entries.length, 0, "an empty folder is an empty history");
    assert.equal(loadHistory(path.join(out, "nowhere")).entries.length, 0);
  });

  test("a venture judged out and later built is one entry, and a run's angle is noted once", () => {
    const out = tmp();
    const rejected = entryOf({ name: "Quote Pad", audience: "agencies", problem: "slow quotes" }, "rejected", "run1", "quote-pad");
    recordHistory(out, [rejected]);
    recordHistory(out, [{ ...rejected, outcome: "built" }]);
    assert.deepEqual(readHistory(out).entries.map((e) => [e.name, e.outcome]), [["Quote Pad", "built"]]);
    recordAngle(out, "hate dealing with", "run1");
    recordAngle(out, "something else", "run1");
    assert.deepEqual(readHistory(out).angles.map((a) => a.angle), ["hate dealing with"]);
  });
});

describe("where the first search starts", () => {
  test("is an angle not used lately, repeatable for a run, and different from the last runs'", () => {
    const out = tmp();
    const first = pickAngle(ANGLES, readHistory(out), "run-a");
    assert.equal(pickAngle(ANGLES, readHistory(out), "run-a"), first, "the same run id picks the same angle");
    const seen = new Set<string>();
    for (let i = 0; i < ANGLES.length - 1; i++) {
      const angle = pickAngle(ANGLES, readHistory(out), "run-" + i);
      assert.ok(!seen.has(angle), "no angle comes round again before the others have had a turn: " + angle);
      seen.add(angle);
      recordAngle(out, angle, "run-" + i);
    }
  });

  test("the old first angle the runs on disk all used is not where the next run starts", () => {
    const out = tmp();
    realistic(out);
    const h = loadHistory(out);
    for (let i = 0; i < 20; i++) assert.notEqual(pickAngle([LEGACY_FIRST_ANGLE, ...ANGLES], h, "seed-" + i), LEGACY_FIRST_ANGLE);
  });
});

describe("what a new run is told to keep away from", () => {
  test("every earlier venture goes on the do-not-repeat list, and the corners recently built in go on it as exclusions, never as examples", () => {
    const out = tmp();
    realistic(out);
    const list = emptyBlacklist();
    seedBlacklist(list, loadHistory(out));
    assert.ok(list.ideas.some((l) => l.startsWith("PrevailForm 2025:")));
    assert.ok(list.ideas.some((l) => l.startsWith("FlowCertify:")), "a venture judged out is on it too");
    assert.ok(list.verticals.some((v) => /construction payroll \(already built: .*PrevailForm 2025/.test(v)));
    assert.ok(list.verticals.some((v) => /septic wastewater/.test(v)));
    assert.ok(!list.verticals.some((v) => /backflow/.test(v)), "a corner only judged out, never built, is not a built corner");
    const text = blacklistText(list);
    assert.match(text, /DO NOT REPEAT these ideas, rejected or already built, or their categories/);
    assert.match(text, /exclusion list: look somewhere else, and do not treat these as examples/);
  });

  test("the recent builds are shown to the judges as lines, newest runs only: a build from more than five runs ago does not count", () => {
    const out = tmp();
    realistic(out);
    const h = loadHistory(out);
    assert.equal(recentlyBuilt(h).length, 4, "built or failed, not judged out");
    assert.ok(recentBuildLines(h).every((l) => l.includes("(") && l.includes(":")));
    for (let i = 0; i < 6; i++) h.entries.push(entryOf({ name: "Filler " + i, audience: "a", problem: "b" }, "rejected", "later-" + i, "f" + i, "2026-12-0" + (6 + (i % 3)) + "T0" + i + ":00:00.000Z"));
    assert.equal(recentlyBuilt(h).length, 0, "six newer runs push the earlier builds out of the recent five");
  });
});

describe("a pitch that repeats something already done", () => {
  const seeded = () => {
    const out = tmp();
    realistic(out);
    return loadHistory(out);
  };

  test("the same venture with a new name is thrown out: the same corner and mostly the same problem as one already built", () => {
    const h = seeded();
    const n = noveltyOf({ name: "WageSheet Pro", audience: "electrical subcontractors", problem: "certified payroll WH-347 every week for prevailing wage jobs" }, h);
    assert.equal(n?.kind, "duplicate");
    assert.match(n!.of.name, /DotPayXML|PrevailForm|SubPrevail/);
  });

  test("the same name as anything in the last ten runs, built or not, is a repeat", () => {
    const h = seeded();
    assert.equal(noveltyOf({ name: "flow certify", audience: "anyone", problem: "something else entirely" }, h)?.kind, "duplicate");
  });

  test("the same corner with a different problem is marked down, not thrown out", () => {
    const h = seeded();
    const n = noveltyOf({ name: "Crew Clock", audience: "electrical subcontractors", problem: "fringe benefit statement for prevailing wage crews" }, h);
    assert.equal(n?.kind, "vertical");
  });

  test("a different kind of work is not a repeat at all", () => {
    const h = seeded();
    assert.equal(noveltyOf({ name: "Quote Pad", audience: "small agencies", problem: "comparing supplier quotes by hand every week" }, h), null);
  });
});
