import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PAGE_RULES } from "../src/venture/prompts.js";
import { captureWithPlaywright, geometryIssues, intendedHierarchy, parseVision, visionFixTask, visionPolish, visionReport, VISION_SYSTEM, type Capture, type Issue, type VisionDeps } from "../src/venture/vision.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vis-"));
const shot = (v: "desktop" | "phone") => ({ viewport: v, file: `/x/${v}.png`, data: `data:image/png;base64,${v}` });
const cap = (geometry: Issue[] = []): Capture => ({ shots: [shot("desktop"), shot("phone")], geometry });
const issue = (area: Issue["area"], finding: string): Issue => ({ area, viewport: "desktop", finding, fix: "do it" });

function rig(o: { first?: Capture | { skipped: string }; second?: Capture | { skipped: string }; vision?: string[]; fixOk?: boolean; afford?: boolean; visionThrows?: boolean } = {}) {
  const calls = { capture: 0, vision: 0, fix: 0, tasks: [] as string[], images: [] as string[][] };
  const captures = [o.first ?? cap(), o.second ?? cap()];
  const answers = [...(o.vision ?? [])];
  const deps: VisionDeps = {
    capture: async () => captures[calls.capture++] ?? cap(),
    vision: async (v) => {
      calls.vision++;
      calls.images.push(v.images);
      if (o.visionThrows) throw new Error("model down");
      return answers.shift() ?? '{"verdict":"pass","issues":[]}';
    },
    fix: async ({ task }) => {
      calls.fix++;
      calls.tasks.push(task);
      return { ok: o.fixOk ?? true, spent: 0.4 };
    },
    canAfford: () => o.afford ?? true,
    log: () => undefined,
  };
  return { deps, calls };
}
const answer = (...issues: { area: string; finding: string; fix?: string; viewport?: string }[]): string => JSON.stringify({ verdict: issues.length ? "fix" : "pass", issues });

test("the model's answer is bounded: only the five areas, short text, at most six issues; nothing parsable means nothing to act on", () => {
  const r = parseVision(answer({ area: "hero", finding: "The diagram is cut off.", fix: "Give it room.", viewport: "phone" }, { area: "colour", finding: "Not my taste." }, { area: "grid", finding: "" }, { area: "spacing", finding: "x".repeat(900), fix: "y".repeat(900) }))!;
  assert.deepEqual(r.issues.map((i) => i.area), ["hero", "spacing"], "an area that is not asked about, and an empty finding, are dropped");
  assert.equal(r.issues[0]!.viewport, "phone");
  assert.ok(r.issues[1]!.finding.length <= 240 && r.issues[1]!.fix.length <= 240);
  assert.equal(r.verdict, "fix");
  const many = parseVision(answer(...Array.from({ length: 10 }, (_, i) => ({ area: "grid", finding: `uneven ${i}` }))))!;
  assert.equal(many.issues.length, 6);
  assert.deepEqual(parseVision('{"verdict":"pass","issues":[]}'), { verdict: "pass", issues: [] });
  assert.equal(parseVision("not json at all"), null);
  assert.match(VISION_SYSTEM, /hero.*grid.*controls.*redundant.*spacing/s);
});

