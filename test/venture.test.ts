/** The venture runner: ideas rest on real posts, the judges can send the search back, the cap is kept, and nothing that looks like a key reaches its output. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Budget, BudgetExceeded, costOf } from "../src/venture/budget.js";
import { checkGrounding, findAlternatives, gatherEvidence, plain, type Evidence } from "../src/venture/evidence.js";
import { clearsBar, numberIdeas, parseIdeas, parseQueries, parseScores, rankIdeas, stageLimits, type Idea, type Score } from "../src/venture/funnel.js";
import { parseVentureArgs } from "../src/venture/cli.js";
import { runVenture, type Deps } from "../src/venture/runner.js";
import { buildPrototype, childEnv, prepareWorkspace, spentIn, sweepWorkspace } from "../src/venture/sandbox.js";

// ------------------------------------------------------------------------------------------------ budget

test("a call that could pass the cap is refused before it is made, counting calls already under way", () => {
  const b = new Budget(1, 0.1);
  const s = b.scope("part", 0.25);
  s.enter();
  s.enter();
  assert.throws(() => s.enter(), BudgetExceeded, "two calls are assumed to cost 0.2, a third would pass the part's 0.25");
  s.leave();
  s.add(0.2);
  assert.throws(() => s.enter(), BudgetExceeded, "0.2 spent and one call under way");
  const whole = new Budget(0.3, 0.1);
  whole.add(0.25);
  assert.throws(() => whole.guard(), BudgetExceeded);
});

test("a call with no reported price is counted at a flat pessimistic rate, never as free", () => {
  assert.equal(costOf({ cost: 0.5 }), 0.5);
  assert.equal(costOf({ cost: 0, tokens: 10_000 }), 0, "a reported zero is a real zero");
  assert.ok(costOf({ tokens: 1_000_000 }) >= 1);
  assert.throws(() => new Budget(0), /more than zero/);
});

test("the ideas get the biggest share, then building, then the launch", () => {
  const l = stageLimits(20);
  assert.deepEqual([l.diverge, l.build, l.launch].map((n) => Math.round(n * 100) / 100), [8, 8, 4]);
});

// ------------------------------------------------------------------------------------------------ real posts

const POST = (id: string, text: string, url = `https://news.ycombinator.com/item?id=${id}`): Evidence => ({ id, source: "hn", url, title: "", text, date: "2026-01-01" });
const POSTS = [
  POST("E1", "I spend three hours every Sunday copying supplier price changes into my pricing spreadsheet and I always miss a few rows."),
  POST("E2", "Every time my supplier raises costs I have to redo the margin on 400 products by hand, there must be a better way."),
  POST("E3", "Nobody tells you that payment fees and returns eat half of the margin on small orders."),
  POST("E4", "I would pay for something that just tells me which of my products lost money after fees last month."),
];

test("an idea is grounded only when its quotes are really in at least two different posts", () => {
  const good = [{ id: "E1", quote: "I spend three hours every Sunday copying supplier price changes" }, { id: "E2", quote: "redo the margin on 400 products by hand" }];
  assert.equal(checkGrounding(good, POSTS).ok, true);
  assert.equal(checkGrounding(good.slice(0, 1), POSTS).ok, false, "one post is anecdote");
  assert.equal(checkGrounding([{ id: "E1", quote: "I spend three hours every Sunday copying supplier price changes" }, { id: "E1", quote: "I always miss a few rows in the pricing spreadsheet" }], POSTS).ok, false, "two quotes from one post are one post");
  assert.equal(checkGrounding([{ id: "E1", quote: "everyone hates repricing their whole catalogue each month" }, { id: "E2", quote: "redo the margin on 400 products by hand" }], POSTS).ok, false, "a made-up quote does not count");
  assert.equal(checkGrounding([{ id: "E9", quote: "redo the margin on 400 products by hand" }, { id: "E2", quote: "redo the margin on 400 products by hand" }], POSTS).ok, false, "a post that does not exist does not count");
  assert.equal(checkGrounding([{ id: "E1", quote: "hours" }, { id: "E2", quote: "by hand" }], POSTS).ok, false, "a few words prove nothing");
  assert.equal(checkGrounding([{ id: "E1", quote: "I SPEND three hours, every Sunday, copying supplier price changes!" }, { id: "E3", quote: "payment fees and returns eat half of the margin" }], POSTS).ok, true, "case and punctuation do not matter");
});

test("posts are fetched from the public APIs, cleaned, numbered and never repeated, and a failing source is skipped", async () => {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    if (url.includes("hn.algolia.com") && url.includes("tags=comment")) return { hits: [{ objectID: "11", comment_text: "I always wish there was a tool&#x27;s that <p>handles my supplier price changes in a spreadsheet every single week</p>", story_title: "Ask HN", created_at: "2026-02-03T10:00:00Z", author: "someone" }, { objectID: "12", comment_text: "short" }] };
    if (url.includes("hn.algolia.com")) return { hits: [{ objectID: "11", comment_text: "I always wish there was a tool&#x27;s that <p>handles my supplier price changes in a spreadsheet every single week</p>" }] };
    if (url.includes("stackexchange.com") && url.includes("site=money")) return { items: [{ title: "Pricing &amp; margin", body: "<p>How do I recalculate my retail price after supplier price changes hit my spreadsheet by twelve percent?</p>", link: "https://money.stackexchange.com/q/1", creation_date: 1700000000 }] };
    throw new Error("down");
  };
  const posts = await gatherEvidence(["supplier price changed spreadsheet"], fetcher, 40, 5);
  assert.deepEqual(posts.map((p) => p.id), ["E5", "E6"]);
  assert.equal(posts[0]!.text, "I always wish there was a tool's that handles my supplier price changes in a spreadsheet every single week");
  assert.ok(!JSON.stringify(posts).includes("someone"), "no author names are kept");
  assert.equal(posts[1]!.source, "stackexchange");
  assert.equal(plain("a<br>b &amp; c"), "a b & c");
  const alternatives = await findAlternatives("margin calculator", async (url) => (url.includes("github") ? { items: [{ full_name: "a/margin", html_url: "https://github.com/a/margin", description: "A margin calculator", stargazers_count: 120 }] } : { hits: [{ objectID: "9", title: "Show HN: MarginTool" }] }));
  assert.deepEqual(alternatives.map((a) => a.source), ["github", "hn"]);
  assert.ok(asked.length > 0);
});

// ------------------------------------------------------------------------------------------------ funnel

const idea = (name: string, paid = true): Idea => ({ id: name.toLowerCase(), name, oneLiner: "", audience: "a", painPoint: "p", evidence: [], businessCase: { buyer: "b", payEvidence: [], payVerified: paid, reach: "", economics: "", risks: "", firstTest: "" }, sources: [], alternatives: [], pricing: "$9", mvpScope: "", demo: "" });
const score = (f: number, w: number, d: number): Score => ({ feasibility: f, willingnessToPay: w, differentiation: d, note: "weak" });

test("only ideas that clear the bar survive, the best first, and an unscored idea never does", () => {
  const ideas = [idea("Alpha"), idea("Bravo"), idea("Charlie"), idea("Delta")];
  const a = new Map([["alpha", score(7, 6, 6)], ["bravo", score(9, 9, 4)], ["charlie", score(9, 9, 9)]]);
  const ranked = rankIdeas(ideas, [a, a], 2, 6);
  assert.deepEqual(ranked.map((r) => r.idea.name), ["Charlie", "Bravo", "Alpha", "Delta"]);
  assert.deepEqual(ranked.map((r) => r.survived), [true, false, true, false], "bravo averages 7.3 but its differentiation of 4 is below bar - 1; alpha is modest but clears it");
  assert.match(ranked[1]!.killReason!, /Below the bar of 6; weakest on differentiation/);
  assert.equal(ranked[3]!.killReason, "No judge could score it.");
  assert.equal(clearsBar(score(7, 5, 5), 6), false);
  assert.equal(clearsBar(score(8, 6, 5), 6), true);
});

test("a bar nobody clears keeps nothing, and more than the limit passing keeps the top few", () => {
  const ideas = [idea("A"), idea("B"), idea("C")];
  const m = new Map([["a", score(4, 3, 3)], ["b", score(5, 3, 3)], ["c", score(5, 4, 3)]]);
  assert.ok(rankIdeas(ideas, [m], 2, 6).every((r) => !r.survived));
  const strong = new Map([["a", score(8, 8, 8)], ["b", score(9, 9, 9)], ["c", score(7, 7, 7)]]);
  const ranked = rankIdeas(ideas, [strong], 2, 6);
  assert.deepEqual(ranked.map((r) => [r.idea.name, r.survived]), [["B", true], ["A", true], ["C", false]]);
  assert.match(ranked[2]!.killReason!, /Passed, but 2 better ideas were kept/);
});

test("scores are the judges' mean and held to 1 to 10, and an unreadable reply scores nothing", () => {
  const one = parseScores('Here: {"scores":[{"id":"a","feasibility":99,"willingnessToPay":5,"differentiation":0.2,"note":"n"},{"id":"zzz","feasibility":5,"willingnessToPay":5,"differentiation":5}]}', ["a", "b"]);
  assert.deepEqual([...one.keys()], ["a"]);
  assert.deepEqual([one.get("a")!.feasibility, one.get("a")!.differentiation], [10, 1]);
  assert.equal(parseScores("no json here", ["a"]).size, 0);
  assert.equal(rankIdeas([idea("A")], [new Map([["a", score(4, 4, 4)]]), new Map([["a", score(8, 8, 8)]])], 1, 0)[0]!.average.feasibility, 6);
});

test("ideas and search phrases are read from a reply; an idea with no cited quote is dropped; a repeat or an earlier name is not kept", () => {
  const cite = [{ id: "E1", quote: "a quote long enough to check" }];
  const reply = JSON.stringify({ ideas: [{ name: "Quote Maker", painPoint: "slow quotes", audience: "plumbers", evidence: cite }, { name: "No evidence", painPoint: "p", audience: "x" }, { name: "quote maker", painPoint: "again", audience: "y", evidence: cite }, { name: "Old One", painPoint: "p", audience: "z", evidence: cite }] });
  const found = parseIdeas(reply);
  assert.equal(found.length, 3);
  assert.deepEqual(numberIdeas([found], 5, new Set(["old-one"])).map((i) => i.id), ["quote-maker"]);
  assert.deepEqual(parseQueries('{"queries":["how do you track supplier price rises","ok","how do you track supplier price rises"]}'), ["how do you track supplier price rises"]);
});

// ------------------------------------------------------------------------------------------------ the run

const FAKE_KEY = "sk-or-" + "v1-" + "f".repeat(40);
const QUOTE_A = "I spend three hours every Sunday copying supplier price changes";
const QUOTE_B = "redo the margin on 400 products by hand";
const PAY_QUOTE = "I would pay for something that just tells me which of my products lost money after fees last month";
const ideaJson = (names: string[], grounded = true, ids = ["E1", "E2"], pays = true) =>
  JSON.stringify({ ideas: names.map((name) => ({ businessCase: { buyer: "shop owners who price by hand", payEvidence: pays ? [{ id: ids[3] ?? ids[0], quote: PAY_QUOTE }] : [{ id: ids[0], quote: "people will certainly pay a great deal for this kind of thing" }], reach: "small shop communities in the posts", economics: "assumption: 40 shops x $9 = $360 a month", risks: "free spreadsheets", firstTest: "ask ten shop owners" }, name, oneLiner: `${name} for small shops`, audience: "shop owners", painPoint: `${name} takes hours`, evidence: grounded ? [{ id: ids[0], quote: QUOTE_A }, { id: ids[1], quote: QUOTE_B }] : [{ id: "E1", quote: "something nobody wrote anywhere at all" }, { id: "E2", quote: "another invented sentence about the market" }], pricing: "$9/month", mvpScope: "one page", demo: "enter numbers, get a result" })) });
const kitReply = JSON.stringify({
  posts: [{ community: "r/smallbusiness", title: "Feedback wanted", body: `I built this. My key is ${FAKE_KEY} (oops). [LINK]`, checkRules: "no links in titles" }],
  emails: [{ subject: "A quick tool", body: "Hello", sendAfterDays: 0 }],
  checklist: ["What did you expect?"],
});

interface Plan {
  /** The names proposed in each round, in order. */
  rounds: { names: string[]; grounded?: boolean; pays?: boolean; scores: [number, number, number] }[];
  cost?: number;
}

