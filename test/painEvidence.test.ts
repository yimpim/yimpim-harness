import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { citedPostShowsMoney, classifySource, filterPainPosts, showsMoney } from "../src/venture/painEvidence.js";
import { gatherEvidence } from "../src/venture/evidence.js";
import { QUERY_SYSTEM, WEB_SCOUT_SYSTEM, JUDGE_SYSTEM, PAGE_RULES, buildTask, fixTask } from "../src/venture/prompts.js";
import { SPEC_SYSTEM } from "../src/venture/buildSpec.js";
import { parseCounts, recordTests, runUnitTests, testIssues } from "../src/venture/unitTests.js";

const post = (url: string, title: string, text: string, source: "web" | "hn" = "web") => ({ id: "E1", url, title, text, source, date: "" });

test("vendor price pages, agency pages, freelancer listings and cost articles are not pain evidence; a person describing their own problem is", () => {
  const kind = (p: ReturnType<typeof post>) => classifySource(p).kind;
  assert.equal(kind(post("https://www.upwork.com/hire/vector-tracing-freelancers/", "Hire vector tracers", "Find freelancers, from $5/hr")), "listing");
  assert.equal(kind(post("https://www.vectordesign.us/vector-conversion-cost/", "Vector conversion cost", "Request a free quote. Our team converts files starting at $8.")), "vendor");
  assert.equal(kind(post("https://vectorwiz.com/guides/vector-conversion-cost", "How much does vector conversion cost?", "Prices vary by complexity and turnaround.")), "seo");
  assert.equal(kind(post("https://example.com/best-label-printers", "Best label printers 2025", "We compare the top picks.")), "seo");
  assert.equal(kind(post("https://www.reddit.com/r/screenprinting/comments/abc/how_do_you_clean_nodes/", "How do you clean nodes", "ok")), "first_hand");
  assert.equal(kind(post("https://www.t-shirtforums.com/threads/separations.1/", "Separations", "ok")), "first_hand");
  assert.equal(kind(post("https://signs101.com/threads/node-cleanup.9/", "Node cleanup", "ok")), "first_hand");
  assert.equal(kind(post("https://smallshop.example/notes", "Notes", "I spend two hours a week fixing nodes by hand and I pay my cousin $20 to do it.")), "first_hand");
  assert.equal(kind(post("https://smallshop.example/about", "About", "A company overview with nothing in it.")), "seo");
  assert.equal(kind(post("https://news.ycombinator.com/item?id=1", "x", "y", "hn")), "first_hand");
});

test("only first-hand posts are kept, but a sparse niche is never starved: with too few left nothing is dropped", () => {
  const people = [1, 2, 3].map((n) => post(`https://www.reddit.com/r/a/comments/${n}/t/`, "t", "I pay $40 for this every job"));
  const vendors = [post("https://x.example/pricing", "Pricing", "Request a quote"), post("https://www.fiverr.com/g", "g", "from $5")];
  const f = filterPainPosts([...people, ...vendors]);
  assert.equal(f.kept.length, 3);
  assert.deepEqual(f.dropped.map((d) => d.kind).sort(), ["listing", "vendor"]);
  const sparse = filterPainPosts([people[0]!, ...vendors]);
  assert.equal(sparse.kept.length, 3, "everything kept: too few to be picky");
  assert.equal(sparse.starved, true);
  assert.equal(sparse.dropped.length, 0);
});

test("at least one cited post must show money or time spent: any one is enough, and a post that does not say so is not", () => {
  assert.equal(showsMoney("I pay a freelancer $15 per file"), true);
  assert.equal(showsMoney("It takes me 2 hours a week"), true);
  assert.equal(showsMoney("the price doubled this year"), true);
  assert.equal(showsMoney("it crashes when I open a big file"), false);
  const posts = [{ id: "E1", text: "it crashes when I open a big file" }, { id: "E2", text: "I pay $30 a month for the plugin and hate it" }];
  assert.equal(citedPostShowsMoney([{ id: "E1" }], posts), false);
  assert.equal(citedPostShowsMoney([{ id: "E1" }, { id: "E2" }], posts), true);
  assert.equal(citedPostShowsMoney([{ id: "E9" }], posts), false);
});