test("the geometry check: sideways scroll, broken images, empty blocks, a grid that ends on one card or has uneven rows, and text squeezed into a narrow column", () => {
  const none = { overflow: 0, broken: [], empty: [], grids: [], squeezed: [] };
  assert.deepEqual(geometryIssues("desktop", none), []);
  assert.match(geometryIssues("phone", { ...none, overflow: 40 })[0]!.finding, /40px wider than the phone window/);
  assert.match(geometryIssues("desktop", { ...none, broken: ["a.png"] })[0]!.finding, /a\.png did not load/);
  assert.match(geometryIssues("desktop", { ...none, empty: ["#gap"] })[0]!.finding, /#gap is a tall empty block/);
  assert.match(geometryIssues("desktop", { ...none, grids: [{ id: ".metrics", counts: [3, 3, 1] }] })[0]!.finding, /\.metrics ends with one card on its own row/);
  assert.match(geometryIssues("desktop", { ...none, grids: [{ id: ".metrics", counts: [4, 2] }] })[0]!.finding, /uneven rows \(4, 2\)/);
  assert.deepEqual(geometryIssues("desktop", { ...none, grids: [{ id: ".metrics", counts: [3, 3] }] }), [], "six cards in 3 by 2 is balanced");
  assert.deepEqual(geometryIssues("phone", { ...none, grids: [{ id: ".metrics", counts: [1, 1, 1, 1, 1, 1] }] }), [], "a single column is fine on a phone");
  const sq = geometryIssues("desktop", { ...none, squeezed: ["No plates yet - load a job to separate inks."] })[0]!;
  assert.equal(sq.area, "spacing");
  assert.match(sq.finding, /squeezed into a column so narrow/);
});

test("a clean page is looked at once and no fix is made", async () => {
  const { deps, calls } = rig();
  const r = await visionPolish(tmp(), "Page", deps);
  assert.deepEqual([calls.capture, calls.vision, calls.fix], [1, 1, 0]);
  assert.deepEqual(r.before, []);
  assert.equal(r.fixed, false);
  assert.deepEqual(calls.images[0], ["data:image/png;base64,desktop", "data:image/png;base64,phone"], "both sizes go to the model, desktop first");
});

test("what is found gets exactly one fix pass, then one more look, and it never loops even if the same things remain", async () => {
  const stillThere = answer({ area: "grid", finding: "The metrics grid still has an orphan card." });
  const { deps, calls } = rig({ vision: [answer({ area: "hero", finding: "The hero diagram is missing.", fix: "do it", viewport: "desktop" }, { area: "grid", finding: "The metrics grid has an orphan card.", fix: "do it", viewport: "desktop" }), stillThere] });
  const r = await visionPolish(tmp(), "Page", deps);
  assert.deepEqual([calls.capture, calls.vision, calls.fix], [2, 2, 1], "one fix, one look before, one look after");
  assert.equal(r.fixed, true);
  assert.equal(r.before.length, 2);
  assert.deepEqual(r.after.map((i) => i.area), ["grid"], "what is left is written down, not fixed again");
  assert.equal(r.spent, 0.4);
  assert.match(calls.tasks[0]!, /1\. \[hero, desktop\] The hero diagram is missing\. Fix: do it/);
  assert.match(calls.tasks[0]!, /2\. \[grid, desktop\]/);
});

test("a measurement the model did not mention still counts, and a measurement alone is enough to use the fix pass", async () => {
  const geo = issue("layout", "The page is 30px wider than the phone window, so it scrolls sideways.");
  const { deps, calls } = rig({ first: cap([geo]), vision: [answer()] });
  const r = await visionPolish(tmp(), "Page", deps);
  assert.equal(calls.fix, 1);
  assert.deepEqual(r.before.map((i) => i.area), ["layout"]);
  // the same thing said by both is listed once
  const both = rig({ first: cap([issue("grid", "The metrics grid has an orphan card on its own row.")]), vision: [answer({ area: "grid", finding: "The metrics grid has an orphan card on the last row." })] });
  assert.equal((await visionPolish(tmp(), "Page", both.deps)).before.length, 1);
});

test("no browser means nothing is judged and nothing is spent; no money left means the findings are written down without a fix; a model that is down still lets the measurement through; a failed fix stops there", async () => {
  const none = rig({ first: { skipped: "no headless browser (playwright) is installed" } });
  const a = await visionPolish(tmp(), "Page", none.deps);
  assert.equal(a.skipped, "no headless browser (playwright) is installed");
  assert.deepEqual([none.calls.vision, none.calls.fix], [0, 0]);
  const poor = rig({ vision: [answer({ area: "redundant", finding: "A second input does nothing." })], afford: false });
  const b = await visionPolish(tmp(), "Page", poor.deps);
  assert.deepEqual([poor.calls.fix, b.before.length, b.after.length, b.fixed], [0, 1, 1, false]);
  const down = rig({ first: cap([issue("layout", "overflow")]), visionThrows: true });
  const c = await visionPolish(tmp(), "Page", down.deps);
  assert.deepEqual(c.before.map((i) => i.finding), ["overflow"]);
  assert.equal(down.calls.fix, 1, "the measurement is acted on even when the model could not answer");
  const bad = rig({ vision: [answer({ area: "hero", finding: "Broken." })], fixOk: false });
  const d = await visionPolish(tmp(), "Page", bad.deps);
  assert.deepEqual([d.fixed, bad.calls.capture, d.after.length], [false, 1, 1], "no second look after a fix that did not finish");
});

test("the fix task names exactly the problems, forbids redesign and copy changes, and carries the page rules; the report says what was found, what is left, and when a person should look", () => {
  const t = visionFixTask("Page", [issue("spacing", "A column is too narrow.")]);
  assert.match(t, /Fix exactly these/);
  assert.match(t, /Do not redesign the page, change its copy, its prices or what it does/);
  assert.ok(t.includes(PAGE_RULES), "the unit-test and page-hygiene rules apply to the fix too");
  const left = visionReport("Page", { before: [issue("hero", "no diagram")], after: [issue("hero", "no diagram")], fixed: true, spent: 1, shots: { before: ["/a/before-desktop.png"], after: ["/a/after-desktop.png"] } });
  assert.match(left, /Needs your eyes/);
  assert.match(left, /before-desktop\.png, after-desktop\.png/);
  assert.match(visionReport("Page", { before: [], after: [], fixed: false, spent: 0, shots: { before: [], after: [] } }), /\*\*Ready\.\*\*/);
  assert.match(visionReport("Page", { skipped: "no headless browser", before: [], after: [], fixed: false, spent: 0, shots: { before: [], after: [] } }), /Not run: no headless browser/);
});

test("the intended hierarchy is read from the folder's own design notes and brief", () => {
  const dir = tmp();
  assert.match(intendedHierarchy(dir), /No design notes were kept/);
  fs.mkdirSync(path.join(dir, "design-system"));
  fs.writeFileSync(path.join(dir, "design-system", "MASTER.md"), "# Master\nHero left, graphic right.");
  fs.writeFileSync(path.join(dir, "BRIEF.md"), "A tool for plotting.");
  const h = intendedHierarchy(dir);
  assert.match(h, /master rules[\r\n]+# Master[\r\n]+Hero left, graphic right\./);
  assert.match(h, /What the product is\nA tool for plotting\./);
});

test("in a real browser: a page with a grid that ends on one card, a text squeezed into a narrow column, and a block wider than the phone is measured, and pictures of both sizes are saved", async (t) => {
  const dir = tmp();
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
      body{margin:0;font:16px/24px sans-serif}
      .metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:12px}
      .metrics div{height:90px;background:#ddd}
      .narrow{width:90px;padding:12px}
      .wide{width:700px;height:20px;background:#fcc}
    </style></head><body>
      <div class="metrics"><div>1</div><div>2</div><div>3</div><div>4</div></div>
      <div class="narrow">No plates yet - load a job to separate inks.</div>
      <div class="wide"></div>
    </body></html>`,
  );
  const out = path.join(dir, "shots");
  const c = await captureWithPlaywright(dir, out, "before");
  if ("skipped" in c) return t.skip(c.skipped);
  assert.deepEqual(c.shots.map((s) => s.viewport), ["desktop", "phone"]);
  for (const s of c.shots) assert.ok(fs.statSync(s.file).size > 500 && s.data.startsWith("data:image/png;base64,"), s.file);
  const text = c.geometry.map((g) => `${g.viewport}: ${g.finding}`).join("\n");
  assert.match(text, /desktop: The grid \.metrics ends with one card on its own row \(rows of 3, 1\)/);
  assert.match(text, /squeezed into a column so narrow/);
  assert.match(text, /phone: The page is \d+px wider than the phone window/);
  assert.doesNotMatch(text, /desktop: The page is .* wider/, "the wide block fits a 1280 window");
});

const clean = { overflow: 0, broken: [], empty: [], grids: [], squeezed: [] };

test("layout lessons: a floating pill nav, an empty footer, a tall phone canvas, unbalanced panes and uneven strips are all measured", () => {
  const bad = { ...clean, vw: 1280, vh: 800, header: { width: 640, top: 16, floating: true, rows: 2, span: 600 }, footer: { text: 0, links: 0 }, panes: [{ id: ".bench", min: 400, max: 1100 }], unequal: [{ id: ".proof", min: 40, max: 80 }] };
  const d = geometryIssues("desktop", bad).map((i) => i.finding).join(" | ");
  assert.match(d, /floating or narrow pill/);
  assert.match(d, /second row/);
  assert.match(d, /footer is empty/);
  assert.match(d, /1100px tall/);
  assert.match(d, /different heights/);
  const p = geometryIssues("phone", { ...clean, vw: 390, vh: 844, canvases: [{ id: ".plot", h: 700 }] });
  assert.match(p[0]!.fix, /max-height: 45vh/);
  assert.equal(geometryIssues("phone", { ...clean, vw: 390, vh: 844, panes: [{ id: ".b", min: 1, max: 999 }] }).length, 0);
  assert.match(geometryIssues("desktop", { ...clean, footer: null }).map((i) => i.finding).join(), /no <footer>/);
  const ok = { ...clean, vw: 1280, vh: 800, header: { width: 1280, top: 0, floating: false, rows: 1, span: 1100 }, footer: { text: 120, links: 3 } };
  assert.deepEqual(geometryIssues("desktop", ok), []);
});

test("the builder is told the layout lessons, for a build and for every repair", () => {
  for (const w of ["space-between", "footer", "45vh", "white-space: normal", "HTML and CSS interface cards", "equal columns"]) assert.ok(PAGE_RULES.includes(w), w);
});

test("a measured pane imbalance, strip or sideways scroll wins over the model's wording and carries the firm remedy", async () => {
  const f = { overflow: 0, broken: [], empty: [], grids: [], squeezed: [] };
  const panes = geometryIssues("desktop", { ...f, panes: [{ id: ".cr-workspace", min: 636, max: 1682 }] });
  const strip = geometryIssues("desktop", { ...f, unequal: [{ id: ".cr-proof", min: 30, max: 70 }] });
  const scroll = geometryIssues("phone", { ...f, overflow: 195 });
  assert.match(panes[0]!.fix, /do NOT stretch the canvas/);
  assert.match(strip[0]!.fix, /display: flex; flex-wrap: wrap/);
  assert.match(strip[0]!.fix, /white-space: nowrap/);
  assert.match(scroll[0]!.fix, /overflow-x: clip.*min-width: 0; max-width: 100%; box-sizing: border-box/);
  const { deps, calls } = rig({
    first: cap([...panes, ...strip]),
    vision: [answer({ area: "spacing", finding: "Inside .cr-workspace the columns are grossly unequal in height, leaving a blank gap under the shorter column.", fix: "Set .cr-workspace{align-items:stretch} so the preview card stretches." }, { area: "grid", finding: "The standards strip items break onto ragged lines and are not equal-height." }, { area: "hero", finding: "The hero is a blob." })],
  });
  const r = await visionPolish(tmp(), "Page", deps);
  assert.equal(r.before.filter((i) => /preview card stretches/.test(i.fix)).length, 0);
  assert.equal(r.before.length, 3); // panes + strip (measured) + the hero from the model
  assert.match(calls.tasks[0]!, /never fix a height imbalance by stretching the canvas/);
});

test("the builder is told nothing may be wider than the window", () => {
  assert.ok(PAGE_RULES.includes("overflow-x: clip") && PAGE_RULES.includes("box-sizing: border-box"));
});

test("the builder is told to not repeat the same helper microcopy verbatim in one section", () => {
  assert.ok(PAGE_RULES.includes("Intentional brand tagline callbacks"));
});

test("header: a call to action or a tall brand is not a second row, colliding links are, and a clipped strip is caught at either size", () => {
  const f = { overflow: 0, broken: [], empty: [], grids: [], squeezed: [] };
  const hdr = (o: object) => ({ ...f, vw: 1280, vh: 800, footer: { text: 100, links: 2 }, header: { width: 1280, top: 0, floating: false, rows: 1, span: 1100, overlaps: 0, ...o } });
  assert.deepEqual(geometryIssues("desktop", hdr({})), []);
  const wrapped = geometryIssues("desktop", hdr({ rows: 2 })).map((i) => i.finding).join();
  assert.match(wrapped, /second row/);
  const hit = geometryIssues("phone", { ...hdr({ overlaps: 3 }), vw: 390, vh: 844 });
  assert.match(hit.map((i) => i.finding).join(), /overlap each other \(3 collisions\)/);
  assert.match(hit[0]!.fix, /flex-wrap: wrap/);
  assert.equal(geometryIssues("phone", { ...hdr({ rows: 3 }), vw: 390 }).some((i) => /second row/.test(i.finding)), false);
  for (const vp of ["desktop", "phone"] as const) {
    const c = geometryIssues(vp, { ...f, vw: vp === "desktop" ? 1280 : 390, clipped: [{ id: ".cr-proof", count: 2 }] });
    assert.match(c[0]!.finding, /outside the window or outside the box.*2 items/);
    assert.equal(c[0]!.kind, "strip");
  }
});

test("a small wrapping strip that ends with one item alone is a strip finding; a card grid is not", () => {
  const f = { overflow: 0, broken: [], empty: [], squeezed: [] };
  const strip = geometryIssues("phone", { ...f, grids: [{ id: ".cr-proof", counts: [2, 1, 1, 1], small: true }] });
  assert.equal(strip[0]!.kind, "strip");
  assert.match(strip[0]!.finding, /ends with one item alone/);
  assert.equal(geometryIssues("phone", { ...f, grids: [{ id: ".cards", counts: [2, 2, 1], small: false }] }).some((i) => i.kind === "strip"), false);
});