function harness(plan: Plan, over: Partial<Deps> = {}) {
  const calls: { role: string; reason: string; user: string }[] = [];
  const listeners = new Set<(n: number) => void>();
  let round = 0;
  const deps: Deps = {
    ask: async (o) => {
      calls.push({ role: o.role, reason: o.reason, user: o.user });
      for (const cb of listeners) cb(plan.cost ?? 0.01);
      if (o.system.includes("plan a search")) return JSON.stringify({ queries: ["supplier price change spreadsheet by hand", "recalculate margin every week"] });
      if (o.system.includes("find small software businesses")) {
        const ids = [...o.user.matchAll(/^(E\d+) \[/gm)].map((m) => m[1]!);
        const current = plan.rounds[Math.min(round, plan.rounds.length - 1)]!;
        round++;
        return ideaJson(current.names, current.grounded !== false, ids, current.pays !== false);
      }
      if (o.role === "JUDGE") {
        const r = plan.rounds[Math.min(round - 1, plan.rounds.length - 1)]!;
        const ids = [...o.user.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
        return JSON.stringify({ scores: ids.map((id) => ({ id, feasibility: r.scores[0], willingnessToPay: r.scores[1], differentiation: r.scores[2], note: `weakest point of ${id}` })) });
      }
      if (o.system.includes("research note")) return "The posts show a real weekly chore. Ask five shop owners what they pay for today.";
      return kitReply;
    },
    subscribeCost: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    research: async (queries, startAt) => POSTS.map((p, i) => ({ ...p, id: `E${startAt + i}` })),
    alternatives: async () => [{ name: "free-margin-calc", url: "https://github.com/a/b", about: "A free margin calculator", stars: 300, source: "github" }],
    build: async (o) => {
      fs.mkdirSync(o.dir, { recursive: true });
      fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>tool</h1>");
      fs.writeFileSync(path.join(o.dir, ".env"), `OPENROUTER_API_KEY=${FAKE_KEY}\n`);
      o.onLine(`using ${FAKE_KEY} to build`);
      return { ok: true, spent: 0.5, exitCode: 0 };
    },
    sweep: sweepWorkspace,
    log: () => {},
    ...over,
  };
  return { deps, calls };
}

const options = (out: string, over = {}) => ({ budget: 20, ideas: 4, survivors: 2, outDir: out, runId: "run1", models: { generator: ["g/model"], advisor: ["a/model"], judges: ["j/one", "j/two"] }, ...over });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "venture-"));
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const read = (...p: string[]) => fs.readFileSync(path.join(...p), "utf8");

