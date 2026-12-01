/** The staged logo route: each stage is looked at before the next is paid for, and nothing risky is accepted unanswered. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forDarkPage, nameReadsRight, parseBoardAnswer, runLogoStages, type LogoDeps, type LogoQuestion } from "../src/logoStages.js";

const SVG = '<svg viewBox="0 0 1024 1024"><g id="symbol"><rect x="10" y="10" width="100" height="100" fill="#022650"/></g><g id="wordmark"><rect x="200" y="10" width="300" height="80" fill="#ff6a00"/></g></svg>';
const FIELDS = { mode: "new", name: "Acme Shelving", shortName: "ACME", industry: "retail", offering: "shelves", audience: "shop owners", personality: "simple" };

function harness(o: { answers?: string[]; fields?: object; read?: string; found?: number; same?: boolean[]; match?: number[]; spend?: number; limit?: number; nobody?: boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "logo-"));
  const asked: LogoQuestion[] = [];
  const drawn: { prompt: string; references: number }[] = [];
  const svgCalls: string[] = [];
  const answers = [...(o.answers ?? [])];
  const matches = [...(o.match ?? [98])];
  const same = [...(o.same ?? [true])];
  const cropped: number[] = [];
  let spent = 0;
  const deps: LogoDeps = {
    repoRoot: root,
    outputDir: "brand",
    textModels: ["t"],
    svgModels: ["s"],
    visionModels: ["v"],
    call: async (_models, messages, label) => {
      if (label === "logo brief") return JSON.stringify(o.fields ?? FIELDS);
      if (label === "logo likeness") return JSON.stringify({ same: same.length > 1 ? same.shift() : same[0], differences: "a plain letter" });
      if (label === "logo spelling") return JSON.stringify({ text: o.read ?? "ACME Acme Shelving" });
      svgCalls.push((messages[0].content as any[])[0].text);
      return `Here it is:\n${SVG}`;
    },
    image: async (prompt, references) => {
      drawn.push({ prompt, references: references.length });
      spent += o.spend ?? 0.06;
      return { bytes: Buffer.from("png"), mediaType: "image/png" };
    },
    measure: {
      render: async () => Buffer.from("png"),
      match: async () => (matches.length > 1 ? matches.shift()! : matches[0]),
      symbolOnly: async () => "<svg/>",
      crop: async (_picture, box) => {
        cropped.push(box.left);
        return Buffer.from("cell");
      },
      find: async () => Array.from({ length: o.found ?? 20 }, (_, i) => ({ left: i / 100, top: 0, right: i / 100 + 0.01, bottom: 0.1 })),
      numbered: async () => Buffer.from("numbered"),
      close: async () => {},
    },
    ask: o.nobody ? undefined : async (q) => { asked.push(q); assert.ok(answers.length > 0, `no answer left for: ${q.prompt}`); return answers.shift()!; },
    stopped: () => false,
    show: () => {},
    spent: () => spent,
    spendLimit: o.limit ?? 2,
    log: () => {},
  };
  return { deps, asked, drawn, svgCalls, cropped };
}

test("board answers are told apart", () => {
  assert.deepEqual(parseBoardAnswer("3"), { kind: "use", concept: 3 });
  assert.deepEqual(parseBoardAnswer("use #14"), { kind: "use", concept: 14 });
  const more = parseBoardAnswer("I like #3,4,8,15 the others are no good, redraw with those as inspo");
  assert.ok(more.kind === "more" && more.concepts.join() === "3,4,8,15");
  assert.ok(parseBoardAnswer("more like 7").kind === "more");
  assert.deepEqual(parseBoardAnswer("Fresh ideas"), { kind: "fresh", note: "" });
  assert.ok(parseBoardAnswer("none of these work, make them playful").kind === "fresh");
  assert.deepEqual(parseBoardAnswer("Stop here"), { kind: "stop" });
  assert.deepEqual(parseBoardAnswer("hmm"), { kind: "unclear" });
});

test("pick, approve, approve: the SVG, dark and icon files are made", async () => {
  const h = harness({ answers: ["3", "Approve", "Approve"] });
  const result = (await runLogoStages(h.deps, "a logo", ""))!;
  assert.ok(result.ok, result.text);
  for (const f of ["board-1.png", "concept-3-v1.png", "logo.svg", "logo-dark.svg", "icon.svg", "brief.md"]) assert.ok(fs.existsSync(path.join(result.dir!, f)), f);
  assert.equal(h.svgCalls.length, 1, "a good match is not corrected");
  assert.equal(h.asked[0].onNoAnswer, "wait");
  assert.equal(h.asked[0].pickNumbers, 20);
  assert.equal(h.asked[1].onNoAnswer, "default");
  assert.equal(h.asked[2].onNoAnswer, "default");
});

test("only what is missing is asked for, and a name is required", async () => {
  const h = harness({ fields: { ...FIELDS, audience: null }, answers: ["Grocers", "stop"] });
  await runLogoStages(h.deps, "a logo", "");
  assert.equal(h.asked.length, 2);
  assert.match(h.asked[0].prompt, /customers/);
  assert.match(h.drawn[0].prompt, /Grocers/);
  const none = harness({ fields: { ...FIELDS, name: null }, nobody: true });
  const result = (await runLogoStages(none.deps, "a logo", ""))!;
  assert.equal(result.ok, false);
  assert.equal(none.drawn.length, 0, "nothing is paid for");
});

test("more like these draws a new board from the old one", async () => {
  const h = harness({ answers: ["more like 3 4", "stop"] });
  await runLogoStages(h.deps, "a logo", "");
  assert.equal(h.drawn.length, 2);
  assert.equal(h.drawn[1].references, 1);
  assert.match(h.drawn[1].prompt, /concepts 3, 4/);
});

test("a misspelled name or a poor match is never accepted unanswered", async () => {
  const h = harness({ read: "Acme Shelfing", match: [60, 70, 80], answers: ["3", "Approve", "stop"] });
  await runLogoStages(h.deps, "a logo", "");
  assert.equal(h.asked[1].onNoAnswer, "wait");
  assert.equal(h.asked[1].fallback, "Stop here");
  assert.equal(h.svgCalls.length, 3, "one drawing and two corrections");
  assert.equal(h.asked[2].onNoAnswer, "wait");
  assert.match(h.asked[2].prompt, /80\.0%/);
});

test("typed changes redraw, then go on", async () => {
  const h = harness({ answers: ["3", "make the boxes the same size", "Approve", "Approve"] });
  const result = (await runLogoStages(h.deps, "a logo", ""))!;
  assert.ok(result.ok);
  assert.match(h.drawn[2].prompt, /same size/);
  assert.equal(h.drawn[2].references, 2);
});

test("the large drawing is made from a close-up, and one that strays is neither accepted unanswered nor sent back", async () => {
  const h = harness({ same: [false], answers: ["6", "keep the outline", "stop"] });
  const result = (await runLogoStages(h.deps, "a logo", ""))!;
  assert.ok(fs.existsSync(path.join(result.dir!, "concept-6-on-board.png")));
  // the board, the redraw and its one retry, then the same two after the typed change
  assert.equal(h.drawn.length, 5);
  assert.deepEqual(h.drawn.slice(1).map((d) => d.references), [1, 1, 1, 1], "only the close-up");
  assert.match(h.drawn[2].prompt, /earlier attempt was wrong: a plain letter/);
  assert.match(h.drawn[3].prompt, /keep the outline/);
  assert.equal(h.asked[1].onNoAnswer, "wait");
  assert.equal(h.asked[1].fallback, "Stop here");
  assert.match(h.asked[1].prompt, /may not match/);
});

test("the numbers are added here, so each one is a known drawing, however many came back", async () => {
  const h = harness({ found: 16, answers: ["18", "7", "stop"] });
  const result = (await runLogoStages(h.deps, "a logo", ""))!;
  assert.match(h.drawn[0].prompt, /Draw NO numbers/);
  assert.equal(h.asked[0].pickNumbers, 16);
  assert.equal(h.asked.length, 3, "18 is not on this board, so it is asked again");
  assert.deepEqual(h.cropped, [6 / 100], "the seventh drawing found");
  assert.equal(fs.readFileSync(path.join(result.dir!, "board-1.png"), "utf8"), "numbered");
  assert.ok(fs.existsSync(path.join(result.dir!, "board-1-drawn.png")));
});

test("drawings that cannot be told apart are cut on the grid that was asked for", async () => {
  const h = harness({ found: 0, answers: ["7", "stop"] });
  await runLogoStages(h.deps, "a logo", "");
  assert.equal(h.asked[0].pickNumbers, 20);
  assert.deepEqual(h.cropped, [1 / 5]);
});

test("without a browser the model numbers its own board", async () => {
  const h = harness({ answers: ["7", "stop"] });
  h.deps.measure = null;
  await runLogoStages(h.deps, "a logo", "");
  assert.match(h.drawn[0].prompt, /clearly numbered 1 to 20/);
  assert.deepEqual(h.cropped, []);
});

test("a retry that matches goes on as usual", async () => {
  const h = harness({ same: [false, true], answers: ["6", "stop"] });
  await runLogoStages(h.deps, "a logo", "");
  assert.equal(h.drawn.length, 3);
  assert.equal(h.asked[1].onNoAnswer, "default");
});

test("a change the SVG ignores is said, and the unchanged drawing is not accepted unanswered", async () => {
  const h = harness({ answers: ["3", "Approve", "make it an outline", "stop"] });
  await runLogoStages(h.deps, "a logo", "");
  assert.match(h.svgCalls[1], /The change comes first/);
  assert.match(h.asked[3].prompt, /Your change was not made: the model sent the drawing back unchanged/);
  assert.equal(h.asked[3].onNoAnswer, "wait");
  assert.equal(h.asked[3].fallback, "Stop here");
});

test("the spend limit stops before the next paid step", async () => {
  const h = harness({ spend: 1, limit: 1, answers: ["3"] });
  const result = (await runLogoStages(h.deps, "a logo", ""))!;
  assert.equal(result.ok, false);
  assert.match(result.text, /limit/);
  assert.equal(h.drawn.length, 1);
});

test("a critique or redesign is left to the other route", async () => {
  const h = harness({ fields: { ...FIELDS, mode: "critique" } });
  assert.equal(await runLogoStages(h.deps, "what do you think of it", ""), null);
});

test("neutrals swap for a dark page and brand colours stay", () => {
  assert.equal(forDarkPage('<rect fill="#022650"/><rect fill="#FFFFFF"/><rect fill="#ff6a00"/>'), '<rect fill="#f5f7fa"/><rect fill="#101418"/><rect fill="#ff6a00"/>');
});

test("it is wired in: an image model turns it on, and these questions are never decided by a model", () => {
  const index = fs.readFileSync("src/index.ts", "utf8");
  assert.ok(index.includes("const canStage = Boolean(config.models.logoImage?.length || config.designer.imageModel);"));
  assert.ok(index.includes("canStage ? await runStagedLogoJob(request, docs) : null"));
  const control = fs.readFileSync("src/remote/control.ts", "utf8");
  assert.ok(control.includes("q.idle || q.onNoAnswer) return false"));
  assert.ok(control.includes('question.onNoAnswer === "wait" ? 0'));
});

test("right initials do not excuse a misspelled name", () => {
  const name = "Retail Merchandising Innovations Inc";
  assert.ok(nameReadsRight("RMI Retail Merchandising Innovations Inc", name, "RMI"));
  assert.ok(nameReadsRight("Retail Merchandising Innovations", name, "RMI"));
  assert.ok(nameReadsRight("RMI", name, "RMI"));
  assert.ok(!nameReadsRight("RMI Retail Merchandizing Innovations Inc", name, "RMI"));
  assert.ok(!nameReadsRight("", name, "RMI"));
});