test("no single source fills the pool: Hacker News holds at most about half, so the other sources have room", async () => {
  const hits = Array.from({ length: 15 }, (_, i) => ({ objectID: String(i + 1), comment_text: "paying someone to convert files by hand is a waste, we pay " + i + " dollars every job", story_title: "t" + i, created_at: "2025-01-01T00:00:00Z" }));
  const fetcher = async (url: string): Promise<unknown> => {
    if (url.includes("hn.algolia")) return { hits };
    if (url.includes("stackexchange")) return { items: [{ link: "https://se.example/q/1", title: "converting files by hand", body: "converting files by hand every week wastes hours and paying someone costs money", creation_date: 1700000000 }] };
    return { items: [] };
  };
  const got = await gatherEvidence(["converting files by hand"], fetcher as never, 10);
  const byHn = got.filter((e) => e.source === "hn").length;
  assert.ok(byHn <= 5, `hn ${byHn} of ${got.length}`);
});

test("the prompts say where trades talk, what is not evidence, what judges mark down, and what every build must test", () => {
  assert.match(QUERY_SYSTEM, /niche subreddit, a trade forum, a review thread/);
  assert.match(QUERY_SYSTEM, /so a sparse trade still finds something/);
  assert.match(WEB_SCOUT_SYSTEM, /niche communities[^]*subreddits[^]*trade forums[^]*review threads/);
  assert.match(WEB_SCOUT_SYSTEM, /price or services page[^]*freelancer or contractor listing/);
  assert.match(JUDGE_SYSTEM, /vendor rate cards[^]*mark its willingnessToPay and differentiation down hard/);
  const idea = { name: "N", oneLiner: "x", audience: "y", painPoint: "z", pricing: "$79 one-time", valueMoat: "m", monetizationModel: "licensed_tool" } as never;
  for (const text of [PAGE_RULES, buildTask(idea), fixTask(idea, ["a"])]) {
    assert.match(text, /3 to 6 focused unit tests[^]*__tests__\/[^]*node:test and node:assert/);
    assert.match(text, /run node --test and make it pass[^]*QA_REVIEW\.md and the run summary/);
    assert.match(text, /no window or document in it/);
  }
  assert.match(SPEC_SYSTEM, /## Core logic and tests[^]*3 to 6 behaviours[^]*node --test/);
});

test("the tests are run with Node's own runner and counted; none, too few or failing ones are sent back, and the count is written to QA_REVIEW.md", () => {
  assert.deepEqual(parseCounts("TAP version 13\n# tests 4\n# pass 3\n# fail 1\n"), { passed: 3, failed: 1 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ut-"));
  assert.match(testIssues(runUnitTests(dir))[0]!, /There are no unit tests[^]*3 to 6 focused tests[^]*node:test/);
  fs.mkdirSync(path.join(dir, "__tests__"));
  const file = (names: string[], ok = true): string =>
    ['const test = require("node:test");', 'const assert = require("node:assert/strict");', ...names.map((n) => 'test("' + n + '", () => { assert.equal(1, ' + (ok ? 1 : 2) + '); });')].join(String.fromCharCode(10));
  fs.writeFileSync(path.join(dir, "__tests__", "a.test.js"), file(["t1", "t2"]));
  const two = runUnitTests(dir);
  assert.equal(two.passed, 2);
  assert.match(testIssues(two)[0]!, /Only 2 unit tests pass: write at least 3/);
  fs.writeFileSync(path.join(dir, "__tests__", "b.test.js"), file(["t3", "t4"]));
  const four = runUnitTests(dir);
  assert.equal(four.passed, 4);
  assert.deepEqual(testIssues(four), []);
  recordTests(dir, four);
  recordTests(dir, four);
  const qa = fs.readFileSync(path.join(dir, "QA_REVIEW.md"), "utf8");
  assert.equal((qa.match(/Unit tests \(node --test\)/g) ?? []).length, 1, "written once, not stacked");
  assert.match(qa, /4 passing in 2 files/);
  fs.writeFileSync(path.join(dir, "__tests__", "c.test.js"), file(["t5"], false));
  const bad = runUnitTests(dir);
  assert.ok(bad.failed >= 1);
  assert.match(testIssues(bad)[0]!, /node --test fails/);
});