test("a strong first round is built, and only ideas that clear the bar are", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["Tax Counter", "Menu Costing", "Weak Tool"], scores: [8, 7, 7] }] });
  const r = await runVenture(options(out, { survivors: 2 }), deps);
  assert.equal(r.rounds.length, 1, "no second round is needed");
  assert.deepEqual(r.ranked.filter((x) => x.survived).length, 2);
  assert.ok(calls.some((c) => c.role === "PLANNER"), "the Planner's models find the ideas");
  assert.ok(!calls.some((c) => c.role === "ADVISOR" && c.reason.startsWith("Round")), "the cheap Advisor models do not");
  const built = fs.readdirSync(r.runDir).filter((n) => fs.statSync(path.join(r.runDir, n)).isDirectory());
  assert.equal(built.length, 2);
  for (const slug of built) {
    const actions = JSON.parse(read(r.runDir, slug, "actions.json")).actions as { status: string; requiresHuman: boolean; kind: string }[];
    assert.ok(actions.length >= 3 && actions.every((a) => a.status === "needs_approval" && a.requiresHuman));
  }
  const summary = read(r.runDir, "SUMMARY.md");
  assert.match(summary, /Real posts it rests on: https:\/\/news\.ycombinator\.com/);
  assert.match(summary, /Already exists: free-margin-calc/);
});

