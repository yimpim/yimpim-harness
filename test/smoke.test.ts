import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { scriptProblems, smokeCheck, type LoadPage } from "../src/venture/smoke.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "smoke-"));
const page = (body: string, dir = tmp()): string => (fs.writeFileSync(path.join(dir, "index.html"), body), dir);
const loaded = (o: Partial<{ errors: string[]; bodyText: number; bodyElements: number }> = {}): LoadPage => async () => ({ errors: [], bodyText: 40, bodyElements: 6, ...o });

test("no index.html, or an empty one, fails at once, before any browser is used", async () => {
  let loads = 0;
  const load: LoadPage = async () => (loads++, { errors: [], bodyText: 1, bodyElements: 2 });
  assert.deepEqual((await smokeCheck(tmp(), load)).problems, ["There is no index.html."]);
  assert.deepEqual((await smokeCheck(page("  \n"), load)).problems, ["index.html is empty."]);
  assert.equal(loads, 0);
});

test("inline and local scripts that do not parse are named; modules, JSON, remote scripts and good code are not", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "app.js"), "function ok( { return 1 }");
  fs.writeFileSync(path.join(dir, "good.js"), "const a = () => 1; a();");
  const html = `<script>let x = ;</script><script src="app.js"></script><script src="good.js"></script><script src="missing.js"></script>
    <script type="module">import a from "./a.js"; a(</script><script type="application/json">{ nope</script><script src="https://cdn.example.test/x.js"></script><script>const fine = 1;</script>`;
  const out = scriptProblems(dir, html);
  assert.equal(out.length, 3, out.join(" | "));
  assert.match(out[0]!, /script 1 has a syntax error/);
  assert.match(out[1]!, /app\.js has a syntax error/);
  assert.match(out[2]!, /loads missing\.js, which is not in the build/);
});

test("a page that loads clean with something shown passes", async () => {
  const r = await smokeCheck(page("<body><h1>Hi</h1><script>document.title = 'x'</script></body>"), loaded());
  assert.deepEqual(r, { ok: true, problems: [] });
});

test("an uncaught page error, a console error, or an empty body fails, each with its reason", async () => {
  const dir = page("<body><p>x</p></body>");
  const a = await smokeCheck(dir, loaded({ errors: ["x is not defined", "console.error: boom", "x is not defined"] }));
  assert.equal(a.ok, false);
  assert.equal(a.problems.length, 2, "the same error twice is said once");
  assert.match(a.problems[0]!, /raised an error when it loaded: x is not defined/);
  const b = await smokeCheck(dir, loaded({ bodyText: 0, bodyElements: 1 }));
  assert.deepEqual(b.problems, ["The page shows nothing when it loads."]);
});

test("a script syntax error fails even where no browser can be started, and a missing browser alone is not a failure", async () => {
  const none: LoadPage = async () => ({ skipped: "no headless browser is installed" });
  const bad = await smokeCheck(page("<body>x<script>let = ;</script></body>"), none);
  assert.equal(bad.ok, false);
  assert.equal(bad.skipped, "no headless browser is installed");
  const good = await smokeCheck(page("<body>x</body>"), none);
  assert.deepEqual(good, { ok: true, problems: [], skipped: "no headless browser is installed" });
  const threw = await smokeCheck(page("<body>x</body>"), async () => { throw new Error("boom"); });
  assert.equal(threw.ok, true);
  assert.match(threw.skipped ?? "", /could not be made: boom/);
});
