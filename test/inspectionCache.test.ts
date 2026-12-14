/** Re-planning passes reuse what earlier passes inspected: each range is read once per task, and again only if it changed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InspectionCache } from "../src/inspectionCache.js";

test("carries every earlier pass's reads forward, reading each only once until the file changes or the task does", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yimpim-inspect-"));
  try {
    fs.writeFileSync(path.join(dir, "a.css"), "one");
    fs.writeFileSync(path.join(dir, "b.md"), "two");
    const reads: string[] = [];
    const read = async (file: string, start?: number, end?: number) => {
      reads.push(`${file}:${start ?? ""}-${end ?? ""}`);
      return fs.readFileSync(path.join(dir, file), "utf8");
    };
    const cache = new InspectionCache();

    cache.forTask("t1").record(["a.css"], new Map([["a.css", [{}]]]));
    assert.match(await cache.section(dir, read), /--- a\.css ---\none/);

    // A second pass looked only at b.md: the section still holds a.css, and a.css is not read again.
    cache.forTask("t1").record(["b.md"], new Map([["b.md", [{ start: 90 }]]]));
    const both = await cache.section(dir, read);
    assert.match(both, /--- a\.css ---/);
    assert.match(both, /--- b\.md ---/);
    // The same files recorded again cost nothing.
    cache.record(["a.css", "b.md"], new Map([["a.css", [{}]], ["b.md", [{ start: 90 }]]]));
    await cache.section(dir, read);
    assert.deepEqual(reads, ["a.css:-", "b.md:90-"]);

    fs.writeFileSync(path.join(dir, "a.css"), "changed content");
    assert.match(await cache.section(dir, read), /changed content/);
    assert.deepEqual(reads, ["a.css:-", "b.md:90-", "a.css:-"]);

    assert.equal(await cache.forTask("t2").section(dir, read), "", "a new task starts empty");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the planner's re-plan passes go through the cache", () => {
  const idx = fs.readFileSync("src/index.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(idx, /inspectionCache\.forTask\(taskId\)\.record\(inspectedFiles, inspectedRanges\)/);
  assert.equal([...idx.matchAll(/plannerInspectedRangesThisPass\(\),\n\s+currentTaskId,/g)].length, 2);
});