test("weak ideas send the search back, with the judges' reasons, and the run builds the first round that passes", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["Spreadsheet Clone"], scores: [8, 3, 2] }, { names: ["Fee Eater"], scores: [8, 7, 7] }] });
  const r = await runVenture(options(out, { survivors: 1 }), deps);
  assert.equal(r.rounds.length, 2);
  assert.equal(r.rounds[0]!.ranked.filter((x) => x.survived).length, 0);
  assert.deepEqual(r.built.map((b) => b.idea.name), ["Fee Eater"]);
  const second = calls.filter((c) => c.reason.startsWith("Round 2"));
  assert.ok(second.some((c) => /weakest point of spreadsheet-clone/.test(c.user) || /Below the bar/.test(c.user)), "the second search is told what was wrong");
  assert.ok(second.some((c) => c.user.includes("Spreadsheet Clone")), "and which ideas not to repeat");
});

test("after three weak rounds the run is cancelled and nothing is built", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["One"], scores: [5, 3, 3] }, { names: ["Two"], scores: [5, 3, 3] }, { names: ["Three"], scores: [5, 3, 3] }, { names: ["Four"], scores: [9, 9, 9] }] });
  const r = await runVenture(options(out), deps);
  assert.equal(r.rounds.length, 3, "a fourth round is not run");
  assert.equal(r.rejected, true);
  assert.equal(r.built.length, 0);
  assert.ok(!calls.some((c) => /^Launch kit/.test(c.reason)));
  assert.match(read(r.runDir, "SUMMARY.md"), /No idea cleared the bar of 6\/10 in 3 rounds\. Nothing was built\..*cancelled/);
  assert.ok(!fs.existsSync(path.join(r.runDir, "DOSSIER.md")));
  assert.ok(r.spent < 1, "the rest of the budget is kept");
});

