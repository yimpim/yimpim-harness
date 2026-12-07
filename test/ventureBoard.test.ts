/** The design hand-off board: pictures, palette, fonts and review facts for a phone, with nothing from the built site to run. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BOARD_FILE, MAX_BOARD_BYTES, buildBoard, captureShots, cssVariables, extractColors, extractFonts, fitBoard, writeBoard, type Board, type BoardShot } from "../src/venture/board.js";
import { judgeChecks, judgeSite } from "../src/venture/buildJudge.js";
import { runFollowUp } from "../src/venture/followup.js";
import { readHandoff } from "../src/venture/wire.js";
import type { Candidate } from "../src/venture/candidates.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "board-"));
const SAAS_PAGE = `<style>:root{--bg:#fdf6eb;--surface:#fff;--text:#1c1c1e;--muted:#5f6368;--accent:#c0492b;--border:#d7c2bb}</style>
<header>Workspace: Acme · Account: demo</header><span>Rules v2026.12 · synced</span><label>Interactive Demo Sandbox</label><section>Audit log</section><script src="api.js"></script>`;

const candidate = (over: Partial<Candidate> = {}): Candidate =>
  ({
    slug: "scrapfly",
    rank: 1,
    clearedBar: true,
    kept: true,
    name: "ScrapFly",
    oneLiner: "x",
    audience: "yards",
    pain: "p",
    scores: { feasibility: 7.5, willingnessToPay: 6, differentiation: 8 },
    verifiedQuotes: [],
    grounding: "partial",
    moneyQuotes: [],
    likeToolQuotes: [],
    sources: [],
    alternatives: [],
    scenario: "",
    economics: "",
    pricing: "$29/month",
    usersFor500: 18,
    runningCosts: [],
    runningTotals: { at10: 0, at100: 0 },
    risks: "",
    firstTest: "",
    mvpScope: "",
    demo: "",
    idea: { id: "scrapfly", monetizationModel: "saas", valueMoat: "live schema updates", name: "ScrapFly" } as Candidate["idea"],
    ...over,
  }) as Candidate;

const rollup = { discovery: 0.31, build: { scrapfly: 1.25 }, buildTotal: 1.25, buildRoles: {}, total: 1.56, byRole: { discovery: {}, build: {} } };
const shot = (viewport: "desktop" | "mobile", data = "QUJD"): BoardShot => ({ viewport, width: viewport === "desktop" ? 1440 : 390, height: viewport === "desktop" ? 900 : 844, mime: "image/jpeg", data });

test("the palette is read from the build's own variables, in the names builds use, through one var() hop, and nothing that is not a colour", () => {
  const css = `:root{--color-background:#FDF6EB;--surface:var(--color-surface);--color-surface:#ffffff;--fg:rgb(28, 28, 30);--mut:hsl(210 10% 40%);--color-primary-600:#c0492b;--line:url(http://evil.example/x.png)}`;
  assert.deepEqual(extractColors(css), { bg: "#fdf6eb", surface: "#ffffff", text: "rgb(28, 28, 30)", muted: "hsl(210 10% 40%)", accent: "#c0492b", border: null });
  assert.equal(extractColors(":root{--bg:red}").bg, null, "a named colour is not read: only values that can be shown exactly");
  assert.equal(extractColors(":root{--accent:#123;--acc:#999}").accent, "#123", "the more specific name wins");
  assert.equal(extractColors(":root{--a:var(--b);--b:var(--c);--c:var(--d);--d:var(--a);--bg:var(--a)}").bg, null, "a loop ends");
  assert.equal(extractColors(`:root{--bg:#fff;expression(alert(1))}`).bg, "#fff");
  assert.equal(cssVariables("body{--x:1}").size, 0, "only :root");
  assert.equal(extractColors(":root{--bg:#" + "f".repeat(60) + "}").bg, null);
});

test("fonts and style come from the design step's record, else from the CSS, and only plain font names are kept", () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "design-system"));
  fs.writeFileSync(path.join(dir, "design-system", "design.json"), JSON.stringify({ heading: "JetBrains Mono", body: "IBM Plex Sans", style: "swiss" }));
  assert.deepEqual(extractFonts(dir, ""), { heading: "JetBrains Mono", body: "IBM Plex Sans", stack: null, shell: "swiss" });
  const bare = tmp();
  const f = extractFonts(bare, "body { margin:0; font-family: 'Inter', system-ui, sans-serif; }");
  assert.equal(f.body, "'Inter', system-ui, sans-serif");
  assert.equal(f.shell, null);
  fs.mkdirSync(path.join(bare, "design-system"));
  fs.writeFileSync(path.join(bare, "design-system", "design.json"), JSON.stringify({ heading: "x;</style><script>", body: 5, style: "<b>" }));
  assert.deepEqual(extractFonts(bare, ""), { heading: null, body: null, stack: null, shell: null });
});

test("the board carries the review facts, the model and moat, the palette and the Build Judge's checklist, with pictures when they were taken", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), SAAS_PAGE);
  const board = await buildBoard({ candidate: candidate(), dir, runId: "run-1", rollup, screenshot: true, capture: async () => ({ shots: [shot("desktop"), shot("mobile")] }), now: () => new Date("2026-12-03T10:00:00Z") });
  assert.equal(board.version, 1);
  assert.equal(board.idea, "scrapfly");
  assert.equal(board.model, "saas");
  assert.equal(board.valueMoat, "live schema updates");
  assert.equal(board.pricing, "$29/month");
  assert.equal(board.usersFor500, 18);
  assert.deepEqual(board.spend, { discovery: 0.31, build: 1.25 });
  assert.deepEqual(board.scores, { feasibility: 7.5, willingnessToPay: 6, differentiation: 8 });
  assert.equal(board.design.colors.accent, "#c0492b");
  assert.equal(board.design.colors.bg, "#fdf6eb");
  assert.equal(board.at, "2026-12-03T10:00:00.000Z");
  assert.deepEqual(board.screens.map((s) => [s.viewport, s.width, s.height]), [["desktop", 1440, 900], ["mobile", 390, 844]]);
  assert.equal(board.screensNote, undefined);
  assert.equal(board.judge.ok, true);
  assert.deepEqual(board.judge.checks.map((c) => c.id), ["no_offline_claim", "account_header", "api_boundary", "demo_sandbox", "no_fake_proof", "no_fake_counts", "no_raw_card", "ssn_masked", "sample_first", "no_dead_links", "forms_work"]);
  assert.ok(board.judge.checks.every((c) => c.ok));
});

test("the checklist shows what failed, and is the same set of rules the Build Judge fails a build on", () => {
  const bad = { all: "<h1>x $29/month</h1><p>Runs offline with no account</p>", page: "<h1>x $29/month</h1><p>Runs offline with no account</p>", scripts: "", readme: "" };
  const checks = judgeChecks("saas", bad);
  assert.equal(checks.filter((c) => !c.ok).length, 4);
  assert.equal(judgeChecks("saas", bad, true).filter((c) => !c.ok).length, 6, "a product with rules to track is also asked for the rules badge and the audit log");
  assert.deepEqual(judgeSite("saas", bad).issues, checks.flatMap((c) => (c.ok ? [] : [c.issue!])));
  // a licensed tool is checked for: no monthly price, no paywall of its own, paid feature marked with data-paid, plus the shared page checks
  assert.equal(judgeChecks("licensed_tool", bad).length, 3);
  assert.deepEqual(judgeChecks("saas", { all: "", page: "", scripts: "", readme: "" }).map((c) => [c.id, c.ok]), [["page", false]]);
});

test("with no pictures the board still carries everything else and says why; a browser that cannot start is not an error", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), SAAS_PAGE);
  const off = await buildBoard({ candidate: candidate(), dir, runId: "r", rollup, screenshot: false });
  assert.deepEqual(off.screens, []);
  assert.match(off.screensNote ?? "", /turned off/);
  const none = await buildBoard({ candidate: candidate(), dir, runId: "r", rollup: null, screenshot: true, capture: async () => ({ shots: [], note: "No headless browser is installed" }) });
  assert.equal(none.screensNote, "No headless browser is installed");
  assert.deepEqual(none.spend, { discovery: 0, build: 0 });
  assert.equal(none.name, "ScrapFly");
  assert.deepEqual(await captureShots(path.join(dir, "nowhere")), { shots: [], note: "There is no index.html to take a picture of." });
});

test("a board that is too large loses its biggest picture first and says so", () => {
  const base = { version: 1, idea: "a", name: "A", screens: [shot("mobile", "x".repeat(100)), shot("desktop", "y".repeat(MAX_BOARD_BYTES))] } as unknown as Board;
  const fit = fitBoard(base);
  assert.deepEqual(fit.screens.map((s) => s.viewport), ["mobile"]);
  assert.match(fit.screensNote ?? "", /desktop picture was too large/);
  assert.equal(fitBoard({ ...base, screens: [shot("mobile")] }).screensNote, undefined);
});

test("words on the board are redacted, the pictures are left exactly as they were, and a phone can fetch the file", async () => {
  const dir = tmp();
  const run = path.join(dir, "run-1");
  const idea = path.join(run, "scrapfly");
  fs.mkdirSync(idea, { recursive: true });
  fs.writeFileSync(path.join(idea, "index.html"), SAAS_PAGE);
  const key = "sk-or-" + "v1-" + "a".repeat(40);
  const data = Buffer.from("sk-or-v1-" + "b".repeat(50) + "ÿØ").toString("base64");
  const c = candidate({ idea: { monetizationModel: "saas", valueMoat: `updates, key ${key}`, name: "ScrapFly" } as Candidate["idea"] });
  const made = await writeBoard({ candidate: c, dir: idea, runId: "run-1", rollup, screenshot: true, capture: async () => ({ shots: [shot("desktop", data)] }) });
  assert.equal(path.basename(made.file), BOARD_FILE);
  const text = fs.readFileSync(made.file, "utf8");
  assert.ok(!text.includes(key), "a key in the words is gone");
  const parsed = JSON.parse(text) as Board;
  assert.equal(parsed.screens[0]!.data, data, "the picture is byte for byte what was taken");
  assert.equal(made.bytes, Buffer.byteLength(text));
  const got = readHandoff(dir, new Set(["run-1"]), "run-1", "scrapfly");
  assert.deepEqual(got, { board: text });
});

test("a follow-up task that worked writes the board again and tells the phone; one that failed, or with no board asked for, does not", async () => {
  const out = tmp();
  const run = path.join(out, "run-1");
  const dir = path.join(run, "scrapfly");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), SAAS_PAGE);
  fs.writeFileSync(path.join(run, "candidates.json"), JSON.stringify({ version: 1, candidates: [candidate()] }));
  const events: string[] = [];
  const ok = async () => ({ ok: true, spent: 0.2, exitCode: 0 });
  const common = { outDir: out, runId: "run-1", idea: "scrapfly", text: "tighten", allowance: 2, log: () => {}, onFeed: (e: { type: string }) => events.push(e.type) };
  await runFollowUp({ ...common, build: ok as never });
  assert.ok(!fs.existsSync(path.join(dir, BOARD_FILE)), "no board unless the caller asks");
  await runFollowUp({ ...common, build: (async () => ({ ok: false, spent: 0.1, exitCode: 1, stopped: "x" })) as never, board: { screenshot: true, capture: async () => ({ shots: [shot("mobile")] }) } });
  assert.ok(!fs.existsSync(path.join(dir, BOARD_FILE)), "a task that failed leaves the old board");
  await runFollowUp({ ...common, build: ok as never, board: { screenshot: true, capture: async () => ({ shots: [shot("desktop"), shot("mobile")] }) } });
  const board = JSON.parse(fs.readFileSync(path.join(dir, BOARD_FILE), "utf8")) as Board;
  assert.equal(board.screens.length, 2);
  assert.ok(events.includes("handoff_ready"));
});

test("a pinned look appears on the board with who won the choice of three and why; a build without one has none", async () => {
  const { ventureLooks } = await import("../src/venture/look.js");
  const { prepareWorkspace } = await import("../src/venture/sandbox.js");
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), SAAS_PAGE);
  const none = await buildBoard({ candidate: candidate(), dir, runId: "r", rollup, screenshot: false });
  assert.equal(none.design.look, undefined);
  const picked = ventureLooks({ historyFile: path.join(tmp(), "h.jsonl") }).pick(candidate().idea, "run-b", [])!;
  prepareWorkspace(dir, "brief", { files: picked.files, brief: picked.brief });
  const board = await buildBoard({ candidate: candidate(), dir, runId: "r", rollup, screenshot: false });
  assert.ok(board.design.look && board.design.look.sections.length > 0);
  assert.equal(board.design.look!.chosen!.of, 3);
  assert.match(board.design.look!.chosen!.why, /Judged best/);
  assert.ok(JSON.stringify(board).length < MAX_BOARD_BYTES);
});

test("the board carries the Inventor's report, and an older board without one gets it from the run's saved candidates when it is fetched", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), SAAS_PAGE);
  const board = await buildBoard({ candidate: candidate(), dir, runId: "run-1", rollup, screenshot: false });
  assert.ok(board.report, "a new board has the report");
  assert.equal(typeof board.report!.buyer, "string");
  assert.deepEqual(Object.keys(board.report!).sort(), ["adjacent", "alternatives", "buyer", "costs", "demo", "domains", "economics", "firstTest", "grounding", "mvp", "moat", "notes", "pricing", "quotes", "reach", "risks", "scenario"].sort());
  // an older board: written without the report, beside a saved candidates.json
  const out = tmp();
  const runDir = path.join(out, "run-1");
  const buildDir = path.join(runDir, "scrapfly");
  fs.mkdirSync(buildDir, { recursive: true });
  const { report: _dropped, ...old } = board;
  fs.writeFileSync(path.join(buildDir, BOARD_FILE), JSON.stringify(old));
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ version: 1, runId: "run-1", candidates: [candidate()] }));
  const got = readHandoff(out, new Set(["run-1"]), "run-1", "scrapfly");
  assert.ok("board" in got);
  assert.ok(JSON.parse((got as { board: string }).board).report, "the report was added on the way out");
  fs.rmSync(path.join(runDir, "candidates.json"));
  const bare = readHandoff(out, new Set(["run-1"]), "run-1", "scrapfly");
  assert.equal(JSON.parse((bare as { board: string }).board).report, undefined, "no saved candidates: the board is sent as it was");
});

test("`venture board <run>/<slug>` writes a built idea's board again with the pictures and the report, and says what it cannot do", async () => {
  const { boardCommand } = await import("../src/venture/boardCommand.js");
  const out = tmp();
  const runDir = path.join(out, "run-9");
  const buildDir = path.join(runDir, "scrapfly");
  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(path.join(buildDir, "index.html"), SAAS_PAGE);
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ version: 1, runId: "run-9", createdAt: "2026-12-07T00:00:00.000Z", candidates: [candidate()] }));
  const logs: string[] = [];
  const errors: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a: unknown[]) => void logs.push(a.join(" "));
  console.error = (...a: unknown[]) => void errors.push(a.join(" "));
  try {
    const tall = { ...shot("desktop"), height: 4960 };
    assert.equal(await boardCommand(["run-9/scrapfly"], out, { capture: async () => ({ shots: [tall, { ...shot("mobile"), height: 7384 }] }) }), 0);
    const board = JSON.parse(fs.readFileSync(path.join(buildDir, BOARD_FILE), "utf8"));
    assert.deepEqual(board.screens.map((s: { viewport: string; height: number }) => [s.viewport, s.height]), [["desktop", 4960], ["mobile", 7384]]);
    assert.ok(board.report, "the report is on the rewritten board");
    assert.match(logs.join("\n"), /desktop 1440x4960, mobile 390x7384/);
    assert.equal(await boardCommand([], out), 2);
    assert.equal(await boardCommand(["run-9/nothing"], out), 1);
    assert.equal(await boardCommand(["run-0/scrapfly"], out), 1);
    fs.rmSync(path.join(buildDir, "index.html"));
    assert.equal(await boardCommand(["run-9/scrapfly"], out), 1);
    assert.match(errors.join("\n"), /has not been built/);
  } finally {
    console.log = log;
    console.error = error;
  }
});

test("the Inventor's report never has a field longer than the phone accepts, however long the idea's own text is", async () => {
  const { ideaReportOf } = await import("../src/venture/ideaReport.js");
  const long = "x".repeat(5000);
  const idea = { ...candidate().idea, pricing: long, mvpScope: long, valueMoat: long, businessCase: { ...candidate().idea.businessCase, scenario: long, adjacent: long, buyer: long }, evidence: Array.from({ length: 9 }, () => ({ id: "E1", quote: long })), alternatives: Array.from({ length: 12 }, () => ({ name: "A", url: "u", about: long })) };
  const r = ideaReportOf(idea as never, [long, long, long, long, long, long]);
  assert.equal(r.scenario.length, 1000);
  assert.equal(r.pricing.length, 400);
  assert.equal(r.adjacent.length, 900);
  assert.equal(r.buyer.length, 500);
  assert.equal(r.quotes.length, 3);
  assert.ok(r.quotes.every((q) => q.length <= 400));
  assert.equal(r.alternatives.length, 5);
  assert.ok(r.alternatives.every((a) => a.length <= 400));
  assert.equal(r.notes.length, 3);
  assert.ok(r.notes.every((n) => n.length <= 400));
});

test("a page is cut into strips top to bottom with nothing missing, and a board that is too heavy drops the heaviest picture counting all its strips", async () => {
  const { tileRanges, TILE_HEIGHT, SHOT_SCALE } = await import("../src/venture/board.js");
  assert.equal(SHOT_SCALE, 2);
  assert.deepEqual(tileRanges(900), [[0, 900]]);
  assert.deepEqual(tileRanges(2500), [[0, 1000], [1000, 1000], [2000, 500]]);
  const r = tileRanges(7384);
  assert.equal(r.length, 8);
  assert.equal(r.reduce((n, [, h]) => n + h, 0), 7384, "the strips add up to the whole page");
  assert.ok(r.every(([y], i) => y === i * TILE_HEIGHT));
  const big = "A".repeat(5_000_000);
  const heavy: BoardShot = { ...shot("desktop"), data: "QUJD", more: [{ y: 1000, h: 1000, data: big }] };
  const light: BoardShot = { ...shot("mobile"), data: "QUJD" };
  const fitted = fitBoard({ ...(await buildBoard({ candidate: candidate(), dir: (() => { const d = tmp(); fs.writeFileSync(path.join(d, "index.html"), SAAS_PAGE); return d; })(), runId: "r", rollup, screenshot: false })), screens: [heavy, light] });
  assert.deepEqual(fitted.screens.map((s) => s.viewport), ["desktop", "mobile"], "5 MB of picture still fits under the larger cap");
  const huge: BoardShot = { ...shot("desktop"), data: "QUJD", more: [{ y: 1000, h: 1000, data: "B".repeat(9_000_000) }] };
  const dropped = fitBoard({ ...fitted, screens: [huge, light] });
  assert.deepEqual(dropped.screens.map((s) => s.viewport), ["mobile"], "the picture with the heavy strips is the one dropped");
  assert.match(dropped.screensNote ?? "", /desktop picture was too large/);
});
