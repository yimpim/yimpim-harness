/**
 * An "unmet" requirement gets one more look before it can block a phase: kept only with a quoted line that is really in the files.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { confirmUnmet } from "../src/unmetCheck.js";
import type { RequirementFinding } from "../src/staticQa.js";

const finding = (requirement: string): RequirementFinding => ({ requirement, status: "missing", evidence: "the first reviewer says so" });
const files = [{ rel: "pkg/mod.py", text: 'def check(p):\n    if not p:\n        raise Error("photo path is empty")\n    return open(p).read()\n' }];
const reply = (v: object) => async () => JSON.stringify(v);

describe("the second look at an unmet requirement", () => {
  test("kept only when it quotes a line that is really in the files", async () => {
    const r = await confirmUnmet([finding("never read a file without a size check")], files, reply({ verdict: "violated", quote: "return open(p).read()", reason: "reads it all" }));
    assert.equal(r.kept.length, 1);
    assert.match(r.kept[0]!.evidence, /second look, line quoted: return open\(p\)\.read\(\)/);
    assert.equal(r.setAside.length, 0);
  });

  test("a violation with a quote that is not in the files, a 'not violated', and a 'cannot tell' are set aside", async () => {
    for (const v of [
      { verdict: "violated", quote: "raise SomethingElse('made up')", reason: "x" },
      { verdict: "violated", quote: "", reason: "x" },
      { verdict: "not_violated", reason: "the messages hold no path or value" },
      { verdict: "cannot_tell", reason: "the files shown are not enough" },
    ]) {
      const r = await confirmUnmet([finding("sanitise every message")], files, reply(v));
      assert.equal(r.kept.length, 0, JSON.stringify(v));
      assert.equal(r.setAside.length, 1, JSON.stringify(v));
    }
  });

  test("whitespace differences in the quote do not matter", async () => {
    const r = await confirmUnmet([finding("r")], files, reply({ verdict: "violated", quote: '  raise   Error("photo path is empty")', reason: "x" }));
    assert.equal(r.kept.length, 1);
  });

  test("if the second look cannot run or answers badly, the first reviewer's finding stands", async () => {
    const throws = await confirmUnmet([finding("a")], files, async () => {
      throw new Error("provider down");
    });
    assert.equal(throws.kept.length, 1);
    const junk = await confirmUnmet([finding("a")], files, async () => "not json");
    assert.equal(junk.kept.length, 1);
    const odd = await confirmUnmet([finding("a")], files, reply({ verdict: "maybe" }));
    assert.equal(odd.kept.length, 1);
  });

  test("it looks at most three times; the rest stand as they were; each look is its own call with only that requirement", async () => {
    const asked: string[] = [];
    const r = await confirmUnmet(
      [finding("one"), finding("two"), finding("three"), finding("four"), finding("five")],
      files,
      async (_s, u) => (asked.push(u), JSON.stringify({ verdict: "not_violated", reason: "fine" }))
    );
    assert.equal(r.looks, 3);
    assert.equal(r.setAside.length, 3);
    assert.equal(r.kept.length, 2, "the two not looked at still block");
    assert.ok(asked[0]!.includes("REQUIREMENT:\none") && !asked[0]!.includes("two"));
  });

  test("the files are sent in full (up to a cap), and nothing at all is a clear note, not a crash", async () => {
    let seen = "";
    await confirmUnmet([finding("r")], files, async (_s, u) => ((seen = u), JSON.stringify({ verdict: "cannot_tell", reason: "x" })));
    assert.match(seen, /----- FILE pkg\/mod\.py -----\ndef check\(p\):/);
    const none = await confirmUnmet([finding("r")], [], async (_s, u) => ((seen = u), JSON.stringify({ verdict: "cannot_tell", reason: "x" })));
    assert.match(seen, /\(none could be read\)/);
    assert.equal(none.setAside.length, 1);
  });
});