test("with --on-fail dossier, a rejected run leaves a research note on the best ideas instead of a build", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["One"], scores: [5, 3, 3] }] });
  const r = await runVenture(options(out, { rounds: 2, onFail: "dossier" }), deps);
  assert.equal(r.built.length, 0);
  const dossier = read(r.runDir, "DOSSIER.md");
  assert.match(dossier, /## Two|## One|Ask five shop owners/);
  assert.match(read(r.runDir, "SUMMARY.md"), /DOSSIER\.md/);
});

test("an idea whose quotes are not in the posts is thrown out before any judge sees it", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["Invented"], grounded: false, scores: [9, 9, 9] }] });
  const r = await runVenture(options(out, { rounds: 1 }), deps);
  assert.equal(r.rounds[0]!.ungrounded.length, 1);
  assert.ok(!calls.some((c) => c.role === "JUDGE"), "judges never see an ungrounded idea");
  assert.equal(r.built.length, 0);
  assert.match(read(r.runDir, "SUMMARY.md"), /thrown out as not supported by the posts: Invented/);
});

test("a search that finds almost no real posts judges nothing and tries again", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["X"], scores: [9, 9, 9] }] }, { research: async () => [] });
  const r = await runVenture(options(out, { rounds: 2 }), deps);
  assert.equal(r.rounds.length, 2);
  assert.ok(!calls.some((c) => c.role === "JUDGE"));
  assert.equal(r.rejected, true);
});

test("no key reaches anything written, and a real .env in a sandbox is taken out", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["Tax Counter"], scores: [8, 7, 7] }] });
  const r = await runVenture(options(out, { survivors: 1 }), deps);
  const hits = files(out).filter((f) => !/\.env$/.test(f)).filter((f) => fs.readFileSync(f, "utf8").includes("f".repeat(40)));
  assert.deepEqual(hits, []);
  assert.deepEqual(files(out).filter((f) => path.basename(f) === ".env"), [], "removed by the sweep");
  assert.ok(read(r.runDir, "tax-counter", "LAUNCH_KIT.md").includes("[REDACTED]"));
  assert.ok(read(r.runDir, "tax-counter", ".venture", "build.log").includes("[REDACTED]"));
});

test("the ideas stage stops making calls once it would pass its share, and the whole run stays under the cap", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }], cost: 0.1 });
  const r = await runVenture(options(out, { budget: 0.4 }), deps);
  assert.ok(calls.length <= 3, `ideas get 40% of $0.40 = $0.16, so only a few calls fit (made ${calls.length})`);
  assert.equal(r.built.length, 0);
  assert.ok(r.spent <= 0.4);
  assert.match(read(r.runDir, "SUMMARY.md"), /Budget stop/);
});

test("a build is told to stop when the building share of the run is used up, and a failed build writes no launch kit", async () => {
  const out = tmp();
  let reason: string | undefined;
  const { deps, calls } = harness(
    { rounds: [{ names: ["A"], scores: [9, 9, 9] }] },
    {
      build: async (o) => {
        reason = o.shouldStop(99);
        return { ok: false, spent: 2, exitCode: null, stopped: reason };
      },
    }
  );
  const r = await runVenture(options(out, { survivors: 1 }), deps);
  assert.match(reason ?? "", /used up/);
  assert.ok(!calls.some((c) => /^Launch kit/.test(c.reason)));
  assert.match(read(r.runDir, "SUMMARY.md"), /build stopped/);
});

