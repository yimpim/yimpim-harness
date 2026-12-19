/**
 * A failed command's output is cut to size without losing why it failed: a test runner prints what passed first and what failed last.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { failureExcerpt } from "../src/outputCheck.js";

const NL = String.fromCharCode(10);
const passed = (n: number) => Array.from({ length: n }, (_, i) => `tests/test_x.py::test_case_number_${i} PASSED [ ${i}%]`);

describe("failureExcerpt", () => {
  test("short output is kept whole, with its lines", () => {
    const out = ["a", "E   AssertionError: no", "1 failed"].join(NL);
    assert.equal(failureExcerpt(out), out);
  });

  test("a long pytest run keeps the failing lines and the summary at the end, not only the passing list at the start", () => {
    const out = [
      "===== test session starts =====",
      ...passed(200),
      "E       AssertionError: the dog body STL is not watertight",
      ...passed(200),
      "===== short test summary info =====",
      "FAILED tests/test_x.py::test_watertight[dog] - AssertionError",
      "===== 1 failed, 400 passed =====",
    ].join(NL);
    const cut = failureExcerpt(out);
    assert.ok(cut.length < 7000, String(cut.length));
    assert.match(cut, /test session starts/);
    assert.match(cut, /FAILED tests\/test_x\.py::test_watertight\[dog\]/);
    assert.match(cut, /1 failed, 400 passed/);
    assert.match(cut, /the dog body STL is not watertight/, "a failure line from the middle is kept too");
    assert.match(cut, /characters left out/);
  });

  test("colour codes and carriage returns are removed", () => {
    const esc = String.fromCharCode(27);
    assert.equal(failureExcerpt(`${esc}[31mFAILED${esc}[0m x${String.fromCharCode(13)}${NL}y`), `FAILED x${NL}y`);
  });
});