test("ideas-only uses the whole budget for the search and judging, and builds nothing", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["A", "B"], scores: [8, 7, 7] }] });
  let built = 0;
  const r = await runVenture(options(out, { ideasOnly: true, budget: 0.5 }), { ...deps, build: async (o) => (built++, deps.build(o)) });
  assert.equal(built, 0);
  assert.match(read(r.runDir, "SUMMARY.md"), /Ideas only: nothing was built/);
  assert.deepEqual(fs.readdirSync(r.runDir).filter((n) => fs.statSync(path.join(r.runDir, n)).isDirectory()), []);
});

// ------------------------------------------------------------------------------------------------ the command line and isolation

test("the command line needs a budget and keeps its numbers in range", () => {
  assert.match(parseVentureArgs([]) as string, /budget is required/);
  assert.match(parseVentureArgs(["--budget", "0"]) as string, /budget is required/);
  assert.match(parseVentureArgs(["--budget", "20", "--ideas", "1"]) as string, /--ideas/);
  assert.match(parseVentureArgs(["--budget", "20", "--ideas", "3", "--survivors", "4"]) as string, /--survivors/);
  assert.match(parseVentureArgs(["--budget", "20", "--rounds", "9"]) as string, /--rounds/);
  assert.match(parseVentureArgs(["--budget", "20", "--on-fail", "spend"]) as string, /--on-fail/);
  const ok = parseVentureArgs(["--budget", "20", "--topic", "invoicing"]);
  assert.ok(typeof ok === "object" && ok.budget === 20 && ok.ideas === 6 && ok.survivors === 2 && ok.rounds === 3 && ok.bar === 6 && ok.onFail === "cancel" && ok.topic === "invoicing");
});

test("the runner is separate from the harness's own task code, and its output is ignored by git", () => {
  for (const f of fs.readdirSync("src/venture")) {
    const text = fs.readFileSync(path.join("src/venture", f), "utf8");
    assert.ok(!/from "\.\.\/index\.js"/.test(text), `${f} must not import the harness entry`);
  }
  assert.match(fs.readFileSync(".gitignore", "utf8"), /^\.ventures\/$/m);
});

// ------------------------------------------------------------------------------------------------ the child process

test("the build child gets no keys but the harness's own, and its own state files", () => {
  const dir = tmp();
  const env = childEnv(dir, { PATH: "/bin", OPENROUTER_API_KEY: "or-key-value-123", GITHUB_TOKEN: "gh-token-value", AWS_SECRET_ACCESS_KEY: "aws-secret-value", YIMPIM_AGENT_CONTEXT: "1" } as NodeJS.ProcessEnv);
  assert.equal(env.OPENROUTER_API_KEY, "or-key-value-123");
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(env.YIMPIM_AGENT_CONTEXT, undefined);
  for (const k of ["YIMPIM_USAGE_FILE", "YIMPIM_HISTORY_DB", "YIMPIM_APPROVALS_FILE"]) assert.ok(env[k]!.startsWith(dir), `${k} stays inside the workspace`);
});

test("a build that spends its share is stopped, and what it spent is read from its own usage file", async () => {
  const dir = tmp();
  prepareWorkspace(dir, "# brief");
  const script = path.join(dir, "fake-harness.mjs");
  fs.writeFileSync(
    script,
    `import fs from "node:fs"; fs.writeFileSync(process.env.YIMPIM_USAGE_FILE, JSON.stringify({ totals: { cost: 3.5 } })); setInterval(() => {}, 1000);`
  );
  const seen: string[] = [];
  const r = await buildPrototype({ dir, task: "t", limitUsd: 2, shouldStop: () => undefined, onLine: (l) => seen.push(l), entry: { args: [script] }, pollMs: 200 });
  assert.equal(r.ok, false);
  assert.match(r.stopped ?? "", /share was nearly used/);
  assert.equal(r.spent, 3.5);
  assert.equal(spentIn(path.join(dir, ".venture", "usage.json")), 3.5);
  assert.equal(spentIn(path.join(dir, "nothing.json")), 0);
});

test("a build that finishes inside its share is a success, and the whole run can stop it too", async () => {
  const dir = tmp();
  prepareWorkspace(dir, "# brief");
  const done = path.join(dir, "done.mjs");
  fs.writeFileSync(done, `import fs from "node:fs"; fs.writeFileSync(process.env.YIMPIM_USAGE_FILE, JSON.stringify({ totals: { cost: 0.25 } })); console.log("built");`);
  const lines: string[] = [];
  const ok = await buildPrototype({ dir, task: "t", limitUsd: 2, shouldStop: () => undefined, onLine: (l) => lines.push(l), entry: { args: [done] }, pollMs: 200 });
  assert.deepEqual([ok.ok, ok.spent], [true, 0.25]);
  assert.ok(lines.includes("built"));
  const slow = path.join(dir, "slow.mjs");
  fs.writeFileSync(slow, `setInterval(() => {}, 1000);`);
  const cut = await buildPrototype({ dir, task: "t", limitUsd: 2, shouldStop: () => "the whole run is out of budget", onLine: () => {}, entry: { args: [slow] }, pollMs: 200 });
  assert.equal(cut.ok, false);
  assert.equal(cut.stopped, "the whole run is out of budget");
});

test("the sweep reports a key left in a prototype without changing the file", () => {
  const dir = tmp();
  const file = path.join(dir, "app.js");
  fs.writeFileSync(file, `const k = "AKIA${"A".repeat(16)}";\n`);
  fs.writeFileSync(path.join(dir, "index.html"), "<p>hi</p>");
  const swept = sweepWorkspace(dir);
  assert.deepEqual(swept.findings.map((f) => f.file), ["app.js"]);
  assert.ok(fs.readFileSync(file, "utf8").includes("AKIA"), "the file is left for the person to fix");
  assert.ok(swept.previews.some((p) => p.includes("index.html")));
});

test("a post is on topic only when most of the search's words are in it, and an existing-tools search is a few keywords", async () => {
  const { relevant, keywordQuery } = await import("../src/venture/evidence.js");
  assert.equal(relevant("supplier price increase spreadsheet", { title: "", text: "My supplier announced a price increase and I update the spreadsheet by hand" }), true);
  assert.equal(relevant("supplier price increase spreadsheet", { title: "", text: "Getty Images is suing the creators of Stable Diffusion over fair use" }), false);
  assert.equal(relevant("supplier price increase spreadsheet", { title: "", text: "The price of eggs went up" }), false, "one matching word is noise");
  assert.equal(keywordQuery("Free-shipping threshold and net margin simulator for independent sellers"), "free shipping threshold margin");
});

test("an idea with no verified quote of anyone paying is held to 4 on willingness to pay and cannot be built, however high the judges score it", () => {
  const unpaid = rankIdeas([idea("Hopeful", false), idea("Paid", true)], [new Map([["hopeful", score(9, 9, 9)], ["paid", score(8, 8, 8)]])], 2, 6);
  assert.deepEqual(unpaid.map((r) => [r.idea.name, r.survived]), [["Paid", true], ["Hopeful", false]]);
  assert.equal(unpaid[1]!.average.willingnessToPay, 4);
  assert.match(unpaid[1]!.killReason!, /No verified quote shows anyone paying/);
});

test("the business case is read, its pay quotes are checked against the posts, and it is shown to the judges and in the summary", async () => {
  const out = tmp();
  const { deps, calls } = harness({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 7] }] });
  const r = await runVenture(options(out, { survivors: 1 }), deps);
  const judged = calls.find((c) => c.role === "JUDGE")!.user;
  assert.match(judged, /"moneyEvidenceVerified":true/);
  assert.match(judged, /"quotesShowingMoney":\["I would pay for something/);
  const summary = read(r.runDir, "SUMMARY.md");
  assert.match(summary, /Money in the posts: "I would pay for something/);
  assert.match(summary, /Economics \(assumptions\): assumption: 40 shops/);
  assert.match(summary, /Cheapest first test: ask ten shop owners/);
});

test("a business case whose money quote is not in any post is not trusted, and the idea cannot pass", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["Wishful"], pays: false, scores: [9, 9, 9] }] });
  const r = await runVenture(options(out, { rounds: 1 }), deps);
  assert.equal(r.rounds[0]!.ranked[0]!.idea.businessCase.payVerified, false);
  assert.equal(r.built.length, 0);
  assert.match(read(r.runDir, "SUMMARY.md"), /none verified \(willingness to pay is capped at 4\)/);
});
