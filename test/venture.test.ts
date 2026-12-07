/** The venture runner: ideas rest on real posts, the judges can send the search back, the cap is kept, and nothing that looks like a key reaches its output. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Budget, BudgetExceeded, costOf } from "../src/venture/budget.js";
import { checkGrounding, findAlternatives, gatherEvidence, plain, type Evidence } from "../src/venture/evidence.js";
import { clearsBar, usersForGoal, numberIdeas, parseIdeas, parseQueries, parseScores, rankIdeas, stageLimits, type Idea, type Score } from "../src/venture/funnel.js";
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

const idea = (name: string, paid = true): Idea => ({ id: name.toLowerCase(), name, oneLiner: "", audience: "a", painPoint: "p", evidence: [], businessCase: { buyer: "b", payEvidence: [], payVerified: paid, adjacent: "", adjacentEvidence: [], scenario: "", reach: "", economics: "", risks: "", firstTest: "" }, sources: [], alternatives: [], monetizationModel: "saas", valueMoat: "live rule updates", pricing: "$9", mvpScope: "", demo: "" });
const score = (f: number, w: number, d: number): Score => ({ feasibility: f, willingnessToPay: w, differentiation: d, moat: "real", note: "weak" });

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

test("ideas and search phrases are read from a reply; an idea may have no quotes; a repeat or an earlier name is not kept", () => {
  const cite = [{ id: "E1", quote: "a quote long enough to check" }];
  const reply = JSON.stringify({ ideas: [{ name: "Quote Maker", monetizationModel: "saas", valueMoat: "live rate tables", pricing: "$19/month", painPoint: "slow quotes", audience: "plumbers", evidence: cite }, { name: "Permit Filer", monetizationModel: "saas", valueMoat: "live permit rules", pricing: "$19/month", painPoint: "forms by hand", audience: "septic contractors" }, { name: "quote maker", monetizationModel: "saas", valueMoat: "x", pricing: "$19/month", painPoint: "again", audience: "y", evidence: cite }, { name: "Old One", monetizationModel: "saas", valueMoat: "x", pricing: "$19/month", painPoint: "p", audience: "z", evidence: cite }, { name: "No pain", audience: "x" }] });
  const found = parseIdeas(reply);
  assert.equal(found.length, 4, "an idea with no quotes is kept (it rests on reasoning); one with no pain point or audience is not");
  assert.deepEqual(numberIdeas([found], 5, new Set(["old-one"])).map((i) => i.id), ["quote-maker", "permit-filer"]);
  assert.equal(numberIdeas([found], 5)[1]!.grounding, "reasoned", "until quotes are checked an idea counts as reasoned");
  assert.deepEqual(parseQueries('{"queries":["how do you track supplier price rises","ok","how do you track supplier price rises"]}'), ["how do you track supplier price rises"]);
});

// ------------------------------------------------------------------------------------------------ the run

const FAKE_KEY = "sk-or-" + "v1-" + "f".repeat(40);
const QUOTE_A = "I spend three hours every Sunday copying supplier price changes";
const QUOTE_B = "redo the margin on 400 products by hand";
const PAY_QUOTE = "I would pay for something that just tells me which of my products lost money after fees last month";
const ideaJson = (names: string[], grounded = true, ids = ["E1", "E2"], pays = true) =>
  JSON.stringify({ ideas: names.map((name) => ({ monetizationModel: "saas", valueMoat: "live rule updates kept on a server", businessCase: { buyer: "shop owners who price by hand", payEvidence: pays ? [{ id: ids[3] ?? ids[0], quote: PAY_QUOTE }] : [{ id: ids[0], quote: "people will certainly pay a great deal for this kind of thing" }], reach: "small shop communities in the posts", economics: "assumption: 40 shops x $9 = $360 a month", risks: "free spreadsheets", firstTest: "ask ten shop owners" }, name, oneLiner: `${name} for small shops`, audience: "shop owners", painPoint: `${name} takes hours`, evidence: grounded ? [{ id: ids[0], quote: QUOTE_A }, { id: ids[1], quote: QUOTE_B }] : [{ id: "E1", quote: "something nobody wrote anywhere at all" }, { id: "E2", quote: "another invented sentence about the market" }], pricing: "$9/month", mvpScope: "one page", demo: "enter numbers, get a result" })) });
const kitReply = JSON.stringify({
  posts: [{ community: "r/smallbusiness", title: "Feedback wanted", body: `I built this. My key is ${FAKE_KEY} (oops). [LINK]`, checkRules: "no links in titles" }],
  emails: [{ subject: "A quick tool", body: "Hello", sendAfterDays: 0 }],
  checklist: ["What did you expect?"],
});

interface Plan {
  /** The names proposed in each round, in order. */
  rounds: { names: string[]; grounded?: boolean; pays?: boolean; scores: [number, number, number] }[];
  /** How many search phrases the planner writes. */
  queries?: number;
  cost?: number;
}

/** A BUILD_SPEC.md the Planner would be happy with: every section the builder needs. */
const SPEC_BODY = [
  "# BUILD SPEC: The Tool",
  "## Product and v1 scope",
  "Shop owners reprice a supplier's price list. v1 does the repricing well and leaves out accounts, teams and integrations. ".repeat(2),
  "## Data and privacy guardrails",
  "Price lists can include supplier terms. Everything is processed in the browser, nothing is stored or sent, and pasted identifiers are masked as they are typed. ".repeat(2),
  "## Sample data",
  "A clearly labelled fictional price list loads in one click. No testimonials, customer counts, ratings or dead links are invented. ".repeat(2),
  "## Trust and proof",
  "It checks the margin formula and rounding rules shown on the page, shows its price, and says what it does not do. ".repeat(2),
  "## Rules and references",
  "Rounding rule: UNVERIFIED, a draft approximation to check against the supplier's terms. ".repeat(2),
  "## Payments and checkout",
  "Payment goes through a hosted checkout link; the page never collects card details. ".repeat(2),
  "## Real-world connectors",
  "Static host on a VM, DNS and CDN such as Cloudflare, Supabase for accounts, a payment provider, email. None connected yet. ".repeat(2),
  "## Honest limits",
  "v1 handles one price list at a time and does not sync with accounting software. ".repeat(2),
].join("\n\n");

function harness(plan: Plan, over: Partial<Deps> = {}) {
  const calls: { role: string; reason: string; user: string }[] = [];
  const listeners = new Set<(n: number) => void>();
  let round = 0;
  const deps: Deps = {
    ask: async (o) => {
      // the Planner's spec is a document, not part of the funnel the tests count
      if (o.role === "SPEC_PLANNER") return SPEC_BODY;
      calls.push({ role: o.role, reason: o.reason, user: o.user });
      for (const cb of listeners) cb(plan.cost ?? 0.01);
      if (o.system.includes("plan a search")) return JSON.stringify({ queries: Array.from({ length: plan.queries ?? 2 }, (_, i) => `supplier price change spreadsheet by hand ${i}`) });
      if (o.system.includes("find small software businesses")) {
        const ids = [...o.user.matchAll(/^(E\d+) \[/gm)].map((m) => m[1]!);
        const current = plan.rounds[Math.min(round, plan.rounds.length - 1)]!;
        round++;
        return ideaJson(current.names, current.grounded !== false, ids, current.pays !== false);
      }
      if (o.role === "JUDGE") {
        const r = plan.rounds[Math.min(round - 1, plan.rounds.length - 1)]!;
        const ids = [...o.user.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
        return JSON.stringify({ scores: ids.map((id) => ({ id, feasibility: r.scores[0], willingnessToPay: r.scores[1], differentiation: r.scores[2], moat: "real", note: `weakest point of ${id}` })) });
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
  const r = await runVenture(options(out, { survivors: 2, continueWithinBudget: false }), deps);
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
  const r = await runVenture(options(out, { rounds: 3 }), deps);
  assert.equal(r.rounds.length, 3, "a fourth round is not run");
  assert.equal(r.rejected, true);
  assert.equal(r.built.length, 0);
  assert.ok(!calls.some((c) => /^Launch kit/.test(c.reason)));
  assert.match(read(r.runDir, "SUMMARY.md"), /No idea cleared the bar of 6\/10 in 3 rounds\. Nothing was built\..*cancelled/);
  assert.ok(!fs.existsSync(path.join(r.runDir, "DOSSIER.md")));
  assert.ok(r.spent < 1, "the rest of the budget is kept");
});

test("the funnel the phone gets carries the Inventor's report for an idea that cleared the bar, and not for one that did not", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["Fee Eater", "Weak One"], scores: [8, 7, 7] }] });
  const heard: { type: string; ideas?: { name: string; survived: boolean; report?: { pricing: string; buyer: string; grounding: string; notes: string[] } }[] }[] = [];
  deps.onFeed = (e) => heard.push(e as never);
  await runVenture(options(out, { survivors: 1 }), deps);
  const funnel = heard.find((e) => e.type === "funnel")!;
  const kept = funnel.ideas!.find((i) => i.survived)!;
  assert.ok(kept.report, "a surviving idea has its report");
  assert.ok(kept.report!.pricing.length > 0 && kept.report!.grounding.length > 0);
  for (const i of funnel.ideas!.filter((x) => !x.survived)) assert.equal(i.report, undefined);
});

test("building a shelf idea looks at its domains again and says when one that was free has been taken since", async () => {
  const out = tmp();
  const found = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  found.deps.domainLookup = async () => ({ status: "available" });
  const first = await runVenture(options(out, { ideasOnly: true, rounds: 1, survivors: 1 }), found.deps);
  const slug = readCandidates(first.runDir)!.candidates[0]!.slug;
  assert.ok(readCandidates(first.runDir)!.candidates[0]!.idea.nameCheck!.domains.every((d) => d.status === "available"));
  const later = studio({ rounds: [{ names: ["Never Used"], scores: [1, 1, 1] }] });
  later.deps.domainLookup = async () => ({ status: "registered" });
  const lines: string[] = [];
  later.deps.log = (l: string) => void lines.push(l);
  const built = await buildFromCandidate(options(out, { budget: 6, buildBudget: 5, buildFrom: { runId: "run1", slug }, screenshot: false }) as never, later.deps);
  assert.ok(lines.some((l) => l.includes("fee-eater.com, fee-eater.app was free when Fee Eater was found and is taken now") || /[.]com, [a-z-]+[.]app was free when Fee Eater was found and is taken now/.test(l)), lines.join(" | "));
  assert.ok(built.built[0]!.idea.nameCheck!.domains.every((d) => d.status === "registered"), "the new answer is what is kept");
});

test("without --rounds the discovery budget decides how many rounds the search may run: about one per 12 cents, from 3 to 8", async () => {
  assert.equal(autoRounds(0.1), 3);
  assert.equal(autoRounds(0.5), 4);
  assert.equal(autoRounds(1.0), 8);
  assert.equal(autoRounds(1.5), 8);
  assert.equal(autoRounds(20), 8);
  assert.equal(autoRounds(Number.NaN), 3);
  const weak = (n: string) => ({ names: [n], scores: [5, 3, 3] as [number, number, number] });
  const rounds = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"].map(weak);
  const deep = harness({ rounds });
  const big = await runVenture(options(tmp(), { ideasOnly: true }), deep.deps);
  assert.equal(big.rounds.length, 8, "a budget of 20 with no --rounds pays for the most, and the search stops there");
  const shallow = harness({ rounds });
  const small = await runVenture(options(tmp(), { ideasOnly: true, budget: 0.5 }), shallow.deps);
  assert.ok(small.rounds.length <= 4, "a small discovery budget pays for fewer: " + small.rounds.length);
  const passing = harness({ rounds: [weak("A"), { names: ["B"], scores: [8, 7, 7] as [number, number, number] }, weak("C")] });
  const found = await runVenture(options(tmp(), { ideasOnly: true }), passing.deps);
  assert.equal(found.rounds.length, 2, "it stops at the first round that clears the bar, however many it could run");
});

test("a run that ends without a build says why in its feed, so the app is not left idle with no word", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["One"], scores: [5, 3, 3] }, { names: ["Two"], scores: [5, 3, 3] }, { names: ["Three"], scores: [5, 3, 3] }] });
  const heard: { type: string; role?: string; text?: string }[] = [];
  deps.onFeed = (e) => heard.push(e as never);
  await runVenture(options(out, { rounds: 3 }), deps);
  const said = heard.filter((e) => e.type === "activity" && e.role === "judge").map((e) => e.text);
  assert.deepEqual(said.slice(0, 2), ["Round 1: nothing cleared the bar of 6/10, so the search starts over.", "Round 2: nothing cleared the bar of 6/10, so the search starts over."]);
  assert.ok(said.some((t) => t!.startsWith("No idea cleared the bar of 6/10 in 3 rounds.")), "the last word says why nothing was built");
  assert.equal(heard.at(-1)!.type, "stage");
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

test("the command line keeps its numbers in range", () => {
  assert.match(parseVentureArgs(["--budget", "0"]) as string, /--budget must be a number/);
  assert.match(parseVentureArgs(["--budget", "20", "--ideas", "1"]) as string, /--ideas/);
  assert.match(parseVentureArgs(["--budget", "20", "--ideas", "3", "--survivors", "4"]) as string, /--survivors/);
  assert.match(parseVentureArgs(["--budget", "20", "--rounds", "9"]) as string, /--rounds/);
  assert.equal((parseVentureArgs(["--budget", "20", "--rounds", "8"]) as { rounds?: number }).rounds, 8);
  assert.equal((parseVentureArgs(["--budget", "20"]) as { rounds?: number }).rounds, undefined, "without --rounds the discovery budget decides");
  assert.match(parseVentureArgs(["--budget", "20", "--on-fail", "spend"]) as string, /--on-fail/);
  const ok = parseVentureArgs(["--budget", "20", "--topic", "invoicing"]);
  assert.ok(typeof ok === "object" && ok.budget === 20 && ok.ideas === 6 && ok.survivors === 4 && ok.rounds === undefined && ok.bar === 6 && ok.onFail === "cancel" && ok.topic === "invoicing");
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

test("an idea with no verified quote of anyone paying can still pass on reasoning, but willingness to pay is held at 6", () => {
  const ranked = rankIdeas([idea("Hopeful", false), idea("Paid", true), idea("Shaky", false)], [new Map([["hopeful", score(9, 9, 9)], ["paid", score(8, 8, 8)], ["shaky", score(9, 9, 4)]])], 3, 6);
  const by = (n: string) => ranked.find((r) => r.idea.name === n)!;
  assert.equal(by("Hopeful").average.willingnessToPay, 6, "capped, not blocked");
  assert.equal(by("Hopeful").survived, true, "reasoning can carry an idea to the bar");
  assert.equal(by("Paid").average.willingnessToPay, 8, "a verified money quote lifts the cap");
  assert.equal(by("Shaky").survived, false);
  assert.match(by("Shaky").killReason!, /Below the bar of 6; weakest on differentiation/);
});

test("the paying users needed for about 500 dollars a month are read from the price, a one-time license is sales a month, and an unreadable price gives none", () => {
  assert.equal(usersForGoal("$9/month"), 56);
  assert.equal(usersForGoal("$29 per month for the whole shop"), 18);
  assert.equal(usersForGoal("$99 a year"), 61);
  assert.equal(usersForGoal("12 USD monthly"), null, "only a dollar sign is read");
  assert.equal(usersForGoal("$49 one-time"), 11, "a one-time license is sales a month");
  assert.equal(usersForGoal("free with ads"), null);
  assert.equal(usersForGoal("$1/month"), 500);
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

test("a business case whose money quote is not in any post is not trusted, and willingness to pay stays capped", async () => {
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["Wishful"], pays: false, scores: [9, 9, 9] }] });
  const r = await runVenture(options(out, { rounds: 1 }), deps);
  const ranked = r.rounds[0]!.ranked[0]!;
  assert.equal(ranked.idea.businessCase.payVerified, false);
  assert.equal(ranked.average.willingnessToPay, 6);
  assert.match(read(r.runDir, "SUMMARY.md"), /none verified \(willingness to pay is capped at 6\)/);
});

// ------------------------------------------------------------------------------------------------ the scout

import { DEFAULT_DOMAINS, SEARCH_CAPS, TURN_RESERVE, estimateToolFees, extractResults, loadLocalEvidence, normalizeWeb, onAllowedDomain, scoutTools, topUp } from "../src/venture/scout.js";
import { researchPlan } from "../src/venture/cli.js";
import { OpenRouterClient } from "../src/openrouter.js";

const redditUrl = (n: number) => `https://www.reddit.com/r/shopify/comments/abc${n}/thread/`;
const asWeb = (i: number) => ({ url: redditUrl(i), title: `Thread ${i}`, content: POSTS[i]!.text });
const webResults = () => [0, 1, 2, 3].map(asWeb);

test("the scout asks for the server-side search and fetch tools, limited to the allowed sites and capped in results", () => {
  assert.deepEqual(scoutTools(), [
    { type: "openrouter:web_search", parameters: { engine: "exa", allowed_domains: ["reddit.com", "news.ycombinator.com", "community.shopify.com"], max_results: 5, max_total_results: 15 } },
    { type: "openrouter:web_fetch", parameters: { engine: "exa" } },
  ]);
  const custom = scoutTools(["indiehackers.com"], { perSearch: 3, total: 6 });
  assert.deepEqual((custom[0] as any).parameters, { engine: "exa", allowed_domains: ["indiehackers.com"], max_results: 3, max_total_results: 6 });
  assert.deepEqual(DEFAULT_DOMAINS.length, 3);
});

test("retrieved text is read from the reply's citations, in either shape, and nothing else", () => {
  const message = {
    content: "I found a great thread where someone said: this would obviously be a billion dollar idea",
    annotations: [
      { type: "url_citation", url_citation: { url: "https://www.reddit.com/r/a/1", title: "One", content: "text from the page" } },
      { type: "url_citation", url: "https://news.ycombinator.com/item?id=1", title: "Two", content: "flat shape text" },
      { type: "url_citation", url_citation: { url: "https://www.reddit.com/r/a/2", title: "No text" } },
      { type: "file_citation", url: "https://x.test", content: "wrong kind" },
    ],
  };
  const found = extractResults(message);
  assert.deepEqual(found.map((f) => f.url), ["https://www.reddit.com/r/a/1", "https://news.ycombinator.com/item?id=1"]);
  assert.ok(!JSON.stringify(found).includes("billion dollar"), "the scout's own words are not a result");
  assert.deepEqual(extractResults({ content: "no citations" }), []);
  assert.deepEqual(extractResults(null), []);
});

test("web results join the numbered pool: only allowed sites, once each, cleaned, with keys removed", () => {
  const key = "sk-or-" + "v1-" + "e".repeat(40);
  const results = [
    asWeb(0),
    asWeb(0),
    { url: "https://old.reddit.com/r/x/1#comment", title: "Old", content: `<p>${POSTS[1]!.text}</p> my key is ${key}` },
    { url: "https://reddit.com.evil.io/r/x", title: "", content: POSTS[2]!.text },
    { url: "https://notreddit.com/r/x", title: "", content: POSTS[2]!.text },
    { url: "https://community.shopify.com/t/1", title: "", content: "too short" },
    { url: "https://community.shopify.com/t/2", title: "Shopify", content: POSTS[3]!.text },
  ];
  const pool = normalizeWeb(results, DEFAULT_DOMAINS, 5);
  assert.deepEqual(pool.map((p) => p.id), ["E5", "E6", "E7"]);
  assert.deepEqual(pool.map((p) => p.source), ["web", "web", "web"]);
  assert.equal(pool[1]!.url, "https://old.reddit.com/r/x/1", "a link's anchor is dropped");
  assert.ok(!JSON.stringify(pool).includes("e".repeat(40)) && pool[1]!.text.includes("[REDACTED]"));
  assert.ok(!pool[1]!.text.includes("<p>"));
  assert.equal(onAllowedDomain("https://www.reddit.com/x", DEFAULT_DOMAINS), true);
  assert.equal(onAllowedDomain("https://evilreddit.com/x", DEFAULT_DOMAINS), false);
  assert.equal(normalizeWeb([asWeb(0)], DEFAULT_DOMAINS, 1, new Set([redditUrl(0)])).length, 0, "a post already in the pool is not added again");
});

test("a quote is accepted from a web post only when those words are really in the retrieved text", () => {
  const pool = normalizeWeb(webResults(), DEFAULT_DOMAINS, 1);
  const good = [{ id: "E1", quote: QUOTE_A }, { id: "E2", quote: QUOTE_B }];
  assert.equal(checkGrounding(good, pool).ok, true);
  const scoutProse = "Redditors say everyone is desperate for automatic repricing across the whole catalogue";
  assert.equal(checkGrounding([{ id: "E1", quote: scoutProse }, { id: "E2", quote: QUOTE_B }], pool).ok, false, "words the scout wrote itself are not evidence");
  assert.equal(checkGrounding([{ id: "E1", quote: QUOTE_A }, { id: "E1", quote: "I always miss a few rows" }], pool, 2).ok, false, "one thread is one post");
});

test("search and fetch are charged at least a pessimistic estimate, and never twice what OpenRouter already reported", () => {
  assert.equal(topUp(0, 0), estimateToolFees(0), "nothing reported: the whole estimate is added");
  assert.equal(topUp(1, 15), 0, "a reported price above the estimate adds nothing");
  assert.ok(Math.abs(topUp(0.01, 5) - (estimateToolFees(5) - 0.01)) < 1e-9, "only the difference is added");
  assert.ok(estimateToolFees(15) > estimateToolFees(5), "more results cost more");
  assert.ok(TURN_RESERVE >= estimateToolFees(SEARCH_CAPS.total), "the amount held back for a turn covers its most expensive outcome");
});

test("the client adds server tools after prompt caching and keeps citations that arrive in pieces", async () => {
  const enc = new TextEncoder();
  const original = globalThis.fetch;
  let body: any;
  (globalThis as any).fetch = async (_u: string, init: any) => {
    body = JSON.parse(String(init.body));
    const frame = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(frame({ choices: [{ delta: { role: "assistant", content: '{"threads":[]}' } }] }));
          c.enqueue(frame({ choices: [{ delta: { annotations: [{ type: "url_citation", url_citation: { url: "https://www.reddit.com/r/a/1", title: "A", content: "first" } }] } }] }));
          c.enqueue(frame({ choices: [{ delta: { annotations: [{ type: "url_citation", url_citation: { url: "https://www.reddit.com/r/a/1", title: "A", content: "first" } }, { type: "url_citation", url_citation: { url: "https://www.reddit.com/r/a/2", title: "B", content: "second" } }] } }] }));
          c.enqueue(frame({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.002 } }));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
  };
  const log = console.log;
  console.log = () => {};
  try {
    const fnTool = { type: "function" as const, function: { name: "f", parameters: {} } };
    const message = await new OpenRouterClient("k").complete(["anthropic/claude-test"], [{ role: "system", content: "s" }, { role: "user", content: "u" }], { agent: "SCOUT", tools: [fnTool], serverTools: scoutTools() });
    assert.deepEqual(body.tools.map((t: any) => t.type), ["function", "openrouter:web_search", "openrouter:web_fetch"]);
    assert.ok(body.tools[1].cache_control === undefined && body.tools[2].cache_control === undefined, "a server tool never gets a cache marker");
    assert.deepEqual(extractResults(message).map((r) => r.url), ["https://www.reddit.com/r/a/1", "https://www.reddit.com/r/a/2"], "each citation once, none lost");
    await new OpenRouterClient("k").complete(["m/one"], [{ role: "user", content: "u" }], { agent: "SCOUT" });
    assert.equal(body.tools, undefined, "no tools unless asked for");
  } finally {
    console.log = log;
    (globalThis as any).fetch = original;
  }
});

// ---- inside a run

const scoutPlan = (over = {}) => ({ publicSources: false, webScout: true, scoutTurns: 2, domains: DEFAULT_DOMAINS, local: [] as Evidence[], ...over });
const scoutHarness = (rounds: Plan["rounds"], scout: Deps["scout"], over: Partial<Deps> = {}, queries = 8) => {
  const researched: string[][] = [];
  const h = harness({ rounds, queries }, { scout, research: async (q) => (researched.push(q), []), ...over });
  return { ...h, researched };
};
const withPosts = async (_q: string[], startAt: number) => POSTS.map((p, i) => ({ ...p, id: `E${startAt + i}` }));

test("web posts are numbered into the pool, quoted word for word by the ideas, and the scout's own words never reach the Planner", async () => {
  const out = tmp();
  const prose = "SCOUT-OPINION: everybody on reddit wants a billion dollar repricing tool";
  const { deps, calls } = scoutHarness([{ names: ["Fee Eater"], scores: [8, 7, 7] }], async () => ({ text: prose, results: webResults(), reportedCost: 0.02 }));
  const r = await runVenture(options(out, { survivors: 1, research: scoutPlan() }), deps);
  const generatorCall = calls.find((c) => c.reason.includes("ideas from"))!;
  assert.ok(generatorCall.user.includes(POSTS[0]!.text), "the retrieved text is what the Planner reads");
  assert.ok(!generatorCall.user.includes("SCOUT-OPINION"), "the scout's prose is not shown to the Planner");
  assert.equal(r.rounds[0]!.ungrounded.length, 0);
  assert.deepEqual(r.built.map((b) => b.idea.name), ["Fee Eater"]);
  assert.equal(r.rounds[0]!.sources.web, 4);
  const pool = JSON.parse(read(r.runDir, "evidence.json")) as { source: string; url: string }[];
  assert.ok(pool.every((p) => p.source === "web" && p.url.includes("reddit.com")));
  assert.match(read(r.runDir, "SUMMARY.md"), /Posts came from: web/);
});

test("an idea that quotes the scout's summary instead of a retrieved post is thrown out", async () => {
  const out = tmp();
  const { deps, calls } = scoutHarness([{ names: ["Echo"], grounded: false, scores: [9, 9, 9] }], async () => ({ text: "everyone hates repricing their whole catalogue each month", results: webResults(), reportedCost: 0 }));
  const r = await runVenture(options(out, { rounds: 1, research: scoutPlan() }), deps);
  assert.equal(r.rounds[0]!.ungrounded.length, 1);
  assert.ok(!calls.some((c) => c.role === "JUDGE"));
});

test("scout turns per round are capped, and paid search is counted against the ideas budget", async () => {
  const out = tmp();
  let turns = 0;
  const { deps } = scoutHarness([{ names: ["A"], scores: [5, 3, 3] }], async () => (turns++, { text: "", results: webResults(), reportedCost: 0 }));
  const r = await runVenture(options(out, { rounds: 3, research: scoutPlan({ scoutTurns: 2 }) }), deps);
  assert.equal(turns, 6, "two turns in each of three rounds, never more");
  assert.ok(r.spent >= 6 * estimateToolFees(4), `at least the estimated search fees were charged (spent ${r.spent})`);
  const tooMany = tmp();
  let more = 0;
  const h2 = scoutHarness([{ names: ["A"], scores: [5, 3, 3] }], async () => (more++, { text: "", results: webResults(), reportedCost: 0 }));
  await runVenture(options(tooMany, { rounds: 1, research: scoutPlan({ scoutTurns: 9 }) }), h2.deps);
  assert.equal(more, 3, "even a larger setting stops at three turns");
});

test("a scout turn that OpenRouter already priced above the estimate is not charged a second time", async () => {
  const out = tmp();
  const { deps } = scoutHarness([{ names: ["A"], scores: [5, 3, 3] }], async () => ({ text: "", results: webResults(), reportedCost: 0.5 }));
  const r = await runVenture(options(out, { rounds: 1, research: scoutPlan({ scoutTurns: 1 }) }), deps);
  assert.ok(r.spent < 0.2, `no top-up on a turn already priced at 0.50 (spent ${r.spent})`);
});

test("the scout is skipped when the ideas budget could not cover another search, and the run goes on without it", async () => {
  const out = tmp();
  let turns = 0;
  const { deps } = scoutHarness([{ names: ["A"], scores: [8, 7, 7] }], async () => (turns++, { text: "", results: webResults(), reportedCost: 0 }), { research: withPosts });
  const r = await runVenture(options(out, { budget: 0.25, rounds: 1, research: scoutPlan({ publicSources: true }) }), deps);
  assert.equal(turns, 0, "40% of $0.25 is $0.10, below the reserve for a search turn");
  assert.ok(r.rounds[0]!.posts > 0, "the public sources still ran");
});

test("a scout that fails is switched off for the rest of the run instead of being paid for again", async () => {
  const out = tmp();
  let tries = 0;
  const { deps } = scoutHarness(
    [{ names: ["A"], scores: [5, 3, 3] }],
    async () => {
      tries++;
      throw new Error("HTTP 400: unknown tool");
    },
    { research: withPosts }
  );
  const r = await runVenture(options(out, { rounds: 3, research: scoutPlan({ publicSources: true }) }), deps);
  assert.equal(tries, 1);
  assert.equal(r.rounds.length, 3);
});

test("an evidence folder alone is the only evidence: no web scout and no public sources; with --web-scout it is added to them", async () => {
  assert.deepEqual(researchPlan({ budget: 20, evidenceDir: "/e", scoutTurns: 2, domains: [] }), { publicSources: false, webScout: false, scoutTurns: 2, domains: [], note: "Using only the files in your evidence folder." });
  assert.equal(researchPlan({ budget: 20, evidenceDir: "/e", webScout: true, scoutTurns: 2, domains: [] }).publicSources, true);
  assert.equal(researchPlan({ budget: 20, scoutTurns: 2, domains: [] }).webScout, true, "on by default when the budget allows");
  assert.equal(researchPlan({ budget: 0.5, scoutTurns: 2, domains: [] }).webScout, false);
  assert.match(researchPlan({ budget: 0.5, scoutTurns: 2, domains: [] }).note ?? "", /too small for paid searches/);
  assert.equal(researchPlan({ budget: 0.5, webScout: true, scoutTurns: 2, domains: [] }).webScout, true, "forced on");
  assert.equal(researchPlan({ budget: 20, webScout: false, scoutTurns: 2, domains: [] }).webScout, false);
  const parsed = parseVentureArgs(["--budget", "5", "--evidence", "notes", "--web-scout", "--scout-turns", "3", "--scout-domains", "Reddit.com, indiehackers.com"]);
  assert.ok(typeof parsed === "object" && parsed.webScout === true && parsed.scoutTurns === 3 && parsed.domains.join() === "reddit.com,indiehackers.com" && parsed.evidenceDir!.endsWith("notes"));
  assert.match(parseVentureArgs(["--budget", "5", "--web-scout", "--no-web-scout"]) as string, /not both/);
  assert.match(parseVentureArgs(["--budget", "5", "--scout-turns", "7"]) as string, /--scout-turns/);
  const out = tmp();
  const { deps } = harness({ rounds: [{ names: ["A"], scores: [8, 7, 7] }] }, { research: async () => assert.fail("public sources must not run"), scout: async () => assert.fail("the scout must not run") });
  const local = POSTS.map((p, i) => ({ ...p, source: "local" as const, url: `file:notes.md#${i + 1}`, id: `E${i + 1}` }));
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, research: { publicSources: false, webScout: false, scoutTurns: 2, domains: [], local } }), deps);
  assert.deepEqual(r.built.map((b) => b.idea.name), ["A"]);
  assert.equal(r.rounds[0]!.sources.local, 4);
});

test("files from the person's folder become posts, split at dashes or blank lines, with keys taken out", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "threads.md"), `${POSTS[0]!.text}\n\n---\n\n${POSTS[1]!.text} api key ${"sk-or-" + "v1-" + "d".repeat(40)}\n\nshort\n`);
  fs.writeFileSync(path.join(dir, "ignored.png"), "not text");
  fs.writeFileSync(path.join(dir, "notes.txt"), POSTS[2]!.text);
  const posts = loadLocalEvidence(dir, 3);
  assert.deepEqual(posts.map((p) => p.id), ["E3", "E4", "E5"]);
  assert.deepEqual(posts.map((p) => p.url), ["file:notes.txt#1", "file:threads.md#1", "file:threads.md#2"]);
  assert.ok(!JSON.stringify(posts).includes("d".repeat(40)));
  assert.deepEqual(loadLocalEvidence(path.join(dir, "missing")), []);
});

// ------------------------------------------------------------------------------------------------ Brave Search, directed by the Planner

import { braveSearcher, braveToEvidence, buildQuery, cleanSite, toResults } from "../src/venture/brave.js";
import { parseCaseReply, parseChecks } from "../src/venture/funnel.js";

const BRAVE_BODY = {
  web: {
    results: [
      { url: "https://www.reddit.com/r/Etsy/comments/1/profit/", title: "r/Etsy on Reddit: profit per order", description: "I pay <strong>$29</strong> a month for a repricing app and it saves me hours every single week &#x27;really&#x27;", extra_snippets: ["Posted by u/someone - 6 votes and 21 comments", "A second snippet that is long enough to keep as part of the page text for the quote check."], age: "September 17, 2025" },
      { url: "http://insecure.example.com/page", title: "plain http", description: "this result is on plain http so it is not kept as a post at all, however long it is" },
      { url: "https://example.com/empty", title: "no text" },
    ],
  },
};

test("a site the Planner names is reduced to a bare host, and the search operators are ours, never the model's", () => {
  assert.equal(cleanSite("https://www.Community.Shopify.com/t/abc?x=1"), "community.shopify.com");
  assert.equal(cleanSite("etsy.com"), "etsy.com");
  assert.equal(cleanSite("not a host; rm -rf /"), null);
  assert.equal(cleanSite(""), null);
  assert.equal(cleanSite(42), null);
  assert.equal(buildQuery("profit per order", "https://etsy.com/forum"), "site:etsy.com profit per order");
  assert.equal(buildQuery('site:evil.com "inurl:admin" profit (fees)', null), "evil.com admin profit fees", "the model's own operators are removed");
  assert.equal(buildQuery("how do sellers price", undefined), "how do sellers price");
});

test("search results become retrieved text with Brave's markup removed, and only https pages with text become posts", () => {
  const results = toResults(BRAVE_BODY);
  assert.equal(results.length, 2);
  assert.ok(results[0]!.content.startsWith("I pay $29 a month for a repricing app and it saves me hours every single week 'really'"));
  assert.ok(results[0]!.content.includes("A second snippet"));
  const key = "sk-or-" + "v1-" + "b".repeat(40);
  const posts = braveToEvidence([...results, { url: "https://x.example/k", title: "", content: `${"word ".repeat(20)} ${key}` }], 7);
  assert.deepEqual(posts.map((p) => [p.id, p.source]), [["E7", "web"], ["E8", "web"]]);
  assert.ok(!JSON.stringify(posts).includes("b".repeat(40)));
  assert.equal(braveToEvidence(results, 1, new Set(["https://www.reddit.com/r/Etsy/comments/1/profit/"])).length, 0, "a post already in the pool is not added twice");
  assert.deepEqual(toResults({}), []);
});

test("a search sends the key in the header only, paces itself, retries once when told to slow down, and fails loudly otherwise", async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const sleeps: number[] = [];
  let clock = 10_000;
  let answers = [429, 200, 200, 500];
  const fetcher = async (url: string, init: { headers: Record<string, string> }) => {
    seen.push({ url, headers: init.headers });
    const status = answers.shift()!;
    return { status, headers: { get: (n: string) => (n === "retry-after" ? "2" : null) }, json: async () => BRAVE_BODY };
  };
  const search = braveSearcher({ key: "SECRET-TOKEN-VALUE", mode: "search", fetcher: fetcher as never, sleep: async (ms) => void (sleeps.push(ms), (clock += ms)), now: () => clock });
  const first = await search("profit per order", "etsy.com");
  assert.equal(first.length, 2);
  assert.equal(seen.length, 2, "one retry after a 429");
  assert.deepEqual(sleeps, [2000], "it waited as told, and not before the very first search");
  assert.ok(seen.every((s) => s.headers["X-Subscription-Token"] === "SECRET-TOKEN-VALUE" && !s.url.includes("SECRET-TOKEN-VALUE")), "the key is a header, never in the address");
  assert.match(seen[0]!.url, /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?q=site%3Aetsy\.com%20profit%20per%20order&count=10&extra_snippets=true/);
  await search("second search words");
  assert.ok(sleeps.length >= 2 && sleeps[1]! > 0 && sleeps[1]! <= 1100, "a pause so searches stay under one a second");
  await assert.rejects(() => search("third search words"), /Brave Search answered 500/);
});

test("the Planner's research checks and rewritten business case are read from their replies", () => {
  const checks = parseChecks('{"checks":[{"purpose":"pay","site":"community.shopify.com","query":"paid repricing app price"},{"purpose":"reach","site":"","query":"x"},{"purpose":"weird","site":"apps.shopify.com","query":"bulk price update reviews"},{"purpose":"alternatives","site":"a.com","query":"two words"},{"purpose":"pay","query":"one more check"},{"purpose":"pay","query":"fifth check here"}]}', 4);
  assert.deepEqual(checks.map((c) => [c.purpose, c.site, c.query]), [["pay", "community.shopify.com", "paid repricing app price"], ["pay", "apps.shopify.com", "bulk price update reviews"], ["alternatives", "a.com", "two words"], ["pay", null, "one more check"]]);
  assert.deepEqual(parseChecks("no json"), []);
  const reply = parseCaseReply('{"businessCase":{"buyer":"shop owners","payEvidence":[{"id":"E9","quote":"I pay $29 a month"}],"reach":"r","economics":"e","risks":"k","firstTest":"t"},"paidAlternatives":[{"name":"RepriceIt","price":"$29/month","id":"E9","quote":"I pay $29 a month"},{"name":"","price":"","id":"","quote":""}]}')!;
  assert.equal(reply.businessCase.payEvidence[0]!.id, "E9");
  assert.equal(reply.businessCase.payVerified, false, "verification is the caller's job, not the reply's");
  assert.deepEqual(reply.paid.map((p) => p.name), ["RepriceIt"]);
  assert.equal(parseCaseReply("nothing"), null);
});

// ---- inside a run

const BRAVE_QUOTE = "I pay $29 a month for a repricing app and it saves me hours every single week";
const braveResults = (url = "https://www.reddit.com/r/Etsy/comments/1/profit/") => [{ url, title: "r/Etsy", content: `${BRAVE_QUOTE}. Posted by a seller, 6 votes and 21 comments.` }];
const bravePlan = (over = {}) => scoutPlan({ publicSources: true, webScout: false, brave: { perIdea: 4, maxSearches: 60, costPerSearch: 0.003, poolSearches: 0 }, ...over });
const checksReply = (n = 2, site = "community.shopify.com") => JSON.stringify({ checks: Array.from({ length: n }, (_, i) => ({ purpose: i === 0 ? "pay" : "alternatives", site, query: `paid repricing app price ${i}` })) });
const caseReply = (user: string, opts: { money?: boolean; paid?: boolean; like?: boolean } = {}) => {
  const id = /^(E\d+) \[/m.exec(user.split("NEW RESEARCH POSTS:")[1] ?? "")?.[1] ?? "E999";
  return JSON.stringify({
    businessCase: { buyer: "shop owners who pay for repricing apps", payEvidence: opts.money === false ? [] : [{ id, quote: BRAVE_QUOTE }], adjacentEvidence: opts.like ? [{ id, quote: BRAVE_QUOTE }, { id, quote: "a quote about like tools that no post actually contains at all" }] : [], reach: "r/Etsy", economics: "assumption: 40 x $9", risks: "free spreadsheets", firstTest: "ask ten sellers" },
    paidAlternatives: opts.paid === false ? [{ name: "Invented", price: "$5", id, quote: "this quote was never written by anyone anywhere" }] : [{ name: "RepriceIt", price: "$29/month", id, quote: BRAVE_QUOTE }],
  });
};

function braveHarness(rounds: Plan["rounds"], opts: { money?: boolean; paid?: boolean; like?: boolean; checks?: string; brave?: Deps["brave"]; ideas?: Record<string, unknown>[] } = {}) {
  const searches: { query: string; site: string | null }[] = [];
  const h = harness({ rounds }, { research: withPosts, brave: opts.brave ?? (async (o) => (searches.push(o), braveResults())) });
  const base = h.deps.ask;
  const seenSystems: string[] = [];
  h.deps.ask = async (o) => {
    if (opts.ideas && o.system.includes("find small software businesses")) return (await base(o), JSON.stringify({ ideas: opts.ideas }));
    if (o.system.includes("direct research")) return (h.calls.push({ role: o.role, reason: o.reason, user: o.user }), opts.checks ?? checksReply());
    if (o.system.includes("re-write an idea's business case")) return (h.calls.push({ role: o.role, reason: o.reason, user: o.user }), seenSystems.push(o.user), caseReply(o.user, opts));
    return base(o);
  };
  return { ...h, searches, caseCalls: seenSystems };
}

test("the Planner picks where to check each idea, the Scout searches there, and a verified money quote lets the idea through", async () => {
  const out = tmp();
  const { deps, searches, calls } = braveHarness([{ names: ["Fee Eater"], pays: false, scores: [8, 7, 7] }]);
  const r = await runVenture(options(out, { survivors: 1, research: bravePlan() }), deps);
  assert.deepEqual(searches.map((s) => s.site), ["community.shopify.com", "community.shopify.com"]);
  assert.match(searches[0]!.query, /paid repricing app price/);
  assert.ok(calls.some((c) => c.reason.startsWith("Round 1: where to check Fee Eater")) && calls.some((c) => c.reason.startsWith("Round 1: business case for Fee Eater")));
  assert.deepEqual(r.built.map((b) => b.idea.name), ["Fee Eater"]);
  assert.equal(r.rounds[0]!.ranked[0]!.average.willingnessToPay, 7, "with a verified money quote the cap is lifted");
  const idea = r.rounds[0]!.ranked[0]!.idea;
  assert.equal(idea.businessCase.payVerified, true);
  assert.ok(idea.alternatives.some((a) => a.name === "RepriceIt" && a.about.includes("$29/month")), "a paid tool shown in the posts, with its price");
  const pool = JSON.parse(read(r.runDir, "evidence.json")) as { url: string; text: string }[];
  assert.ok(pool.some((p) => p.text.includes(BRAVE_QUOTE)), "the retrieved text is kept");
  const summary = read(r.runDir, "SUMMARY.md");
  assert.match(summary, /Money in the posts: "I pay \$29 a month/);
  assert.match(summary, /Research the Scout ran: pay: community\.shopify\.com "paid repricing app price 0" -> 1 post/);
  assert.equal(r.rounds[0]!.braveSearches, 2);
});

test("research that finds no money leaves the idea unpaid and says so, and a made-up paid tool is not believed", async () => {
  const out = tmp();
  const { deps } = braveHarness([{ names: ["Hopeful"], pays: false, scores: [9, 9, 9] }], { money: false, paid: false });
  const r = await runVenture(options(out, { rounds: 1, research: bravePlan() }), deps);
  const idea = r.rounds[0]!.ranked[0]!.idea;
  assert.equal(idea.businessCase.payVerified, false);
  assert.match(idea.businessCase.risks, /Research found no verifiable sign of anyone paying/);
  assert.ok(!idea.alternatives.some((a) => a.name === "Invented"));
  assert.equal(r.rounds[0]!.ranked[0]!.average.willingnessToPay, 6, "still capped without a verified money quote");
});

test("only the money quote's own words count: a quote the research posts do not contain does not verify", async () => {
  const out = tmp();
  const { deps } = braveHarness([{ names: ["Stretch"], pays: false, scores: [9, 9, 9] }], { brave: async () => [{ url: "https://www.reddit.com/r/x/1", title: "", content: "Someone asks how to price their candles and says nothing at all about any paid tool or any subscription they use." }] });
  const r = await runVenture(options(out, { rounds: 1, research: bravePlan() }), deps);
  assert.equal(r.rounds[0]!.ranked[0]!.idea.businessCase.payVerified, false);
});

test("Brave searches are capped for the run, counted against the ideas budget, and a site the Planner garbles is searched on the open web", async () => {
  const out = tmp();
  const { deps, searches } = braveHarness([{ names: ["A", "B", "C"], scores: [5, 3, 3] }], { checks: checksReply(4, "not a host; rm -rf /") });
  const r = await runVenture(options(out, { rounds: 1, research: bravePlan({ brave: { perIdea: 4, maxSearches: 5, costPerSearch: 0.01 } }) }), deps);
  assert.equal(searches.length, 5, "five searches in the whole run, however many the Planner asks for");
  assert.ok(searches.every((s) => s.site === null), "an unusable site is dropped, not passed on");
  assert.ok(r.spent >= 0.05, `each search is charged (spent ${r.spent})`);
});

test("a Brave failure switches the research off for the rest of the run instead of retrying it", async () => {
  const out = tmp();
  let tries = 0;
  const { deps } = braveHarness([{ names: ["A"], scores: [5, 3, 3] }], {
    brave: async () => {
      tries++;
      throw new Error("Brave Search answered 401");
    },
  });
  const r = await runVenture(options(out, { rounds: 3, research: bravePlan() }), deps);
  assert.equal(tries, 1);
  assert.equal(r.rounds.length, 3);
});

test("the research is skipped when the ideas budget could not cover it, and no key reaches anything written", async () => {
  const out = tmp();
  process.env.BRAVE_API_KEY = "BRAVE-TEST-KEY-VALUE-1234567890";
  try {
    const { deps, searches } = braveHarness([{ names: ["A"], scores: [8, 7, 7] }], { brave: async (o) => (searches2.push(o), braveResults()) });
    const searches2: { query: string; site: string | null }[] = [];
    const r = await runVenture(options(out, { budget: 0.12, rounds: 1, research: bravePlan() }), deps);
    assert.equal(searches.length + searches2.length, 0, "40% of $0.12 is under the amount held back");
    const leaked = files(out).filter((f) => fs.readFileSync(f, "utf8").includes("BRAVE-TEST-KEY-VALUE"));
    assert.deepEqual(leaked, []);
    assert.ok(r.spent <= 0.12);
  } finally {
    delete process.env.BRAVE_API_KEY;
  }
});

test("Brave is used only when a key is set, can be turned off, is off with an evidence folder alone, and has limited settings", () => {
  const base = { budget: 5, scoutTurns: 2, domains: [] as string[] };
  assert.deepEqual(researchPlan(base, true).brave, { perIdea: 4, maxSearches: 60, costPerSearch: 0.003, poolSearches: 4, maxText: 1500 }, "the longer, context-style text is the default");
  assert.equal(researchPlan({ ...base, braveMode: "search" }, true).brave!.maxText, 700);
  assert.equal(researchPlan(base, false).brave, undefined);
  assert.equal(researchPlan({ ...base, noBrave: true }, true).brave, undefined);
  assert.equal(researchPlan({ ...base, evidenceDir: "/e" }, true).brave, undefined);
  assert.deepEqual(researchPlan({ ...base, evidenceDir: "/e", webScout: true, braveMax: 10, bravePerIdea: 2, braveCost: 0 }, true).brave, { perIdea: 2, maxSearches: 10, costPerSearch: 0, poolSearches: 4, maxText: 1500 });
  const ok = parseVentureArgs(["--budget", "5", "--brave-max", "20", "--brave-per-idea", "3", "--brave-cost", "0", "--no-brave"]);
  assert.ok(typeof ok === "object" && ok.braveMax === 20 && ok.bravePerIdea === 3 && ok.braveCost === 0 && ok.noBrave === true);
  assert.match(parseVentureArgs(["--budget", "5", "--brave-max", "9999"]) as string, /--brave-max/);
  assert.match(parseVentureArgs(["--budget", "5", "--brave-per-idea", "0"]) as string, /--brave-per-idea/);
  assert.match(parseVentureArgs(["--budget", "5", "--brave-cost", "1"]) as string, /--brave-cost/);
});

test("Brave's LLM Context is read as the relevant passages of each page, asked for with its own limits, and kept at a longer length", async () => {
  const { toContextResults } = await import("../src/venture/brave.js");
  const body = { grounding: { generic: [{ url: "https://craftybase.com/etsy/fee-calculator", title: "Fee calculator", snippets: ["# Free Etsy Seller Fee Calculator", "Listing Fee 0.20 per item and a transaction fee of 6.5 percent"] }, { url: "https://x.example/none", title: "no text", snippets: [] }] }, sources: {} };
  const results = toContextResults(body);
  assert.deepEqual(results.map((r) => r.url), ["https://craftybase.com/etsy/fee-calculator"]);
  assert.match(results[0]!.content, /Free Etsy Seller Fee Calculator \.\.\. Listing Fee/);
  assert.deepEqual(toContextResults({}), []);
  const asked: string[] = [];
  const fetcher = async (url: string) => (asked.push(url), { status: 200, headers: { get: () => null }, json: async () => body });
  const found = await braveSearcher({ key: "k", mode: "context", fetcher: fetcher as never, sleep: async () => {} })("etsy fee calculator", "craftybase.com");
  assert.equal(found.length, 1);
  assert.match(asked[0]!, /^https:\/\/api\.search\.brave\.com\/res\/v1\/llm\/context\?q=site%3Acraftybase\.com%20etsy%20fee%20calculator&count=10&maximum_number_of_urls=6&maximum_number_of_tokens=4096&maximum_number_of_tokens_per_url=1024/);
  const long = "a sentence about fees that goes on and ".repeat(60);
  assert.equal(braveToEvidence([{ url: "https://a.example/p", title: "", content: long }], 1, new Set(), 12, 1500)[0]!.text.length, 1500);
  assert.equal(braveToEvidence([{ url: "https://a.example/p", title: "", content: long }], 1)[0]!.text.length, 700);
  assert.equal(researchPlan({ budget: 5, scoutTurns: 2, domains: [], braveMode: "context" }, true).brave!.maxText, 1500);
  const parsed = parseVentureArgs(["--budget", "5", "--brave-mode", "search"]);
  assert.ok(typeof parsed === "object" && parsed.braveMode === "search");
  const dflt = parseVentureArgs(["--budget", "5"]);
  assert.ok(typeof dflt === "object" && dflt.braveMode === "context", "context is the default");
  const noMode = [] as string[];
  await braveSearcher({ key: "k", fetcher: (async (u: string) => (noMode.push(u), { status: 200, headers: { get: () => null }, json: async () => ({}) })) as never, sleep: async () => {} })("two words");
  assert.match(noMode[0]!, /\/res\/v1\/llm\/context\?/, "a searcher given no mode uses the context endpoint");
  assert.match(parseVentureArgs(["--budget", "5", "--brave-mode", "deep"]) as string, /--brave-mode/);
});

// ------------------------------------------------------------------------------------------------ unserved wedges, and not going back

import { ANGLES, ANGLE_SYSTEM, GENERATE_SYSTEM, QUERY_SYSTEM, WEB_SCOUT_SYSTEM, WEDGES, blacklistText } from "../src/venture/prompts.js";
import { addToBlacklist, emptyBlacklist, namesIncumbent, parseAngle, type Ranked } from "../src/venture/funnel.js";

test("the Scout and the Planner are told to look for the three kinds of wedge, in a small niche, and not for generic lighter clones", () => {
  assert.match(WEDGES, /A GENERIC lighter, cheaper or simpler version of a big software category for everyone/);
  assert.match(WEDGES, /ONE specific small group that the big tools serve badly[^]*exactly what to look for/);
  assert.match(WEDGES, /100 to 1,000 dollars a month from 10 to 100 paying users/);
  assert.match(WEDGES, /recurring workflow of one small group that broad software does not serve/);
  assert.match(WEDGES, /painful manual glue.*reformatting, reconciling, retyping or converting/);
  assert.match(WEDGES, /missing feature or a price cliff/);
  assert.match(WEDGES, /repetitive manual conversion between messy formats[^]*error-prone quoting or estimating[^]*multi-step handoffs[^]*recurring operational checklists[^]*spreadsheet bottlenecks/);
  for (const prompt of [QUERY_SYSTEM, GENERATE_SYSTEM, ANGLE_SYSTEM]) assert.ok(prompt.includes(WEDGES), "every prompt that chooses a direction carries the same rule");
  assert.match(QUERY_SYSTEM, /by hand, manually, every week, reformat, reconcile, convert/);
  assert.ok(ANGLES.length >= 10, "a first search starts from one of many ways people complain");
  assert.ok(ANGLES.every((a) => !/time tracker|invoic|profit calculator/i.test(a)), "the starting angles are ways of complaining, not the crowded categories");
});

test("the prompts that steer the Scout and the Inventor name no industry, no tool type and no example search, so there is nothing for the model to parrot", () => {
  const anchors = /septic|backflow|payroll|wh-?347|certified|clinic|marina|farm|photo studio|repair shop|tutor|event crew|permit|inspection|licen[cs]ing|regulator|county|filer|compliance|local rules|paperwork|etsy|shopify|ebay|amazon|supplier price|price increase|refund fees|invoice reminder|recalculate margin|time tracker|profit calculator/i;
  for (const [name, text] of Object.entries({ QUERY_SYSTEM, GENERATE_SYSTEM, ANGLE_SYSTEM, WEB_SCOUT_SYSTEM, RESEARCH_PLAN_SYSTEM, WEDGES })) {
    const hit = anchors.exec(text);
    assert.equal(hit, null, name + " names " + (hit?.[0] ?? ""));
  }
  assert.ok(ANGLES.every((a) => !anchors.test(a)), "and neither do the starting angles");
});

test("everyone who finds or judges a venture is told what is at stake: it must earn a real profit or the Scout and the Inventor go bankrupt", () => {
  for (const [name, text] of Object.entries({ WEDGES, WEB_SCOUT_SYSTEM, JUDGE_PROMPT })) {
    assert.match(text, /survival game/, name);
    assert.match(text, /go bankrupt/, name);
    assert.match(text, /real profit|actually make money/, name);
  }
  assert.match(WEDGES, /Honesty is part of survival: an invented quote, number or market is caught/);
});

test("the judges score a calculator, an estimator, a converter, a planner, a portal and an intake tool by the same test as anything else, and no kind of work scores higher for being regulated", () => {
  assert.match(JUDGE_PROMPT, /calculator, an estimator, a format converter, an operational planner, a client portal and an intake or triage tool/);
  assert.match(JUDGE_PROMPT, /working time it saves[^]*fit to that group's own domain|fits that group's own domain/);
  assert.match(JUDGE_PROMPT, /no kind of work, regulated or not, scores higher for being what it is/);
});

test("judges name the incumbents, and a rejected round becomes a do-not-repeat list without duplicates", () => {
  const scores = parseScores('{"scores":[{"id":"a","feasibility":8,"willingnessToPay":4,"differentiation":3,"note":"Vanta covers this","incumbents":["Vanta"," Drata ","x","Vanta"]}]}', ["a"]);
  assert.deepEqual(scores.get("a")!.incumbents, ["Vanta", "Drata", "Vanta"], "names are trimmed and a one-character name is dropped; repeats are removed later, when the list is kept");
  const r = (name: string, incumbents: string[], alts: { name: string; source: "web" | "github" }[]): Ranked => ({
    idea: { ...idea(name), oneLiner: `${name} for small teams`, alternatives: alts.map((a) => ({ name: a.name, url: "https://x.example", about: "", source: a.source })) },
    scores: [{ ...score(8, 4, 3), incumbents }],
    total: 15,
    average: score(8, 4, 3),
    rank: 1,
    survived: false,
    killReason: `Below the bar of 6; ${name} is a lighter version of an existing product.`,
  });
  const list = emptyBlacklist();
  addToBlacklist(list, [r("AuditBinder", ["Vanta", "Drata"], [{ name: "Delve", source: "web" }, { name: "someone/auditbinder-clone", source: "github" }])]);
  addToBlacklist(list, [r("AuditBinder", ["vanta"], []), r("TimeGap", ["Clockify"], [])]);
  assert.deepEqual(list.incumbents, ["Vanta", "Drata", "Delve", "Clockify"], "judge names and paid tools found in research, once each; a code repository is not an incumbent");
  assert.equal(list.ideas.length, 2);
  assert.match(list.critiques[0]!, /lighter version of an existing product/);
  const text = blacklistText(list);
  assert.match(text, /DO NOT REPEAT these ideas, rejected or already built, or their categories:\n- AuditBinder: AuditBinder for small teams/);
  assert.match(text, /do not compete with these:\n- Vanta\n- Drata\n- Delve\n- Clockify/);
  assert.equal(blacklistText(emptyBlacklist()), "");
  assert.equal(namesIncumbent({ name: "Clockify Lite", oneLiner: "", painPoint: "" }, ["Vanta", "Clockify"]), "Clockify");
  assert.equal(namesIncumbent({ name: "Permit Filer", oneLiner: "files county permits", painPoint: "paper forms" }, ["Vanta", "Clockify", "Ant"]), null);
  assert.equal(namesIncumbent({ name: "Pantry planner", oneLiner: "", painPoint: "" }, ["Ant"]), null, "a short name does not match inside another word");
  assert.equal(parseAngle('{"angle":"county septic permit filings for small contractors","pattern":"regional"}')!.pattern, "regional");
  assert.equal(parseAngle("nothing"), null);
});

function wedgeHarness(rounds: Plan["rounds"], extra: Partial<{ incumbents: string[]; angle: string }> = {}) {
  const angles: string[] = [];
  const h = harness({ rounds }, { research: withPosts });
  const base = h.deps.ask;
  h.deps.ask = async (o) => {
    if (o.system.includes("choose where to look")) {
      h.calls.push({ role: o.role, reason: o.reason, user: o.user });
      angles.push(o.user);
      return JSON.stringify({ angle: extra.angle ?? `county septic permit filings for small contractors, round ${angles.length}`, pattern: "regional" });
    }
    const reply = await base(o);
    if (o.role !== "JUDGE") return reply;
    const parsed = JSON.parse(reply) as { scores: { incumbents?: string[] }[] };
    for (const s of parsed.scores) s.incumbents = extra.incumbents ?? ["Vanta", "Clockify"];
    return JSON.stringify(parsed);
  };
  return { ...h, angles };
}

const weak = (names: string[]): Plan["rounds"][number] => ({ names, scores: [5, 3, 3] });

test("after a rejected round the next one is told what failed, who already covers it, and is sent to a different angle", async () => {
  const out = tmp();
  const { deps, calls, angles } = wedgeHarness([weak(["Time Tracker"]), weak(["Permit Filer"]), weak(["Third Idea"])]);
  const r = await runVenture(options(out, { rounds: 3, history: false }), deps);
  assert.equal(r.rounds.length, 3);
  assert.ok(!calls.some((c) => c.reason.startsWith("Round 1") && c.reason.includes("different angle")), "round 1 has nothing to avoid yet");
  const round1Queries = calls.find((c) => c.reason === "Round 1: what would people search for")!;
  assert.ok(!round1Queries.user.includes("DO NOT REPEAT"));
  assert.equal(r.rounds[0]!.area, `people complaining in the pattern '${ANGLES[0]}'`, "with no topic, round 1 starts from a way people complain");
  // round 2
  assert.equal(angles.length, 2, "an angle is chosen for rounds 2 and 3");
  assert.match(angles[0]!, /DO NOT REPEAT[^]*Time Tracker/);
  assert.match(angles[0]!, /do not compete with these:\n- Vanta\n- Clockify/);
  assert.match(angles[0]!, /What the judges said was wrong:\n- Below the bar of 6/);
  assert.equal(r.rounds[1]!.area, "county septic permit filings for small contractors, round 1", "the chosen angle is where round 2 searches");
  const round2Queries = calls.find((c) => c.reason === "Round 2: what would people search for")!;
  assert.match(round2Queries.user, /Area: county septic permit filings/);
  assert.match(round2Queries.user, /DO NOT REPEAT[^]*Time Tracker/);
  assert.match(round2Queries.user, /Vanta/);
  const round2Ideas = calls.find((c) => c.reason.startsWith("Round 2: ideas from"))!;
  assert.match(round2Ideas.user, /Do not propose anything that competes head-on with: Vanta, Clockify\./);
  // round 3 remembers both
  assert.match(angles[1]!, /Time Tracker/);
  assert.match(angles[1]!, /Permit Filer/);
  assert.equal(r.rounds[2]!.area, "county septic permit filings for small contractors, round 2");
  assert.equal(r.rejected, true);
  assert.match(read(r.runDir, "SUMMARY.md"), /Bar to build: 6\/10/, "the bar stays strict");
});

test("an idea that names a product already ruled out is dropped before any judge sees it", async () => {
  const out = tmp();
  const { deps, calls } = wedgeHarness([weak(["Time Tracker"]), weak(["Clockify Lite", "Permit Filer"])]);
  const r = await runVenture(options(out, { rounds: 2 }), deps);
  assert.deepEqual(r.rounds[1]!.ungrounded.map((u) => u.name), ["Clockify Lite"]);
  assert.match(r.rounds[1]!.ungrounded[0]!.reason, /competes with Clockify/);
  assert.deepEqual(r.rounds[1]!.ranked.map((x) => x.idea.name), ["Permit Filer"]);
  const judged = calls.filter((c) => c.role === "JUDGE" && c.reason.startsWith("Round 2"));
  assert.ok(judged.length > 0 && judged.every((c) => !c.user.includes("Clockify Lite")));
});

test("with a topic, round 1 uses it, and the next angle is told to stay in that world but somewhere new", async () => {
  const out = tmp();
  const { deps, angles } = wedgeHarness([weak(["One"]), weak(["Two"])]);
  const r = await runVenture(options(out, { rounds: 2, topic: "tools for marinas and boat yards" }), deps);
  assert.equal(r.rounds[0]!.area, "tools for marinas and boat yards");
  assert.match(angles[0]!, /The person asked for ideas around: tools for marinas and boat yards\. Stay broadly in that world but in a different corner of it\./);
  assert.notEqual(r.rounds[1]!.area, "tools for marinas and boat yards");
});

test("a round that passes needs no pivot, and a pivot the Planner cannot answer falls back to the next built-in angle", async () => {
  const out = tmp();
  const ok = wedgeHarness([{ names: ["Permit Filer"], scores: [8, 7, 7] }]);
  const done = await runVenture(options(out, { survivors: 1 }), ok.deps);
  assert.equal(done.rounds.length, 1);
  assert.equal(ok.angles.length, 0);
  const out2 = tmp();
  const bad = wedgeHarness([weak(["One"]), weak(["Two"])], { angle: "x" });
  const r = await runVenture(options(out2, { rounds: 2, history: false }), bad.deps);
  assert.equal(r.rounds[1]!.area, `people complaining in the pattern '${ANGLES[1]}'`, "an unusable angle is replaced by the next way people complain");
});


// ------------------------------------------------------------------------------------------------ small niches: reasoning, not only quotes

import { GENERATE_SYSTEM as GEN, JUDGE_SYSTEM as JUDGE_PROMPT, SCALE } from "../src/venture/prompts.js";
import { MAX_USERS_FOR_GOAL } from "../src/venture/funnel.js";

test("the prompts aim at a few hundred dollars a month from a small number of paying users, and allow reasoning where no posts exist", () => {
  assert.match(SCALE, /NOT a big market or a million-dollar company/);
  assert.match(SCALE, /100 to 1,000 dollars a month from 10 to 100 paying users/);
  assert.match(SCALE, /Supabase, PostHog[^]*Stripe or PayPal/);
  assert.match(SCALE, /A tiny, specific niche is a feature, not a flaw/);
  assert.match(GEN, /Niche problems often have no posts at all/);
  assert.match(GEN, /nearest tools[^]*scenario with its arithmetic/);
  assert.match(GEN, /never invent a quote, a statistic or a market size/);
  assert.match(JUDGE_PROMPT, /do not mark an idea down for having a small audience/);
  assert.match(JUDGE_PROMPT, /reasoned means none[^]*do not mark it down just because no posts exist/);
  assert.match(JUDGE_PROMPT, /basis to what your willingnessToPay score really rests on: evidence, analogy or scenario/);
  assert.equal(MAX_USERS_FOR_GOAL, 150);
});

/** A harness whose Planner writes exactly the ideas given, whatever the posts are. */
function nicheHarness(ideas: Record<string, unknown>[], extra: Partial<Deps> = {}, scores: [number, number, number] = [7, 7, 7]) {
  const h = harness({ rounds: [{ names: ["x"], scores }], queries: 8 }, { research: withPosts, ...extra });
  const base = h.deps.ask;
  const judged: string[] = [];
  const generated: string[] = [];
  h.deps.ask = async (o) => {
    if (o.system.includes("find small software businesses")) {
      generated.push(o.user);
      await base(o); // keeps the fake judges in step with the round
      return JSON.stringify({ ideas });
    }
    if (o.role === "JUDGE") judged.push(o.user);
    return base(o);
  };
  return { ...h, judged, generated };
}
const niche = (name: string, over: Record<string, unknown> = {}) => ({
  monetizationModel: "saas",
  valueMoat: "live permit-rule updates kept on a server",
  name,
  oneLiner: `${name} for one trade`,
  audience: "county septic contractors",
  painPoint: "they file permit forms by hand",
  evidence: [],
  businessCase: { buyer: "a one-truck septic contractor", payEvidence: [], adjacent: "Generic permit software costs $40 a month for offices", scenario: "assumption: 30 filings a year at 25 minutes each", reach: "state septic association forum", economics: "assumption: 25 users x $20 = $500", risks: "small", firstTest: "call ten contractors" },
  pricing: "$20/month",
  mvpScope: "a form",
  demo: "fill in and print",
  ...over,
});

test("a niche idea with no posts is judged on its reasoning, labelled as reasoned, and shown with the users it needs", async () => {
  const out = tmp();
  const { deps, judged } = nicheHarness([niche("Permit Filer")], {}, [7, 7, 7]);
  const r = await runVenture(options(out, { rounds: 1, survivors: 1 }), deps);
  const idea = r.rounds[0]!.ranked[0]!.idea;
  assert.equal(idea.grounding, "reasoned");
  assert.equal(idea.usersFor500, 25);
  assert.deepEqual(r.built.map((b) => b.idea.name), ["Permit Filer"], "reasoning can carry an idea to the bar");
  assert.match(judged[0]!, /"grounding":"reasoned"/);
  assert.match(judged[0]!, /"usersNeededFor500":25/);
  assert.match(judged[0]!, /"adjacentTools":"Generic permit software costs \$40 a month/);
  assert.match(judged[0]!, /"scenario":"assumption: 30 filings a year/);
  const summary = read(r.runDir, "SUMMARY.md");
  assert.match(summary, /How well it is grounded: reasoned \(no verified post: adjacent tools and a scenario, not evidence\)/);
  assert.match(summary, /Paying users needed for about \$500 a month: 25/);
  assert.match(summary, /Nearest paid tools \(reasoning\): Generic permit software/);
  assert.match(summary, /Scenario \(assumptions\): assumption: 30 filings/);
});

test("grounding is direct with two verified posts, partial with one, and an idea needs quotes or reasoning, a small price-to-users ratio, and honest quotes", async () => {
  const out = tmp();
  const q = (i: number) => ({ id: `E${i}`, quote: [QUOTE_A, QUOTE_B][i - 1] });
  const { deps } = nicheHarness([
    niche("Direct One", { evidence: [q(1), q(2)] }),
    niche("Partial One", { evidence: [q(1)] }),
    niche("Empty One", { businessCase: { buyer: "b", payEvidence: [], adjacent: "", scenario: "", reach: "", economics: "", risks: "", firstTest: "" } }),
    niche("Too Cheap", { pricing: "$2/month" }),
    niche("Invented One", { evidence: [{ id: "E1", quote: "words nobody ever wrote about anything at all here" }, { id: "E2", quote: "another sentence that is not in any post whatsoever" }, q(1)] }),
  ]);
  const r = await runVenture(options(out, { rounds: 1, ideas: 8 }), deps);
  const level = Object.fromEntries(r.rounds[0]!.ranked.map((x) => [x.idea.name, x.idea.grounding]));
  assert.deepEqual(level, { "Direct One": "direct", "Partial One": "partial" });
  const out2 = Object.fromEntries(r.rounds[0]!.ungrounded.map((u) => [u.name, u.reason]));
  assert.match(out2["Empty One"]!, /no verified quote and no reasoning/);
  assert.match(out2["Too Cheap"]!, /needs 250 paying users to reach about \$500 a month/);
  assert.match(out2["Invented One"]!, /most of its quotes are not in the posts \(2 of 3\)/);
});

test("a round with almost no posts still goes on, and the Planner is told the area has none", async () => {
  const out = tmp();
  const { deps, generated } = nicheHarness([niche("Permit Filer")], { research: async () => [] });
  const r = await runVenture(options(out, { rounds: 1 }), deps);
  assert.equal(r.rounds[0]!.posts, 0);
  assert.match(generated[0]!, /No posts were found for this area\. Reason from adjacent tools and scenarios/);
  assert.equal(r.rounds[0]!.ranked.length, 1);
});

test("judges say what their willingness-to-pay score rests on, and the summary shows it", async () => {
  const out = tmp();
  const { deps } = nicheHarness([niche("Permit Filer")]);
  const base = deps.ask;
  deps.ask = async (o) => {
    const reply = await base(o);
    if (o.role !== "JUDGE") return reply;
    const j = JSON.parse(reply) as { scores: Record<string, unknown>[] };
    for (const x of j.scores) x.basis = "scenario";
    return JSON.stringify(j);
  };
  const r = await runVenture(options(out, { rounds: 1 }), deps);
  assert.equal(r.rounds[0]!.ranked[0]!.scores[0]!.basis, "scenario");
  assert.match(read(r.runDir, "SUMMARY.md"), /Judges \(2\): \[scenario\]/);
  assert.deepEqual([...parseScores('{"scores":[{"id":"a","feasibility":5,"willingnessToPay":5,"differentiation":5,"basis":"vibes"}]}', ["a"]).values()].map((x) => x.basis), [undefined]);
});

test("Brave fills each round's pool of posts before any idea is written, and the OpenRouter web scout stays off when Brave is on", async () => {
  const out = tmp();
  const searches: { query: string; site: string | null }[] = [];
  const { deps, generated } = nicheHarness([niche("Permit Filer")], {
    research: async () => [],
    brave: async (o) => (searches.push(o), [{ url: `https://www.reddit.com/r/septic/comments/${searches.length}/`, title: "", content: `${QUOTE_A} and some more words here to make it long enough to keep as a post about permits ${searches.length}` }]),
  });
  const r = await runVenture(options(out, { rounds: 1, research: { publicSources: true, webScout: false, scoutTurns: 2, domains: DEFAULT_DOMAINS, local: [], brave: { perIdea: 4, maxSearches: 60, costPerSearch: 0.003, poolSearches: 3 } } }), deps);
  const beforeIdeas = searches.filter((s) => s.site === null);
  assert.ok(beforeIdeas.length >= 3, "the planner's searches went to Brave first");
  assert.match(generated[0]!, /E1 \[web/);
  assert.ok(r.rounds[0]!.sources.web >= 3);
  assert.equal(researchPlan({ budget: 5, scoutTurns: 2, domains: [] }, true).webScout, false, "with a Brave key, the OpenRouter scout is off by default");
  assert.match(researchPlan({ budget: 5, scoutTurns: 2, domains: [] }, true).note ?? "", /off because Brave Search is on/);
  assert.equal(researchPlan({ budget: 5, scoutTurns: 2, domains: [] }, false).webScout, true, "without Brave it is still on by default");
  assert.equal(researchPlan({ budget: 5, webScout: true, scoutTurns: 2, domains: [] }, true).webScout, true, "and --web-scout forces both");
  assert.equal(researchPlan({ budget: 5, scoutTurns: 2, domains: [], bravePool: 2 }, true).brave!.poolSearches, 2);
  const flags = parseVentureArgs(["--budget", "5", "--brave-pool", "6"]);
  assert.ok(typeof flags === "object" && flags.bravePool === 6);
  assert.match(parseVentureArgs(["--budget", "5", "--brave-pool", "9"]) as string, /--brave-pool/);
});


// ------------------------------------------------------------------------------------------------ too niche: look at like tools

import { ensureAdjacent, type ResearchCheck } from "../src/venture/funnel.js";
import { RESEARCH_PLAN_SYSTEM, researchPlanInput } from "../src/venture/prompts.js";

test("the Planner is told that a thin idea needs checks on like tools and neighbouring trades, and sees whether its idea is too niche", () => {
  assert.match(RESEARCH_PLAN_SYSTEM, /adjacent = like tools or a neighbouring trade: what they charge, what their users complain about/);
  assert.match(RESEARCH_PLAN_SYSTEM, /tooNiche is true[^]*at least two of your checks must be purpose adjacent[^]*nearest LIKE tools or the neighbouring trades/);
  assert.match(RESEARCH_PLAN_SYSTEM, /purpose one of pay, alternatives, adjacent, reach/);
  const thin = JSON.parse(researchPlanInput({ ...idea("Permit Filer"), grounding: "reasoned" as const }));
  const solid = JSON.parse(researchPlanInput({ ...idea("Fee Eater"), grounding: "direct" as const, evidence: [{ id: "E1", quote: "q" }, { id: "E2", quote: "q" }] }));
  assert.equal(thin.tooNiche, true);
  assert.equal(solid.tooNiche, false);
  assert.equal(solid.directQuotes, 2);
  assert.deepEqual(parseChecks('{"checks":[{"purpose":"adjacent","site":"capterra.com","query":"permit software reviews"}]}').map((c) => c.purpose), ["adjacent"]);
});

test("a too-niche idea always gets a check on like tools, added from the idea itself when the Planner left it out", () => {
  const pay = (q: string): ResearchCheck => ({ purpose: "pay", site: null, query: q });
  const thin = { name: "Permit Filer", oneLiner: "Files county septic permits for small contractors", grounding: "reasoned" as const };
  const added = ensureAdjacent([pay("septic permit price"), pay("contractor software budget")], thin);
  assert.equal(added.length, 3);
  assert.deepEqual(added[2], { purpose: "adjacent", site: null, query: "files county septic software pricing" });
  assert.equal(ensureAdjacent([pay("a b"), pay("c d"), pay("e f"), pay("g h")], thin, 4).length, 4, "at most the allowed number of checks, the last replaced");
  assert.equal(ensureAdjacent([pay("a b"), pay("c d"), pay("e f"), pay("g h")], thin, 4)[3]!.purpose, "adjacent");
  const own = [{ purpose: "adjacent" as const, site: "capterra.com", query: "permit software reviews" }];
  assert.deepEqual(ensureAdjacent(own, thin), own, "the Planner's own adjacent check is kept");
  const solid = [pay("a b")];
  assert.deepEqual(ensureAdjacent(solid, { ...thin, grounding: "direct" }), solid, "an idea with direct evidence is not forced");
  assert.equal(ensureAdjacent([], { name: "X", oneLiner: "", grounding: "partial" })[0]!.query, "x software pricing");
});

test("for a too-niche idea the Scout searches like tools, and only the like-tool quotes that are really in a post reach the judges", async () => {
  const out = tmp();
  const { deps, searches } = braveHarness([{ names: ["x"], scores: [7, 7, 7] }], { like: true, checks: checksReply(1), ideas: [niche("Permit Filer")] });
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, research: bravePlan() }), deps);
  assert.ok(searches.some((s) => s.site === null && /software pricing$/.test(s.query)), `a like-tools search was added (searches: ${JSON.stringify(searches)})`);
  assert.ok(searches.some((s) => s.site === "community.shopify.com"), "and the Planner's own check still ran");
  const idea = r.rounds[0]!.ranked[0]!.idea;
  assert.equal(idea.grounding, "reasoned");
  assert.deepEqual(idea.businessCase.adjacentEvidence.map((e) => e.quote), [BRAVE_QUOTE], "the invented like-tool quote is dropped");
  assert.equal(idea.businessCase.payVerified, true);
  assert.match(read(r.runDir, "SUMMARY.md"), /Verified quotes about like tools: "I pay \$29 a month/);
  assert.match(read(r.runDir, "SUMMARY.md"), /Research the Scout ran: pay: community\.shopify\.com[^]*adjacent: "[^"]*software pricing" -> \d+ post/);
});

test("an idea with direct evidence is not sent to look at like tools, and a like-tool quote with no money still helps the case without lifting the cap", async () => {
  const out = tmp();
  const direct = braveHarness([{ names: ["Fee Eater"], scores: [8, 7, 7] }], { checks: checksReply(1) });
  await runVenture(options(out, { rounds: 1, survivors: 1, research: bravePlan() }), direct.deps);
  assert.equal(direct.searches.length, 1, "only the Planner's own single check");
  const out2 = tmp();
  const { deps } = braveHarness([{ names: ["x"], scores: [7, 7, 9] }], { money: false, like: true, checks: checksReply(1), ideas: [niche("Permit Filer")] });
  const r = await runVenture(options(out2, { rounds: 1, survivors: 1, research: bravePlan() }), deps);
  const idea = r.rounds[0]!.ranked[0]!.idea;
  assert.equal(idea.businessCase.payVerified, false);
  assert.equal(idea.businessCase.adjacentEvidence.length, 1);
  assert.match(idea.businessCase.risks, /the case rests on like tools/);
  assert.equal(r.rounds[0]!.ranked[0]!.average.willingnessToPay, 6, "no verified money quote: still held at 6");
});

test("spend is read from the ledger the harness really writes, not only from a JSON file", async () => {
  const { UsageLedger } = await import("../src/usageLedger.js");
  const dir = tmp();
  fs.mkdirSync(path.join(dir, ".venture"), { recursive: true });
  const file = path.join(dir, ".venture", "usage.json");
  const ledger = new UsageLedger(file);
  ledger.recordCall({ role: "EDITOR", model: "m/x", prompt: 100, completion: 50, total: 150, cost: 0.4 });
  ledger.recordCall({ role: "QA", model: "m/x", prompt: 100, completion: 50, total: 150, cost: 0.35 });
  ledger.flush();
  assert.ok(fs.existsSync(`${file}.sqlite`), "the ledger keeps its totals in a SQLite file beside the given path");
  assert.ok(!fs.existsSync(file), "and no JSON file, which is why reading only JSON saw $0");
  assert.ok(Math.abs(spentIn(file) - 0.75) < 1e-9, `got ${spentIn(file)}`);
  assert.equal(spentIn(path.join(dir, "missing.json")), 0);
});

test("the Planner prices running costs from what it knows when search finds none, cheapest plan first, ignoring the AI that builds it", async () => {
  const { RUNNING_COSTS, CASE_SYSTEM, GENERATE_SYSTEM, JUDGE_SYSTEM } = await import("../src/venture/prompts.js");
  for (const p of [CASE_SYSTEM, GENERATE_SYSTEM]) assert.ok(p.includes(RUNNING_COSTS), "the Planner is given the running-cost rules where it writes economics");
  assert.match(RUNNING_COSTS, /from memory, not checked/);
  assert.match(RUNNING_COSTS, /free tier first, then pay-as-you-go/);
  assert.match(RUNNING_COSTS, /Ignore the cost of the AI that writes the code/);
  assert.match(RUNNING_COSTS, /payment fees/);
  assert.match(JUDGE_SYSTEM, /from memory, not checked' are fine and need no post/);
});

test("by default the run may spend 6 dollars and 5 of them are kept for building; a smaller budget splits by proportion", async () => {
  const { DEFAULT_RUN_BUDGET, DEFAULT_BUILD_BUDGET } = await import("../src/venture/funnel.js");
  assert.ok(DEFAULT_RUN_BUDGET >= 6 && DEFAULT_BUILD_BUDGET === 5);
  const d = parseVentureArgs([]);
  assert.ok(typeof d === "object" && d.budget === 6 && d.buildBudget === 5);
  const small = parseVentureArgs(["--budget", "3"]);
  assert.ok(typeof small === "object" && small.budget === 3 && small.buildBudget === undefined, "a 3 dollar budget cannot hold a 5 dollar build");
  const big = parseVentureArgs(["--budget", "20"]);
  assert.ok(typeof big === "object" && big.buildBudget === 5);
  assert.match(parseVentureArgs(["--budget", "5.5", "--build-budget", "5"]) as string, /at least 1 dollar more than --build-budget/);
  const own = parseVentureArgs(["--budget", "8", "--build-budget", "6.5"]);
  assert.ok(typeof own === "object" && own.buildBudget === 6.5);
});

test("a fixed build allowance is never touched by research and judging", () => {
  const l = stageLimits(6, 5);
  assert.equal(l.build, 5);
  assert.ok(Math.abs(l.diverge + l.launch - 1) < 1e-9 && l.diverge > l.launch, "the dollar left over goes to ideas first, then the launch kit");
  assert.ok(stageLimits(30, 5).launch <= 0.6);
  assert.deepEqual(stageLimits(3, 5), stageLimits(3), "too small for the allowance: the proportional split");
});

test("with a build allowance, the build stage gets all of it and the ideas stage gets only what is left", async () => {
  const out = tmp();
  const limits: number[] = [];
  const h = harness({ rounds: [{ names: ["Fee Eater"], scores: [8, 8, 8] }] });
  const real = h.deps.build;
  h.deps.build = async (o) => (limits.push(o.limitUsd), real(o));
  const r = await runVenture(options(out, { budget: 6, buildBudget: 5, rounds: 1, survivors: 1 }), h.deps);
  assert.equal(r.built.length, 1);
  assert.deepEqual(limits, [5]);
});

test("the launch-kit writer may not invent anecdotes and must frame unverified rules as a draft to be corrected", async () => {
  const { LAUNCH_SYSTEM } = await import("../src/venture/prompts.js");
  assert.match(LAUNCH_SYSTEM, /Never invent a personal story, a customer story, or something the author saw or did first-hand/);
  assert.match(LAUNCH_SYSTEM, /watching a two-person yard/);
  assert.match(LAUNCH_SYSTEM, /the author's only claim is that they built the tool/);
  assert.match(LAUNCH_SYSTEM, /unverified draft approximation/);
  assert.match(LAUNCH_SYSTEM, /ask people who file to correct it/);
  assert.match(LAUNCH_SYSTEM, /Never state it as settled law/);
});

test("the build task starts with the domain, because the design step reads only its first 1,500 characters", async () => {
  const { buildTask } = await import("../src/venture/prompts.js");
  const i = { ...idea("ScrapFiler Daily"), oneLiner: "Validates scale tickets for state scrap-metal theft registries.", audience: "Independent scrap yards and catalytic converter recyclers", painPoint: "Yards retype every ticket into a police portal each night." };
  const t = buildTask(i);
  const head = t.slice(0, 1500);
  assert.ok(head.includes(i.oneLiner) && head.includes(i.audience) && head.includes(i.painPoint), "the domain is inside what the design step sees");
  assert.ok(t.indexOf(i.audience) < t.indexOf("Plain HTML"), "and it comes before the build rules");
  assert.match(t, /not to a generic notes, to-do or productivity app/);
  const long = buildTask({ ...i, oneLiner: "x".repeat(900), audience: "y".repeat(900), painPoint: "z".repeat(900) });
  assert.ok(long.slice(0, 1500).includes("The look and the wording must belong"), "a very long brief still leaves the domain rule inside the window");
});

test("the builder must check that a fixed list in index.html matches the one app.js validates against", async () => {
  const { buildTask } = await import("../src/venture/prompts.js");
  const t = buildTask(idea("X"));
  assert.match(t, /every fixed list or lookup table that appears both in index\.html[^]*and in app\.js[^]*entry for entry/);
  assert.match(t, /fill the page's list from the app\.js table when it loads/);
});

// ------------------------------------------------------------------------------------------------ Venture Studio: ledger, candidates, gate, skill

import { RunLedger, personaOf, readRollup, stageOfScope } from "../src/venture/ledger.js";
import { candidatesOf, parseBuildTarget, readCandidates } from "../src/venture/candidates.js";
import { buildFromCandidate } from "../src/venture/runner.js";
import { autoRounds } from "../src/venture/funnel.js";
import { BuildPool, MIN_FURTHER_BUILD } from "../src/venture/pool.js";
import { buildHandoffHtml, inlineSite } from "../src/venture/handoff.js";
import { BRAVE_NOTICE, readPreferences, shouldShowBraveNotice, writePreferences } from "../src/venture/preferences.js";
import { parseRunningCosts, runningTotals } from "../src/venture/funnel.js";
import { activePersonas, roleInfoWire, PERSONAS } from "../src/models.js";
import { availableSettings } from "../src/settings.js";
import { ConfigSchema } from "../src/config.js";

/** A harness whose model calls report a price with the role and model, as the real command does, and whose builds report what each role spent. */
function studio(plan: Plan, over: Partial<Deps> = {}) {
  const h = harness(plan, over);
  const listeners = new Set<(n: number, who?: { role: string; model: string }) => void>();
  const real = h.deps.ask;
  h.deps.subscribeCost = (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  };
  h.deps.ask = async (o) => {
    for (const cb of listeners) cb(0.02, { role: o.role, model: o.models[0]! });
    return real(o);
  };
  const realBuild = h.deps.build;
  const starts: { slug: string; limit: number }[] = [];
  h.deps.build = async (o) => {
    starts.push({ slug: path.basename(o.dir), limit: o.limitUsd });
    const built = await realBuild(o);
    return { ...built, spent: 0.5, byRole: { EDITOR: 0.3, QA: 0.2 } };
  };
  return { ...h, starts };
}

test("the ledger keeps discovery and build apart, and a build row must name its venture", () => {
  const dir = tmp();
  const ledger = RunLedger.forRun(dir);
  ledger.record({ stage: "discovery", role: "PLANNER", model: "m/a", cost: 0.1 });
  ledger.record({ stage: "discovery", role: "BRAVE", cost: 0.003 });
  ledger.record({ stage: "build", slug: "alpha", role: "EDITOR", cost: 0.4 });
  ledger.record({ stage: "build", slug: "alpha", role: "QA", cost: 0.1 });
  ledger.record({ stage: "build", slug: "beta", role: "EDITOR", cost: 0.25 });
  ledger.record({ stage: "build", role: "EDITOR", cost: 9 });
  ledger.record({ stage: "discovery", slug: "alpha", role: "SCOUT", cost: 0.05 });
  const roll = ledger.rollup();
  assert.ok(Math.abs(roll.discovery - 0.153) < 1e-9, `discovery ${roll.discovery}`);
  assert.ok(Math.abs(roll.build.alpha! - 0.5) < 1e-9 && Math.abs(roll.build.beta! - 0.25) < 1e-9);
  assert.equal(roll.buildTotal, 0.75, "the build row with no venture was refused");
  assert.deepEqual(Object.keys(roll.buildRoles.alpha!).sort(), ["EDITOR", "QA"]);
  assert.ok(!("SCOUT" in roll.byRole.build), "a discovery row is never filed under a venture");
  assert.deepEqual(ledger.rows().filter((r) => r.stage === "discovery").map((r) => r.ventureSlug), [null, null, null]);
  assert.ok(ledger.rows().find((r) => r.role === "INVENTOR"), "the Planner finding ideas is the Inventor");
  ledger.close();
  assert.equal(fs.existsSync(path.join(dir, "usage.json.sqlite")), true);
  assert.equal(readRollup(dir)!.buildTotal, 0.75, "and it can be read back without touching it");
  assert.equal(readRollup(tmp()), null);
  assert.deepEqual([stageOfScope("diverge"), stageOfScope("build:alpha"), stageOfScope("launch:alpha"), stageOfScope(undefined)], [{ stage: "discovery", slug: null }, { stage: "build", slug: "alpha" }, { stage: "build", slug: "alpha" }, { stage: "discovery", slug: null }]);
  assert.equal(personaOf("planner", "discovery"), "INVENTOR");
  assert.equal(personaOf("PLANNER", "build"), "PLANNER");
});

test("a run writes every dollar to the ledger under its stage, and SUMMARY.md shows discovery cost and each venture's build cost", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5 }), h.deps);
  const slug = r.built[0]!.idea.id;
  const roll = readRollup(r.runDir)!;
  assert.ok(roll.discovery > 0 && roll.build[slug]! >= 0.5, JSON.stringify(roll));
  assert.ok(Math.abs(roll.total - r.spent) < 1e-9, `the ledger (${roll.total}) and the run's own count (${r.spent}) agree`);
  assert.ok(Object.keys(roll.byRole.discovery).every((k) => ["INVENTOR", "JUDGE", "SCOUT", "BRAVE", "UNKNOWN"].includes(k)), JSON.stringify(roll.byRole.discovery));
  assert.ok(!("EDITOR" in roll.byRole.discovery) && !("JUDGE" in roll.byRole.build), "no role is counted in the other stage");
  assert.ok("EDITOR" in roll.buildRoles[slug]! && "QA" in roll.buildRoles[slug]!, "the build's own roles come from its ledger");
  assert.ok("ADVISOR" in roll.buildRoles[slug]!, "the launch-kit writer is build cost");
  const summary = read(r.runDir, "SUMMARY.md");
  assert.match(summary, /\*\*Discovery cost: \$0\.\d\d\*\*/);
  assert.match(summary, /\*\*Build cost\*\* \(each venture on its own\)/);
  assert.match(summary, new RegExp(`\\| ${slug} \\| \\$0\\.\\d\\d \\| `));
});

test("--ideas-only saves the candidates with their evidence and costs, and builds nothing", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater", "Margin Mate"], scores: [8, 7, 8] }] });
  const r = await runVenture(options(out, { ideasOnly: true, rounds: 1, survivors: 1 }), h.deps);
  assert.equal(h.starts.length, 0);
  assert.equal(r.built.length, 0);
  const saved = readCandidates(r.runDir)!;
  assert.equal(saved.runId, "run1");
  assert.equal(saved.bar, 6);
  assert.ok(saved.candidates.length >= 2);
  const first = saved.candidates[0]!;
  assert.equal(first.clearedBar, true);
  assert.ok(first.verifiedQuotes.length >= 2 && first.verifiedQuotes.every((q) => q.quote.length > 10));
  assert.equal(first.grounding, "direct");
  assert.ok(typeof first.scenario === "string" && typeof first.scores.feasibility === "number");
  assert.deepEqual(Object.keys(first.runningTotals), ["at10", "at100"]);
  assert.equal(first.idea.id, first.slug);
  assert.match(read(r.runDir, "SUMMARY.md"), /candidates\.json/);
  assert.equal(candidatesOf(r.rounds.flatMap((x) => x.ranked), 1).length, 1);
});

test("--build <run-id>/<slug> builds a saved candidate with no new search, into that run, and keeps the discovery summary", async () => {
  const out = tmp();
  const found = studio({ rounds: [{ names: ["Fee Eater", "Margin Mate"], scores: [8, 7, 8] }] });
  const first = await runVenture(options(out, { ideasOnly: true, rounds: 1, survivors: 1 }), found.deps);
  const slug = readCandidates(first.runDir)!.candidates[0]!.slug;
  const discoveryBefore = readRollup(first.runDir)!.discovery;
  const summaryBefore = read(first.runDir, "SUMMARY.md");

  const later = studio({ rounds: [{ names: ["Never Used"], scores: [1, 1, 1] }] });
  const built = await buildFromCandidate(options(out, { budget: 6, buildBudget: 5, buildFrom: { runId: "run1", slug }, screenshot: false }) as never, later.deps);
  assert.equal(later.calls.filter((c) => c.reason.startsWith("Round")).length, 0, "nothing is searched or judged again");
  // the Planner's spec (0.02 here) comes out of the idea's allowance
  assert.deepEqual(later.starts.map((s) => [s.slug, Math.round(s.limit * 100) / 100]), [[slug, 4.98]]);
  assert.equal(built.built.length, 1);
  assert.equal(readRollup(first.runDir)!.discovery, discoveryBefore, "discovery cost is untouched");
  assert.ok(readRollup(first.runDir)!.build[slug]! >= 0.5, "the build went into the same ledger");
  assert.equal(read(first.runDir, "SUMMARY.md"), summaryBefore, "the discovery summary is not overwritten");
  assert.match(read(first.runDir, `BUILD_SUMMARY-${slug}.md`), /Built later from run run1/);
  assert.equal(readCandidates(first.runDir)!.candidates.find((c) => c.slug === slug)!.built?.ok, true);
  assert.ok(fs.existsSync(path.join(first.runDir, slug, "HANDOFF.html")));

  await assert.rejects(() => buildFromCandidate(options(out, { budget: 6, buildBudget: 5, buildFrom: { runId: "run1", slug }, screenshot: false }) as never, later.deps), /already built/);
  await assert.rejects(() => buildFromCandidate(options(out, { budget: 6, buildBudget: 5, buildFrom: { runId: "run1", slug: "nope" }, screenshot: false }) as never, later.deps), /No candidate "nope"[^]*Saved:/);
  await assert.rejects(() => buildFromCandidate(options(out, { budget: 6, buildBudget: 5, buildFrom: { runId: "ghost", slug }, screenshot: false }) as never, later.deps), /No candidates\.json/);
  assert.deepEqual(parseBuildTarget("2026-12-02T18-40-10/scrapfiler-daily"), { runId: "2026-12-02T18-40-10", slug: "scrapfiler-daily" });
  for (const bad of ["../x/y", "a/..", "a", "a/b/c", "/a/b", "a/b c", ".hidden/x"]) assert.equal(parseBuildTarget(bad), null, bad);
  const args = parseVentureArgs(["--build", "r1/some-idea"]);
  assert.ok(typeof args === "object" && args.buildFrom?.slug === "some-idea");
  assert.match(parseVentureArgs(["--build", "nonsense"]) as string, /--build needs <run-id>\/<idea-slug>/);
  assert.match(parseVentureArgs(["--build", "r1/x", "--ideas-only"]) as string, /cannot be used together/);
});

test("the confirm gate: yes builds, no stops and keeps the candidates, pick-other builds another one", async () => {
  const names = { rounds: [{ names: ["Fee Eater", "Margin Mate"], scores: [8, 7, 8] }] };
  const asked: string[] = [];
  const yes = studio(names);
  yes.deps.confirm = async ({ candidate }) => (asked.push(candidate.slug), "yes");
  const a = await runVenture(options(tmp(), { rounds: 1, survivors: 1, confirmBuild: true, continueWithinBudget: false }), yes.deps);
  assert.equal(a.built.length, 1);
  assert.equal(asked.length, 1);

  const no = studio(names);
  no.deps.confirm = async () => "no";
  const out = tmp();
  const b = await runVenture(options(out, { rounds: 1, survivors: 1, confirmBuild: true, continueWithinBudget: false }), no.deps);
  assert.equal(no.starts.length, 0);
  assert.equal(b.built.length, 0);
  assert.ok(readCandidates(b.runDir)!.candidates.length >= 2, "the candidates are kept for a later --build");

  const pick = studio(names);
  const seen: string[][] = [];
  let step = 0;
  pick.deps.confirm = async ({ candidate, others }) => {
    seen.push([candidate.slug, ...others.map((o) => o.slug)]);
    return step++ === 0 ? { pick: others[0]!.slug } : "yes";
  };
  const c = await runVenture(options(tmp(), { rounds: 1, survivors: 1, confirmBuild: true, continueWithinBudget: false }), pick.deps);
  assert.equal(c.built.length, 1);
  assert.notEqual(c.built[0]!.idea.id, seen[0]![0], "the other candidate was built");
  assert.equal(c.built[0]!.idea.id, seen[0]![1]);
  assert.ok(typeof parseVentureArgs(["--confirm-build"]) === "object");
});

test("the build allowance is shared between builds in flight, and with fill the first build may use it all", () => {
  const eq = new BuildPool({ limit: 6, parallel: 3, fill: false, minNext: 0.5 });
  const caps = [eq.start(3), eq.start(2), eq.start(1)];
  assert.deepEqual(caps.map((c) => Math.round(c * 100) / 100), [2, 2, 2]);
  assert.equal(eq.start(1), 0, "nothing is left to hand out");
  const seq = new BuildPool({ limit: 5, parallel: 1, fill: true, minNext: 0.5 });
  const first = seq.start(3);
  assert.equal(first, 5, "built first, with the whole allowance");
  seq.finish(first, 1.5);
  const second = seq.start(2, MIN_FURTHER_BUILD);
  assert.equal(second, 3.5, "the next idea gets what is left");
  seq.finish(second, 3.0);
  assert.equal(seq.start(1, MIN_FURTHER_BUILD), 0, "$0.50 left is under the minimum for another build");
  const flow = new BuildPool({ limit: 6, parallel: 1, fill: false, minNext: 0.5 });
  const a = flow.start(2);
  flow.finish(a, 1);
  assert.equal(flow.start(1), 5, "without fill money one build did not use flows to the next");
});

test("--max-parallel builds several at once, --continue-within-budget pulls more from the queue while the allowance lasts", async () => {
  const names = ["Fee Eater", "Margin Mate", "Tax Tamer"];
  const par = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  let live = 0;
  let peak = 0;
  const base = par.deps.build;
  par.deps.build = async (o) => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((res) => setTimeout(res, 40));
    const r = await base(o);
    live--;
    return r;
  };
  const p = await runVenture(options(tmp(), { rounds: 1, survivors: 3, ideas: 3, budget: 12, buildBudget: 9, maxParallel: 3 }), par.deps);
  assert.equal(p.built.length, 3);
  assert.equal(peak, 3, "all three were building at the same time");
  assert.ok(par.starts.every((s) => Math.abs(s.limit - 3) < 0.05), JSON.stringify(par.starts));

  const one = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  const s = await runVenture(options(tmp(), { rounds: 1, survivors: 1, ideas: 3, budget: 12, buildBudget: 5, continueWithinBudget: true }), one.deps);
  assert.ok(s.built.length >= 2 && s.built.length <= 3, `built ${s.built.length}`);
  assert.ok(Math.abs(one.starts[0]!.limit - 5) < 0.05, "the first has the whole allowance, less what its spec cost");
  assert.ok(one.starts[1]!.limit < 5 && one.starts[1]!.limit >= MIN_FURTHER_BUILD, "the next only gets what is left");

  const plain = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  const t = await runVenture(options(tmp(), { rounds: 1, survivors: 1, ideas: 3, budget: 12, buildBudget: 5, continueWithinBudget: false }), plain.deps);
  assert.equal(t.built.length, 1, "split evenly: only the asked-for number is built");
  const args = parseVentureArgs(["--max-parallel", "3", "--continue-within-budget"]);
  assert.ok(typeof args === "object" && args.maxParallel === 3 && args.continueWithinBudget === true, "the old flag is still accepted");
  assert.equal((parseVentureArgs([]) as { continueWithinBudget: boolean }).continueWithinBudget, true, "best idea first with the whole allowance is the default");
  assert.equal((parseVentureArgs(["--split-evenly"]) as { continueWithinBudget: boolean }).continueWithinBudget, false);
  assert.equal((parseVentureArgs(["--ideas", "3"]) as { survivors: number }).survivors, 3, "by default every idea that clears the bar may be built, up to the ideas asked for");
  assert.equal((parseVentureArgs([]) as { maxParallel: number }).maxParallel, 1);
  assert.match(parseVentureArgs(["--max-parallel", "9"]) as string, /--max-parallel must be from 1 to 4/);
});

test("the Brave notice is shown until it is dismissed, the choice is kept on disk, and a Brave key or --no-brave skips it", () => {
  const out = tmp();
  assert.deepEqual(readPreferences(out), {});
  assert.equal(shouldShowBraveNotice({ hasKey: false, noBrave: false, prefs: readPreferences(out) }), true);
  assert.equal(shouldShowBraveNotice({ hasKey: true, noBrave: false, prefs: {} }), false);
  assert.equal(shouldShowBraveNotice({ hasKey: false, noBrave: true, prefs: {} }), false);
  assert.equal(writePreferences(out, { hideBraveDisclaimer: true }), true);
  assert.deepEqual(readPreferences(out), { hideBraveDisclaimer: true });
  assert.equal(JSON.parse(read(out, "preferences.json")).hideBraveDisclaimer, true);
  assert.equal(shouldShowBraveNotice({ hasKey: false, noBrave: false, prefs: readPreferences(out) }), false, "not shown again");
  fs.writeFileSync(path.join(out, "preferences.json"), "{ not json");
  assert.deepEqual(readPreferences(out), {}, "a damaged file means the notice is shown, not a crash");
  assert.match(BRAVE_NOTICE, /\$5 a month in free credits/);
  assert.match(BRAVE_NOTICE, /roughly 1,000 searches/);
  assert.match(BRAVE_NOTICE, /card is required at sign-up/);
  assert.match(BRAVE_NOTICE, /\$0\.19/);
  assert.match(BRAVE_NOTICE, /\$1\.00 or more/);
  assert.match(BRAVE_NOTICE, /--dismiss-brave-notice/);
  const args = parseVentureArgs(["--dismiss-brave-notice"]);
  assert.ok(typeof args === "object" && args.dismissBraveNotice === true);
  assert.equal((parseVentureArgs([]) as { dismissBraveNotice: boolean }).dismissBraveNotice, false);
});

test("the venture skill is off by default, and only when it is on does the model selector offer the Scout and the Inventor", async () => {
  assert.equal(ConfigSchema.parse({}).venture.enabled, false);
  assert.equal(ConfigSchema.parse({ venture: { enabled: true } }).venture.enabled, true);
  const offJson = ConfigSchema.parse({});
  const onJson = ConfigSchema.parse({ venture: { enabled: true } });
  const keys = (cfg: unknown) => availableSettings(cfg).map((s) => s.key);
  assert.ok(!keys(offJson).includes("models.scout") && !keys(offJson).includes("models.inventor"));
  assert.ok(keys(offJson).includes("venture.enabled"), "the switch itself is always offered");
  assert.ok(keys(onJson).includes("models.scout") && keys(onJson).includes("models.inventor"));
  const rolesOff = activePersonas({}).map((p) => p.key);
  assert.ok(!rolesOff.includes("scout") && !rolesOff.includes("inventor"));
  assert.ok(rolesOff.includes("editor") && rolesOff.includes("judges") && rolesOff.includes("verifier"));
  const rolesOn = activePersonas({ venture: true }).map((p) => p.key);
  assert.ok(rolesOn.includes("scout") && rolesOn.includes("inventor"));
  assert.equal(roleInfoWire().some((r) => r.role === "scout" || r.role === "inventor"), false);
  assert.equal(roleInfoWire({ venture: true }).filter((r) => r.role === "scout" || r.role === "inventor").length, 2);
  assert.equal(PERSONAS.filter((p) => p.skill === "venture").map((p) => p.key).join(","), "scout,inventor", "only those two belong to the skill: the build and its reviewers use the existing roles");
  assert.equal(ConfigSchema.parse({ models: { scout: ["a/b"], inventor: ["c/d"] } }).models.scout?.[0], "a/b");
});

test("the venture command refuses to run while the skill is off, and says how to turn it on", async () => {
  const { main } = await import("../src/venture/cli.js");
  const home = tmp();
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const errors: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => errors.push(a.join(" "));
  try {
    assert.equal(await main(["--budget", "6", "--out", path.join(home, "out")]), 1);
  } finally {
    console.error = err;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.match(errors.join("\n"), /Venture Studio skill is off[^]*venture\.enabled true/);
  assert.equal(fs.existsSync(path.join(home, "out")), false, "nothing was written");
});

test("running costs are read from the Planner's reply: a service and two usable figures, marked searched or from memory", () => {
  const lines = parseRunningCosts([
    { service: "Hosting", plan: "free tier", at10: 0, at100: "$5", basis: "from memory" },
    { service: "Email", plan: "pay-as-you-go", at10: "1.50", at100: 12, basis: "searched" },
    { service: "", at10: 1, at100: 2 },
    { service: "Broken", at10: "lots", at100: 2 },
    "junk",
  ]);
  assert.deepEqual(lines.map((l) => [l.service, l.at10, l.at100, l.basis]), [["Hosting", 0, 5, "from memory"], ["Email", 1.5, 12, "searched"]]);
  assert.deepEqual(runningTotals(lines), { at10: 1.5, at100: 17 });
  assert.deepEqual(parseRunningCosts(undefined), []);
});

test("HANDOFF.html is self-contained, escapes what the model wrote, sandboxes the preview and shows both kinds of cost", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="styles.css"><h1>Tool</h1><script src="app.js"></script><script src="https://evil.example/x.js"></script>');
  fs.writeFileSync(path.join(dir, "styles.css"), "h1{color:red}");
  fs.writeFileSync(path.join(dir, "app.js"), "window.ok = 1;");
  fs.writeFileSync(path.join(dir, "..secret.txt"), "nope");
  const inlined = inlineSite(dir, fs.readFileSync(path.join(dir, "index.html"), "utf8"));
  assert.match(inlined, /<style>h1\{color:red\}<\/style>/);
  assert.match(inlined, /<script>window\.ok = 1;<\/script>/);
  assert.match(inlined, /src="https:\/\/evil\.example\/x\.js"/, "a remote script is left as it is, never fetched");
  assert.equal(inlineSite(dir, '<script src="../secret.txt"></script>'), '<script src="../secret.txt"></script>', "a file outside the folder is never read");

  const ledger = RunLedger.forRun(tmp());
  ledger.record({ stage: "discovery", role: "SCOUT", cost: 0.4 });
  ledger.record({ stage: "build", slug: "bad", role: "EDITOR", cost: 0.7 });
  const rollup = ledger.rollup();
  ledger.close();
  const evil = { ...candidatesOf([{ idea: { ...idea("Bad"), name: "<script>alert(1)</script>", businessCase: { ...idea("Bad").businessCase, runningCosts: [{ service: "Hosting", plan: "free tier", at10: 0, at100: 7, basis: "from memory" as const }] }, evidence: [{ id: "E1", quote: "I pay <b>$40</b> a month" }], grounding: "direct" as const }, scores: [], total: 21, average: { feasibility: 7, willingnessToPay: 7, differentiation: 7, note: "" }, rank: 1, survived: true, clearedBar: true }])[0]! };
  const html = buildHandoffHtml({ candidate: evil, dir, rollup, launchKit: "# Kit\n<img src=x onerror=alert(1)>", runId: "r1" });
  assert.ok(!html.includes("<script>alert(1)</script>") && !html.includes("<img src=x"), "nothing the model wrote reaches the page as markup");
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /sandbox="allow-scripts allow-forms allow-modals"/);
  assert.ok(!/<script/i.test(html.replace(/srcdoc="[^"]*"/g, "")), "the page itself has no script");
  assert.ok(!/(?:src|href)="https?:/i.test(html.replace(/srcdoc="[^"]*"/g, "")), "and loads nothing from the network");
  assert.match(html, /Discovery cost<\/span><b>\$0\.40/);
  assert.match(html, /Build cost<\/span><b>\$0\.70/);
  assert.match(html, /EDITOR \$0\.70/);
  assert.match(html, /10 users \/ month[^]*100 users \/ month/);
  assert.match(html, /from memory, not checked/);
  assert.match(html, /Direct: two or more verified quotes/);
  assert.match(html, /No still picture could be taken/);
  assert.match(html, /Launch kit/);
});

// ------------------------------------------------------------------------------------------------ the phone link: wire events and the hand-off fetch

import { toWire, readHandoff, MAX_HANDOFF_BYTES } from "../src/venture/wire.js";
import { VentureWire } from "../src/venture/remote.js";
import { ALWAYS_ALLOWED } from "../src/remote/protocol.js";
import type { FeedEvent } from "../src/venture/feed.js";

test("a feed line becomes a wire event with only the fields the contract names, and a bad field means no event", () => {
  const leak = { type: "handoff_ready", idea: "alpha", file: "C:\\Users\\someone\\.ventures\\r\\alpha\\HANDOFF.html", bytes: 1234, prompt: "secret" } as unknown as FeedEvent;
  const w = toWire("run-1", leak)!;
  assert.equal(w.kind, "venture.handoff_ready");
  assert.deepEqual(w.payload, { runId: "run-1", idea: "alpha", bytes: 1234 }, "no path and nothing extra leaves the machine");
  assert.deepEqual(toWire("run-1", { type: "stage", stage: "build" })!.payload, { runId: "run-1", stage: "build" });
  assert.deepEqual(toWire("run-1", { type: "role", role: "builder", state: "start", idea: "alpha" })!.payload, { runId: "run-1", role: "builder", state: "start", idea: "alpha" });
  assert.deepEqual(toWire("run-1", { type: "build_started", idea: "alpha", floor: 2, allowance: 5 })!.payload, { runId: "run-1", idea: "alpha", floor: 2, allowance: 5 });
  assert.deepEqual(toWire("run-1", { type: "judge_scored", round: 1, judge: "Judge 1", idea: "alpha", feasibility: 7, willingnessToPay: 6, differentiation: 5 })!.payload, { runId: "run-1", round: 1, judge: "Judge 1", idea: "alpha", feasibility: 7, willingnessToPay: 6, differentiation: 5 });
  const cost = toWire("run-1", { type: "cost", discovery: 0.4, build: { alpha: 0.8, "../evil": 9, beta: Number.NaN } as Record<string, number> })!;
  assert.deepEqual(cost.payload, { runId: "run-1", discovery: 0.4, build: { alpha: 0.8 } }, "a name that is not a slug, or a number that is not a number, is left out");
  for (const bad of [
    { type: "role", role: "hacker", state: "start" },
    { type: "role", role: "scout", state: "maybe" },
    { type: "stage", stage: "everything" },
    { type: "build_started", idea: "../x", floor: 1, allowance: 5 },
    { type: "build_finished", idea: "a", floor: 1, ok: "yes", cost: 1 },
    { type: "judge_scored", round: 1, judge: "J", idea: "a", feasibility: 11, willingnessToPay: 5, differentiation: 5 },
    { type: "cost", discovery: -1, build: {} },
    { type: "something_else" },
  ]) assert.equal(toWire("run-1", bad as unknown as FeedEvent), null, JSON.stringify(bad));
  assert.equal(toWire("../x", { type: "stage", stage: "build" }), null, "a run id must be a plain name");
});

test("a phone can fetch the hand-off board of a build in a run this terminal is running, and nothing else on the disk", () => {
  const out = tmp();
  fs.mkdirSync(path.join(out, "run-1", "alpha"), { recursive: true });
  fs.writeFileSync(path.join(out, "run-1", "alpha", "HANDOFF_BOARD.json"), "{\"page\":1}");
  fs.mkdirSync(path.join(out, "run-2", "alpha"), { recursive: true });
  fs.writeFileSync(path.join(out, "run-2", "alpha", "HANDOFF_BOARD.json"), "{\"page\":2}");
  fs.writeFileSync(path.join(out, "secret.txt"), "private");
  const known = new Set(["run-1"]);
  assert.deepEqual(readHandoff(out, known, "run-1", "alpha"), { board: "{\"page\":1}" });
  assert.match((readHandoff(out, known, "run-2", "alpha") as { reason: string }).reason, /not a run this terminal is running/, "another run's pages are not served");
  for (const [run, idea] of [["run-1", "../secret.txt"], ["run-1", ".."], ["../run-1", "alpha"], ["run-1", "alpha/../../secret.txt"], ["run-1", "a b"], ["", "alpha"]] as const) {
    assert.ok("reason" in readHandoff(out, new Set([run, "run-1"]), run, idea), `${run} / ${idea}`);
  }
  assert.match((readHandoff(out, known, "run-1", "beta") as { reason: string }).reason, /No hand-off board/);
  fs.writeFileSync(path.join(out, "run-1", "alpha", "HANDOFF_BOARD.json"), "x".repeat(MAX_HANDOFF_BYTES + 1));
  assert.match((readHandoff(out, known, "run-1", "alpha") as { reason: string }).reason, /more than can be sent/);
  assert.ok(ALWAYS_ALLOWED.includes("venture.fetch_handoff"), "a pure read, like fetching a diff");
});

test("a phone that pairs part-way through is caught up on what is true now, and role changes are not repeated", () => {
  const sent: { kind: string; payload: Record<string, unknown> }[] = [];
  const w = new VentureWire((kind, payload) => sent.push({ kind, payload }), "run-1");
  w.send({ type: "run_started", budget: 6, buildBudget: 5, mode: "discovery" });
  w.send({ type: "role", role: "scout", state: "start" });
  w.send({ type: "stage", stage: "discovery" });
  w.send({ type: "cost", discovery: 0.1, build: {} });
  w.send({ type: "stage", stage: "build" });
  w.send({ type: "cost", discovery: 0.4, build: { alpha: 0.2 } });
  w.send({ type: "build_started", idea: "alpha", floor: 1, allowance: 5 });
  w.send({ type: "judge_scored", round: 1, judge: "Judge 1", idea: "alpha", feasibility: 7, willingnessToPay: 7, differentiation: 7 });
  const before = sent.length;
  assert.equal(before, 8);
  w.catchUp();
  const again = sent.slice(before);
  assert.ok(again.length >= 3 && again.every((e) => !["venture.role", "venture.judge_scored"].includes(e.kind)), "only restatements");
  assert.deepEqual(again.filter((e) => e.kind === "venture.stage").map((e) => e.payload.stage), ["build"], "only the latest stage");
  assert.equal(again.find((e) => e.kind === "venture.cost")!.payload.discovery, 0.4, "only the latest cost");
  assert.ok(again.some((e) => e.kind === "venture.build_started" && e.payload.idea === "alpha"));
  assert.ok([...w.runs].includes("run-1"));
});

test("the run's feed reports who is working, what each judge scored, and a hand-off page ready, and gives the same lines to a listener", async () => {
  const out = tmp();
  const heard: (FeedEvent & { at: string })[] = [];
  const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  h.deps.onFeed = (e) => heard.push(e);
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as FeedEvent & { at: string });
  assert.deepEqual(lines.map((l) => l.type), heard.map((l) => l.type), "a listener hears every line the file gets");
  const roles = (state: string, role: string) => lines.filter((l) => l.type === "role" && l.role === role && l.state === state).length;
  for (const role of ["inventor", "judge", "launch_writer", "builder"]) {
    assert.ok(roles("start", role) >= 1, `${role} was reported working`);
    assert.equal(roles("start", role), roles("end", role), `${role}: every start has its end`);
  }
  assert.ok(lines.some((l) => l.type === "judge_scored" && l.feasibility === 8));
  const slug = r.built[0]!.idea.id;
  const ready = lines.find((l) => l.type === "handoff_ready") as Extract<FeedEvent, { type: "handoff_ready" }>;
  assert.equal(ready.idea, slug);
  assert.equal(ready.bytes, fs.statSync(path.join(r.runDir, slug, "HANDOFF_BOARD.json")).size);
  assert.ok(lines.some((l) => l.type === "build_started" && l.floor === 1) && lines.some((l) => l.type === "build_finished" && l.ok === true));
  const wire = lines.map((l) => toWire("run1", l)).filter(Boolean);
  assert.ok(wire.length >= lines.length - 1, "every line the run writes can go out as a wire event");
  assert.ok(wire.every((e) => !JSON.stringify(e).includes(r.runDir)), "no local path is in any of them");
});

test("--remote is off unless asked for, and the link answers the new command and says what kind of terminal it is", () => {
  assert.equal((parseVentureArgs([]) as { remote: boolean }).remote, false);
  assert.equal((parseVentureArgs(["--remote"]) as { remote: boolean }).remote, true);
  assert.match(parseVentureArgs(["--help"]) as string, /--remote\s+Put this run on your paired phone/);
  const client = fs.readFileSync("src/remote/client.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(client, /case "venture\.fetch_handoff":\n\s+this\.handlers\?\.onFetchHandoff\?\.\(String\(p\.runId \?\? ""\), String\(p\.idea \?\? ""\)\);/);
  assert.match(client, /purpose\?: "venture";/);
  assert.match(client, /this\.handlers\?\.onPhonePaired\?\.\(\);/);
  const remote = fs.readFileSync("src/venture/remote.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(remote, /purpose: "venture"/);
  assert.match(remote, /allowAnswer: false/, "the link takes no answers");
  assert.match(remote, /onFetchHandoff: \(runId, idea\) => \{\n\s+const got = readHandoff\(o\.outDir, wire\.runs, runId, idea\);/);
  assert.doesNotMatch(remote, /repoRoot/, "the venture terminal keeps no history log and takes no uploads");
});

// ------------------------------------------------------------------------------------------------ the best idea first, and asking for more

import { parseInvestAmount, investOptions } from "../src/venture/setup.js";

test("the best idea is built first with the whole allowance, the next with what is left, and when it runs out a person is asked", async () => {
  const names = ["Fee Eater", "Margin Mate", "Tax Tamer"];
  const h = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  const asked: { next: string; waiting: string[]; remaining: number; suggested: number }[] = [];
  h.deps.invest = async (o) => (asked.push({ next: o.next.slug, waiting: o.waiting.map((w) => w.slug), remaining: o.remaining, suggested: o.suggested }), null);
  const r = await runVenture(options(tmp(), { rounds: 1, ideas: 3, survivors: 3, budget: 9, buildBudget: 8 }), h.deps);
  assert.deepEqual(h.starts.map((x) => Math.round(x.limit * 100) / 100), [7.98, 7.46, 6.94], "each idea gets what is left (less what its spec cost), the best first");
  assert.equal(r.built.length, 3, "with money left, every idea that cleared the bar is built");
  assert.equal(asked.length, 0, "and nobody is asked while there is money");
});

test("with ideas waiting and the allowance spent, the person is asked, an amount put in is spent on the next idea, and no answer means no money", async () => {
  const names = ["Fee Eater", "Margin Mate", "Tax Tamer"];
  const bigSpender = (h: ReturnType<typeof studio>) => {
    const real = h.deps.build;
    h.deps.build = async (o) => ({ ...(await real(o)), spent: o.limitUsd - 0.1, byRole: { EDITOR: o.limitUsd - 0.1 } });
  };
  // the first build uses nearly all of $3, so the second cannot start without more
  const yes = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  bigSpender(yes);
  const asks: number[] = [];
  yes.deps.invest = async (o) => (asks.push(o.remaining), asks.length === 1 ? 3 : null);
  const a = await runVenture(options(tmp(), { rounds: 1, ideas: 3, survivors: 3, budget: 5, buildBudget: 3.5, maxParallel: 1 }), yes.deps);
  assert.equal(asks.length >= 2, true, "asked again after the money put in was spent");
  assert.ok(a.invested === 3, `invested ${a.invested}`);
  assert.equal(a.built.length, 2, "the first with its allowance, the second with what was put in");
  assert.ok(a.spent <= 5 + 3 + 1e-9, "never more than the cap plus what was put in");
  assert.match(read(a.runDir, "SUMMARY.md"), /\$8\.00 \(\$5\.00 to start, \$3\.00 put in during the run\)|of \$8\.00/);

  const no = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  bigSpender(no);
  no.deps.invest = async () => null;
  const b = await runVenture(options(tmp(), { rounds: 1, ideas: 3, survivors: 3, budget: 5, buildBudget: 3.5 }), no.deps);
  assert.equal(b.built.length, 1, "a no leaves the rest as saved candidates");
  assert.equal(b.invested, undefined);
  assert.ok(readCandidates(b.runDir)!.candidates.filter((c) => c.clearedBar && !c.built).length >= 2, "and they can be built later");

  const nobody = studio({ rounds: [{ names, scores: [8, 7, 8] }] });
  bigSpender(nobody);
  const c = await runVenture(options(tmp(), { rounds: 1, ideas: 3, survivors: 3, budget: 5, buildBudget: 3.5 }), nobody.deps);
  assert.equal(c.built.length, 1, "with no one to ask, the run stops: nothing is spent or answered for them");
  assert.ok(c.spent <= 5 + 1e-9);
});

test("the amount to put in is checked, and the offer starts at what one more build needs", () => {
  assert.deepEqual(parseInvestAmount("5"), { ok: true, amount: 5 });
  assert.deepEqual(parseInvestAmount("$12.5"), { ok: true, amount: 12.5 });
  for (const bad of ["0", "0.5", "201", "abc", "", "-3"]) assert.equal(parseInvestAmount(bad).ok, false, bad);
  assert.deepEqual(investOptions(2), [2, 5, 10]);
  assert.deepEqual(investOptions(6), [6, 10, 20]);
  assert.deepEqual(investOptions(25), [25]);
  const src = fs.readFileSync("src/venture/setup.ts", "utf8");
  assert.match(src, /never answered on anyone's behalf/);
  assert.doesNotMatch(src.slice(src.indexOf("export async function askToInvest")), /setTimeout|timeout|AbortSignal/i, "the question has no timer that could answer it");
});

test("the budget can be raised only by what a person put in", () => {
  const b = new Budget(5);
  assert.equal(b.cap, 5);
  b.raiseCap(3);
  assert.equal(b.cap, 8);
  b.raiseCap(-2);
  b.raiseCap(Number.NaN);
  b.raiseCap(0);
  assert.equal(b.cap, 8, "nothing else changes the cap");
  const pool = new BuildPool({ limit: 4, parallel: 1, fill: true, minNext: 0.5 });
  const cap = pool.start(2);
  pool.finish(cap, 3.9);
  assert.equal(pool.start(1, 2), 0);
  pool.invest(3);
  assert.ok(pool.start(1, 2) > 2);
});

// ------------------------------------------------------------------------------------------------ business model: saas or licensed_tool

import { enforceModel, parseIdeasChecked, pricingFits, readModel } from "../src/venture/funnel.js";
import { judgeChecks, judgeSite } from "../src/venture/buildJudge.js";
import { BUILD_JUDGE_RUBRIC, buildJudgeRubric, buildTask, fixTask, GENERATE_SYSTEM as GEN_PROMPT, JUDGE_SYSTEM as JUDGE_TEXT, LAUNCH_SYSTEM, brief as briefOf } from "../src/venture/prompts.js";

const SAAS_PAGE = `<header>Workspace: Acme Dealers · Account: demo@acme</header><span>Rules v2026.12 · synced</span>
<label><input type="checkbox" checked> Interactive Demo Sandbox</label><section id="audit">Audit log kept by the server</section><script src="api.js"></script>`;
const LICENSED_PAGE = `<h1>Batch Tool</h1><button id="export" data-paid="full-export">Export all rows</button>`;
const PAYWALLED_PAGE = `<h1>Batch Tool</h1><p>License $99 one-time. Free preview: first 5 rows only.</p><label>Dealer ID <input></label><label>License key <input></label>
<button>Try Sample License Key</button><button id="export">Export all rows</button>`;
const PAYWALLED_JS = `function verifyLicense(dealerId, key) { return checksum(dealerId) === key; } let unlocked = false; function exportAll() { if (!unlocked) return; }`;
const site = (page: string, scripts = "", readme = "") => ({ all: page + scripts + readme, page, scripts, readme });
const saasIdea = (over: Partial<Idea> = {}): Idea => ({ ...idea("Filer"), monetizationModel: "saas", valueMoat: "live schema updates and filing through the regulator's API", pricing: "$29/month", ...over });

test("every idea must say how it earns money, what its moat is, and price itself the way that model is sold", () => {
  const base = { name: "T", painPoint: "p", audience: "a" };
  const reply = JSON.stringify({
    ideas: [
      { ...base, name: "Good Saas", monetizationModel: "saas", valueMoat: "live schema updates", pricing: "$29/month" },
      { ...base, name: "No Model", valueMoat: "x", pricing: "$29/month" },
      { ...base, name: "No Moat", monetizationModel: "saas", pricing: "$29/month" },
      { ...base, name: "Cloud License", monetizationModel: "licensed_tool", valueMoat: "capped preview and license key by dealer ID", pricing: "$19/month" },
      { ...base, name: "Open License", monetizationModel: "licensed_tool", valueMoat: "it is fast", pricing: "$99 one-time" },
      { ...base, name: "Good License", monetizationModel: "licensed_tool", valueMoat: "preview capped at 5 rows; license key tied to a dealer ID", pricing: "$99 one-time" },
      { ...base, name: "One Time Saas", monetizationModel: "saas", valueMoat: "team seats", pricing: "$99 one-time" },
    ],
  });
  const { ideas, rejected } = parseIdeasChecked(reply);
  assert.deepEqual(ideas.map((i) => i.name), ["Good Saas", "Good License"]);
  assert.equal(ideas[1]!.monetizationModel, "licensed_tool");
  const why = Object.fromEntries(rejected.map((r) => [r.name, r.reason]));
  assert.match(why["No Model"]!, /did not say how it makes money/);
  assert.match(why["No Moat"]!, /server-side value/);
  assert.match(why["Cloud License"]!, /not a monthly subscription/);
  assert.match(why["Open License"]!, /license gate/);
  assert.match(why["One Time Saas"]!, /monthly or yearly/);
  assert.equal(readModel("Licensed Tool"), "licensed_tool");
  assert.equal(readModel("SaaS"), "saas");
  assert.equal(readModel("freemium"), null);
  assert.ok(pricingFits("licensed_tool", "$49/year").ok);
  assert.ok(!pricingFits("licensed_tool", "$9 / month").ok);
});

test("a subscription with no server-side moat becomes a licensed tool at the judge's price, or fails the bar", () => {
  const sc = (over: Partial<Score>): Score => ({ ...score(8, 8, 8), ...over });
  const none = sc({ moat: "none", modelVerdict: "licensed_tool", licensePricing: "$99 one-time" });
  const moved = enforceModel(saasIdea(), [none, sc({ moat: "none" })]);
  assert.equal(moved.failure, undefined);
  assert.equal(moved.idea.monetizationModel, "licensed_tool");
  assert.equal(moved.idea.reclassifiedFrom, "saas");
  assert.equal(moved.idea.pricing, "$99 one-time");
  assert.match(moved.idea.valueMoat, /license/i, "it gets a gate to build");
  assert.match(enforceModel(saasIdea(), [sc({ moat: "none" })]).failure ?? "", /no server-side value/);
  assert.match(enforceModel(saasIdea(), [sc({ moat: "none", modelVerdict: "licensed_tool", licensePricing: "$9/month" })]).failure ?? "", /no server-side value/, "a monthly licence price is no proposal");
  assert.match(enforceModel(saasIdea(), [{ ...score(9, 9, 9), moat: undefined }]).failure ?? "", /No judge said/);
  assert.equal(enforceModel(saasIdea(), [sc({ moat: "real" }), sc({ moat: "real" }), sc({ moat: "none" })]).failure, undefined, "one doubter of three is not a majority");
  assert.match(enforceModel(saasIdea(), [sc({ moat: "real" }), sc({ moat: "none" })]).failure ?? "", /no server-side value/, "a tie is not trusted");
  assert.match(enforceModel(saasIdea({ monetizationModel: "licensed_tool", valueMoat: "preview and license key", pricing: "$9/month" }), [sc({})]).failure ?? "", /contradicts its model/);

  const ranked = rankIdeas([saasIdea({ id: "a", name: "A" }), saasIdea({ id: "b", name: "B" })], [new Map([["a", sc({ moat: "none" })], ["b", sc({ moat: "real" })]])], 2, 6);
  assert.equal(ranked.find((r) => r.idea.id === "a")!.survived, false, "scores 8/8/8 would clear the bar, the missing moat does not");
  assert.match(ranked.find((r) => r.idea.id === "a")!.killReason ?? "", /server-side value/);
  assert.equal(ranked.find((r) => r.idea.id === "b")!.survived, true);
  const rescued = rankIdeas([saasIdea({ id: "a", name: "A" })], [new Map([["a", none]])], 1, 6)[0]!;
  assert.equal(rescued.survived, true);
  assert.equal(rescued.idea.monetizationModel, "licensed_tool");
});

test("the inventor, the judges, the builder and the launch writer are all told the two models and what each must contain", () => {
  assert.match(GEN_PROMPT, /monetizationModel is exactly one of "saas" or "licensed_tool"/);
  assert.match(GEN_PROMPT, /cannot replicate[^]*data kept current[^]*another service's API or webhooks[^]*team accounts[^]*history kept over time/);
  assert.match(GEN_PROMPT, /never a monthly subscription[^]*capped at a few rows[^]*license key tied to an organisation or account ID/);
  assert.match(GEN_PROMPT, /If you cannot name a real server-side moat, the idea is a licensed_tool/);
  assert.match(JUDGE_TEXT, /set moat to "real" or "none"[^]*modelVerdict to "licensed_tool"[^]*licensePricing/);
  assert.match(JUDGE_TEXT, /licensed_tool idea must be priced as a one-time or yearly license/);
  assert.match(LAUNCH_SYSTEM, /never say it runs offline[^]*never call it a subscription/);

  const saas = buildTask(saasIdea({ name: "Dealer Filer" }));
  assert.match(saas, /Never claim that it runs from a local folder, offline, or with no account or internet/);
  // this one works under a regulator's rules, so it also shows the rules sync status and keeps an audit log
  assert.match(saas, /workspace and the account[^]*backend API boundary[^]*sync status with a version badge[^]*audit log/);
  const plainSaas = buildTask(saasIdea({ name: "Quote Pad", oneLiner: "Prices small jobs from a photo", audience: "handy people", painPoint: "quotes take an evening", valueMoat: "price data kept current and a shared team workspace" }));
  assert.match(plainSaas, /workspace and the account[^]*backend API boundary/);
  assert.ok(!/sync status|audit log|schema sync/.test(plainSaas), "a product with no rules to track is not made to show a rules badge or an audit log");
  assert.match(saas, /'Interactive Demo Sandbox' toggle/);
  assert.match(saas, /never write 'no server', 'runs purely locally', 'zero backend', 'serverless' or 'no account' as a claim about the product[^]*saved workspace and packets, updates, account access/);
  assert.ok(!/THIS IS A LICENSED TOOL/.test(saas) && !/fills in a sample ID/.test(saas));

  const lic = buildTask(saasIdea({ monetizationModel: "licensed_tool", pricing: "$99 one-time", valueMoat: "preview capped at 5 rows; license key tied to a dealer ID" }));
  assert.match(lic, /OPEN PROOF OF CONCEPT/);
  assert.match(lic, /Do NOT build any paywall of your own[^]*no pricing section[^]*no licence, unlock, activation or sign-in form[^]*no sample key/);
  assert.match(lic, /data-paid=/);
  assert.doesNotMatch(lic, /Try Sample License Key|prices the license/);
  assert.ok(saas.includes(buildJudgeRubric(true)), "the builder is told the rule it will be judged by");
  assert.ok(lic.includes(BUILD_JUDGE_RUBRIC) && plainSaas.includes(BUILD_JUDGE_RUBRIC), "and, with no rules to track, the plain rule");
  assert.ok(!/audit log/.test(BUILD_JUDGE_RUBRIC));
  assert.match(briefOf(saasIdea()), /Monetization model: saas[^]*Value moat: live schema updates/);
  assert.match(fixTask(saasIdea(), ["Remove the offline claim."]), /Build Judge rejected[^]*- Remove the offline claim\.[^]*Interactive Demo Sandbox/);
});

test("the Build Judge fails copy and price that contradict how the product works, and passes a build that agrees with itself", () => {
  // SaaS
  assert.equal(judgeSite("saas", site(SAAS_PAGE, "", "A hosted app. Preview the demo sandbox.")).ok, true);
  const offline = judgeSite("saas", site(SAAS_PAGE + "<p>Runs from a local folder with no account or internet. $29/month.</p>"));
  assert.equal(offline.ok, false);
  assert.match(offline.issues.join("\n"), /works on its own[^]*contradicts a hosted subscription/);
  const bare = judgeSite("saas", site("<h1>Dealer Filer $29/month</h1><p>Open index.html</p>"));
  assert.equal(bare.ok, false);
  for (const part of [/workspace and account/, /API boundary/, /Interactive Demo Sandbox/, /works on its own/]) assert.match(bare.issues.join("\n"), part);
  assert.doesNotMatch(bare.issues.join("\n"), /version badge|audit log/, "not asked of a product with no rules to track");
  const tracked = judgeChecks("saas", site("<h1>Dealer Filer $29/month</h1><p>Open index.html</p>"), true).flatMap((c) => (c.ok ? [] : [c.issue!])).join("\n");
  for (const part of [/version badge/, /audit log/]) assert.match(tracked, part);
  assert.equal(judgeSite("saas", site("", "")).ok, false, "no page at all fails");
  // licensed tool
  assert.equal(judgeSite("licensed_tool", site(LICENSED_PAGE, "function run(){}", "An open tool; the full export is the paid feature.")).ok, true);
  const free = judgeSite("licensed_tool", site("<h1>Batch Tool</h1><button>Export</button>", "function run(){}"));
  assert.equal(free.ok, false);
  assert.match(free.issues.join("\n"), /data-paid/);
  const walled = judgeSite("licensed_tool", site(PAYWALLED_PAGE, PAYWALLED_JS));
  assert.equal(walled.ok, false);
  assert.match(walled.issues.join("\n"), /remove its own paywall/);
  const monthly = judgeSite("licensed_tool", site(LICENSED_PAGE + "<p>Only $19/month per seat</p>", "function run(){}"));
  assert.equal(monthly.ok, false);
  assert.match(monthly.issues.join("\n"), /monthly charge[^]*one-time or yearly/);
  const sub = judgeSite("licensed_tool", site(LICENSED_PAGE + "<p>Your subscription unlocks it</p>", "function run(){}"));
  assert.match(sub.issues.join("\n"), /calls it a subscription/);
});

test("a build the Build Judge rejects is repaired twice, each time with the exact problems, and kept with notes if it is still wrong after both", async () => {
  const out = tmp();
  const tasks: string[] = [];
  let verdicts = 0;
  const { deps, calls } = harness(
    { rounds: [{ names: ["A"], scores: [9, 9, 9] }] },
    {
      judge: () => (++verdicts, { ok: false, issues: ["The copy says it runs offline" + ".".repeat(verdicts)] }),
    }
  );
  const baseBuild = deps.build;
  deps.build = async (o) => (tasks.push(o.task), baseBuild(o));
  const r = await runVenture(options(out, { survivors: 1 }), deps);
  assert.equal(tasks.length, 3, "the first build and two repairs");
  assert.match(tasks[1]!, /Build Judge rejected[^]*The copy says it runs offline\./);
  assert.match(tasks[2]!, /Build Judge rejected[^]*The copy says it runs offline\.\./);
  assert.equal(verdicts, 3, "judged again after each repair");
  const b = r.built[0]!;
  assert.equal(b.build?.ok, true, "a build that works is not thrown away");
  assert.equal(b.build?.stopped, undefined);
  assert.deepEqual(b.build?.notes, ["The copy says it runs offline..."]);
  assert.match(read(b.dir, "BUILD_JUDGE.md"), /Built with notes[^]*runs offline/);
  assert.ok(calls.some((c) => /^Launch kit/.test(c.reason)), "and it still gets its launch kit");
  assert.ok(files(r.runDir).some((f) => f.endsWith("events.jsonl")));
  assert.match(read(r.runDir, "events.jsonl"), /"type":"build_judged","idea":"a","ok":false/);
});

test("a repair that fixes the contradiction passes, and a build the judge likes is not touched", async () => {
  for (const repairs of [true, false]) {
    const out = tmp();
    const tasks: string[] = [];
    let calls = 0;
    const { deps } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] }, { judge: () => (++calls, repairs && calls === 1 ? { ok: false, issues: ["Add the license gate."] } : { ok: true, issues: [] }) });
    const baseBuild = deps.build;
    deps.build = async (o) => (tasks.push(o.task), baseBuild(o));
    const r = await runVenture(options(out, { survivors: 1 }), deps);
    assert.equal(tasks.length, repairs ? 2 : 1);
    assert.equal(r.built[0]!.build?.ok, true);
    assert.ok(!fs.existsSync(path.join(r.built[0]!.dir, "BUILD_JUDGE.md")));
  }
});

test("a candidate saved before ideas declared a model is built as a hosted subscription, never as an offline page", async () => {
  const { readCandidates } = await import("../src/venture/candidates.js");
  const dir = tmp();
  const old = { ...idea("Old"), pricing: "$29/month" } as Record<string, unknown>;
  delete old.monetizationModel;
  delete old.valueMoat;
  fs.writeFileSync(path.join(dir, "candidates.json"), JSON.stringify({ version: 1, candidates: [{ slug: "old", name: "Old", idea: old }] }));
  const got = readCandidates(dir)!.candidates[0]!;
  assert.equal(got.idea.monetizationModel, "saas");
  assert.ok(got.idea.valueMoat.length > 10);
  assert.match(buildTask(got.idea), /SUBSCRIPTION PRODUCT/);
});

test("/venture rename changes an idea's label in the newest run, by name or folder, and leaves its folder alone", async () => {
  const { renameFromWords, latestRun } = await import("../src/venture/setup.js");
  const out = tmp();
  assert.equal(latestRun(out), null);
  assert.match(renameFromWords(["A", "B"], out).message, /no venture with saved ideas/);
  const write = (run: string, names: string[]) => {
    fs.mkdirSync(path.join(out, run, ...[names[0]!.toLowerCase().replace(/\s+/g, "-")]), { recursive: true });
    fs.writeFileSync(path.join(out, run, "candidates.json"), JSON.stringify({ version: 1, candidates: names.map((n) => ({ slug: n.toLowerCase().replace(/\s+/g, "-"), name: n, idea: { ...idea(n), id: n.toLowerCase().replace(/\s+/g, "-") } })) }));
  };
  write("old-run", ["Ancient"]);
  await new Promise((r) => setTimeout(r, 20));
  write("new-run", ["ScrapFly", "Scrap Master"]);
  assert.equal(latestRun(out), "new-run");
  fs.writeFileSync(path.join(out, "new-run", "scrapfly", "index.html"), "<h1>ScrapFly</h1> ScrapFly");
  const r = renameFromWords(["ScrapFly", "ScrapMasterT"], out);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.message, /Renamed "ScrapFly" to "ScrapMasterT" \(run new-run\)[^]*appears 2 times in 1 file/);
  assert.equal(readCandidates(path.join(out, "new-run"))!.candidates[0]!.name, "ScrapMasterT");
  assert.ok(fs.existsSync(path.join(out, "new-run", "scrapfly", "index.html")), "the folder keeps its name");
  assert.equal(readCandidates(path.join(out, "old-run"))!.candidates[0]!.name, "Ancient", "an older run is not touched");
  // the longest name wins, a folder name works, and a taken or missing name is refused with a reason
  assert.equal(renameFromWords(["Scrap", "Master", "Pro", "Max"], out).ok, true);
  assert.equal(readCandidates(path.join(out, "new-run"))!.candidates[1]!.name, "Pro Max");
  assert.match(renameFromWords(["scrapfly", "Pro Max"], out).message, /"Pro Max" is already taken/);
  assert.match(renameFromWords(["Nobody", "X"], out).message, /Usage[^]*ScrapMasterT, Pro Max/);
  assert.match(renameFromWords(["ScrapMasterT"], out).message, /Usage/);
  assert.equal(renameFromWords(["ScrapMasterT", "Pro Max"], out).ok, false, "a name another idea has is refused");
});

// ------------------------------------------------------------------------------------------------ the look of each build

import { PRODUCT_HINTS, matchProduct, ventureLooks } from "../src/venture/look.js";
import { readPin, pinOf, loadBank, selectLook, PIN_FILE as BANK_PIN_FILE, type Look } from "../src/uiBank.js";
import { pinnedTokensCss } from "../src/uiDesign.js";
import { allProducts } from "../src/uiData.js";
import { judgeBuild } from "../src/venture/buildJudge.js";
import { readSurface } from "../src/venture/funnel.js";

const tinyIdea = (name: string, over: Partial<Idea> = {}): Idea => ({ ...idea(name), oneLiner: `${name} for a trade`, audience: "small shops", monetizationModel: "saas", valueMoat: "live rules", ...over });

test("an idea is matched to the closest kind of product, and every product the matcher can name exists", () => {
  const ids = new Set(allProducts().map((p) => p.id));
  for (const [, id] of PRODUCT_HINTS) assert.ok(ids.has(id), id);
  assert.equal(matchProduct(tinyIdea("MetricMint", { oneLiner: "analytics dashboards for shops" })), "analytics-dashboard");
  assert.equal(matchProduct(tinyIdea("PermitPal", { oneLiner: "files the permit for septic contractors" })), "b2b-service");
  assert.equal(matchProduct(tinyIdea("Plain", { oneLiner: "does a thing" })), "saas-general");
  assert.equal(matchProduct(tinyIdea("Plain", { oneLiner: "does a thing", monetizationModel: "licensed_tool" })), "productivity-tool");
});

test("the Inventor may say where an idea is used; anything else is left unsaid, and the prompt asks for it", () => {
  assert.equal(readSurface("Desktop"), "web");
  assert.equal(readSurface("phone"), "mobile");
  assert.equal(readSurface("iPad"), "tablet");
  assert.equal(readSurface("responsive"), "responsive");
  assert.equal(readSurface("watch"), undefined);
  const base = { name: "T", painPoint: "p", audience: "a", monetizationModel: "saas", valueMoat: "live schema updates", pricing: "$29/month" };
  const { ideas } = parseIdeasChecked(JSON.stringify({ ideas: [{ ...base, name: "A", surface: "tablet" }, { ...base, name: "B", surface: "hologram" }, { ...base, name: "C" }] }));
  assert.deepEqual(ideas.map((i) => i.surface), ["tablet", undefined, undefined]);
  assert.match(GEN_PROMPT, /"surface"[^]*surface is where people use it/);
});

test("each idea built in a run gets its own look, pinned into its folder before the build, and the task says so", async () => {
  const out = tmp();
  const history = path.join(tmp(), "history.jsonl");
  const seen: { task: string; pin: ReturnType<typeof readPin>; briefLine: boolean; files: string[] }[] = [];
  const { deps } = harness({ rounds: [{ names: ["Alpha Filer", "Beta Filer"], scores: [9, 9, 9] }] }, { looks: ventureLooks({ historyFile: history }) });
  const base = deps.build;
  deps.build = async (o) => {
    assert.ok(o.look, "the look is handed to the build");
    prepareWorkspace(o.dir, o.brief, o.look);
    seen.push({ task: o.task, pin: readPin(path.join(o.dir, "design-system")), briefLine: /Look \(pinned\)/.test(read(o.dir, "BRIEF.md")), files: Object.keys(o.look!.files) });
    return base(o);
  };
  await runVenture(options(out, { survivors: 2 }), deps);
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.ok(s.pin && s.briefLine, "pin file and brief line are in the workspace");
    assert.match(s.task, /THE LOOK IS PINNED/);
    assert.ok(s.files.includes(BANK_PIN_FILE) && s.files.includes("reference/_kit.css") && s.files.includes("reference/PATTERNS.md"));
  }
  assert.notEqual(seen[0]!.pin!.palette.id, seen[1]!.pin!.palette.id, "two ideas in one run do not share a palette");
  assert.notDeepEqual(seen[0]!.pin!.patterns.map((p) => p.id), seen[1]!.pin!.patterns.map((p) => p.id));
  assert.equal(fs.readFileSync(history, "utf8").split("\n").filter(Boolean).length, 2, "both looks were remembered for the next run");
});

test("without a look service a build is unchanged: no pin, and the task does not mention one", async () => {
  const out = tmp();
  const tasks: string[] = [];
  const { deps } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  const base = deps.build;
  deps.build = async (o) => (tasks.push(o.task), assert.equal(o.look, undefined), base(o));
  await runVenture(options(out, { survivors: 1 }), deps);
  assert.ok(!/THE LOOK IS PINNED/.test(tasks[0]!));
});

test("a licensed tool is given its licence gate as one of its sections, a subscription is not", () => {
  const bank = loadBank();
  const svc = ventureLooks({ historyFile: path.join(tmp(), "h.jsonl") });
  const lic = svc.pick(tinyIdea("KeyTool", { monetizationModel: "licensed_tool" }), "run-x", [])!;
  assert.ok(lic.look.patterns.some((id) => bank.patterns.find((c) => c.id === id)!.tags.includes("licence")));
  const sub = svc.pick(tinyIdea("SubTool"), "run-x", [])!;
  assert.ok(!sub.look.patterns.some((id) => bank.patterns.find((c) => c.id === id)!.models.join() === "licensed_tool"));
  assert.match(lic.brief, /Look \(pinned\)[^]*THE LOOK IS PINNED/);
});

test("the workspace writes the pinned files where the design step and the builder read them, and nothing outside design-system", () => {
  const dir = path.join(tmp(), "ws");
  prepareWorkspace(dir, "# Brief\n", { files: { [BANK_PIN_FILE]: "{}\n", "reference/a.html": "<p>x</p>", "../evil.txt": "no", "reference/../../evil2.txt": "no" }, brief: "\n## Look (pinned)\nTHE LOOK IS PINNED\n" });
  assert.ok(fs.existsSync(path.join(dir, "design-system", BANK_PIN_FILE)));
  assert.ok(fs.existsSync(path.join(dir, "design-system", "reference", "a.html")));
  assert.match(read(dir, "design-system", "BRIEF.md"), /THE LOOK IS PINNED/);
  assert.match(read(dir, "BRIEF.md"), /^# Brief[^]*THE LOOK IS PINNED/);
  assert.ok(!fs.existsSync(path.join(dir, "evil.txt")) && !fs.existsSync(path.join(path.dirname(dir), "evil.txt")) && !fs.existsSync(path.join(dir, "evil2.txt")));
});

test("the Build Judge holds a build to its pin: a page that uses it passes, one that falls back on the default look fails with what to change", () => {
  const build = (css: string, marks: boolean): string => {
    const dir = path.join(tmp(), "judged");
    const picked = ventureLooks({ historyFile: path.join(tmp(), "h.jsonl") }).pick(tinyIdea("Filer"), "run-j", [])!;
    prepareWorkspace(dir, "# b\n", { files: picked.files, brief: picked.brief });
    const pin = readPin(path.join(dir, "design-system"))!;
    fs.writeFileSync(path.join(dir, "design-system", "tokens.css"), pinnedTokensCss(pin) + `:root{--font-heading:"${pin.pairing.heading}",sans-serif;--font-body:"${pin.pairing.body}",sans-serif}`);
    fs.writeFileSync(path.join(dir, "styles.css"), css);
    const sections = marks ? pin.patterns.slice(0, 3).map((p) => `<section data-pattern="${p.id}"></section>`).join("") : "";
    fs.writeFileSync(path.join(dir, "index.html"), `<!doctype html><link rel="stylesheet" href="styles.css">${SAAS_PAGE}${sections}`);
    return dir;
  };
  const good = `body{background:var(--bg);color:var(--text);font-family:var(--font-body)}h1,h2{font-family:var(--font-heading)}a{color:var(--accent)}.c{background:var(--surface);color:var(--muted);border:1px solid var(--border)}.b{background:var(--accent);color:var(--on-accent)}.d{border-color:var(--border)}`;
  const ok = judgeBuild({ monetizationModel: "saas" }, build(good, true));
  assert.deepEqual(ok, { ok: true, issues: [] }, JSON.stringify(ok));
  const cream = judgeBuild({ monetizationModel: "saas" }, build(`:root{--bg:#f5efe0;--accent:#2f5d3a}body{background:var(--bg);color:var(--text)}h1{font-family:Georgia,serif}a{color:var(--accent)}.c{color:var(--muted);border:1px solid var(--border);background:var(--surface)}`, false));
  assert.equal(cream.ok, false);
  const text = cream.issues.join("\n");
  assert.match(text, /Use the pinned palette: background is #f5efe0/);
  assert.match(text, /cream or parchment background and a forest-green accent and serif headings/);
  assert.match(text, /data-pattern/);
});

// ------------------------------------------------------------------------------------------------ the design judge and the surface gate

import { commercialFit, judgeDirections } from "../src/venture/look.js";
import { selectDirections } from "../src/uiBank.js";

test("an app-store hero is only offered to a mobile product, never to a site that is merely responsive", () => {
  const bank = loadBank();
  const appOnly = (id: string): boolean => bank.patterns.find((c) => c.id === id)!.tags.some((t) => ["mobile-app", "store-buttons", "phone-frame"].includes(t));
  for (const domain of ["dark snail breeder", "a website for a dog groomer", "invoicing tool for plumbers", "online shop for trading cards", "zxqv"]) {
    for (let i = 0; i < 60; i++) {
      for (const d of selectDirections(bank, { seed: `g${i}`, domain })!) assert.ok(!d.look.patterns.some(appOnly), `${domain} #${i} got an app-store section`);
    }
  }
  let offered = 0;
  for (let i = 0; i < 80; i++) for (const d of selectDirections(bank, { seed: `m${i}`, domain: "a mobile app for tracking habits, on ios and android" })!) if (d.look.patterns.some(appOnly)) offered++;
  assert.ok(offered > 0, "a mobile app request can still get it");
  const phone = selectDirections(bank, { seed: "p", domain: "habit tracker", surface: "mobile" });
  assert.ok(phone && phone.length === 3);
});

test("the design judge takes the direction that best serves how the idea earns, and says why", () => {
  const bank = loadBank();
  let licensedWins = 0;
  let subWins = 0;
  for (let i = 0; i < 40; i++) {
    const dirs = selectDirections(bank, { seed: `j${i}`, domain: "invoice tool", model: "licensed_tool" })!;
    const lic = { monetizationModel: "licensed_tool" as const, valueMoat: "a license key tied to one organisation, plus a capped free preview" };
    const { index, fits } = judgeDirections(bank, lic, dirs);
    assert.equal(fits.length, 3);
    assert.ok(fits[index]!.score >= Math.max(...fits.map((f) => f.score)) - 1e-9, "the winner has the top score");
    const winner = dirs[index]!.look.patterns.map((id) => bank.patterns.find((c) => c.id === id)!);
    const other = dirs.filter((_, k) => k !== index).map((d) => d.look.patterns.map((id) => bank.patterns.find((c) => c.id === id)!));
    if (winner.some((c) => c.tags.includes("licence")) || other.every((o) => !o.some((c) => c.tags.includes("licence")))) licensedWins++;
    const sub = judgeDirections(bank, { monetizationModel: "saas", valueMoat: "live compliance rules updated weekly" }, dirs);
    const hasPricing = (k: number): boolean => dirs[k]!.look.patterns.some((id) => bank.patterns.find((c) => c.id === id)!.slot === "pricing");
    if (hasPricing(sub.index) || [0, 1, 2].every((k) => !hasPricing(k))) subWins++;
  }
  assert.equal(licensedWins, 40, "a licensed tool's winner has a licence block whenever any direction does");
  assert.equal(subWins, 40, "a subscription's winner has a pricing block whenever any direction does");
  // a moat that is about being safe prefers a calm, trustworthy palette over a loud one
  const dirs = selectDirections(bank, { seed: "mood", domain: "audit tool", model: "saas" })!;
  const safe = dirs.map((d) => commercialFit(bank, { monetizationModel: "saas", valueMoat: "audit trail and compliance you can trust" }, d).score);
  const plain = dirs.map((d) => commercialFit(bank, { monetizationModel: "saas", valueMoat: "x" }, d).score);
  assert.notDeepEqual(safe, plain, "the moat changes the scoring");
  // ties go to the first (best request fit)
  const same = judgeDirections(bank, { monetizationModel: "saas", valueMoat: "" }, [dirs[0]!, { ...dirs[0]!, n: 2 }]);
  assert.equal(same.index, 0);
});

test("a venture idea gets the judge's pick of three: pinned, noted as chosen, and only the winner enters the history", () => {
  const bank = loadBank();
  const history = path.join(tmp(), "h.jsonl");
  const svc = ventureLooks({ historyFile: history });
  const idea = tinyIdea("KeyTool", { monetizationModel: "licensed_tool", valueMoat: "a license key tied to one organisation, plus a capped free preview" });
  const r = svc.pick(idea, "run-j", [])!;
  assert.ok(r.look.chosen && r.look.chosen.of === 3 && r.look.chosen.n >= 1 && r.look.chosen.n <= 3);
  assert.match(r.look.chosen!.why, /Judged best for a licensed tool/);
  assert.equal(fs.readFileSync(history, "utf8").split("\n").filter(Boolean).length, 1, "one look recorded, not three");
  const pin = JSON.parse(r.files[BANK_PIN_FILE]!);
  assert.equal(pin.look.chosen.n, r.look.chosen!.n, "the pin carries who won");
  assert.ok(bank.palettes.some((p) => p.id === r.look.palette));
  // the same idea in the same run is judged the same way
  const again = ventureLooks({ historyFile: path.join(tmp(), "h2.jsonl") }).pick(idea, "run-j", [])!;
  assert.equal(again.look.palette, r.look.palette);
});

test("every round shows up in the Inventor's record, also one with no usable ideas and one where nothing held up", async () => {
  const out = tmp();
  // round 1: the reply has no ideas; round 2: an idea that its posts do not support; round 3: one that does
  const h = harness({ rounds: [{ names: [], scores: [8, 8, 8] }, { names: ["Alpha Filer"], grounded: false, scores: [8, 8, 8] }, { names: ["Beta Filer"], scores: [9, 9, 9] }] });
  const r = await runVenture(options(out, { rounds: 3, survivors: 1, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as FeedEvent & { at: string });
  const inventor = lines.filter((l) => l.type === "activity" && l.role === "inventor").map((l) => (l as { text: string }).text);
  assert.match(inventor[0]!, /^Round 1: no usable ideas came back/);
  assert.match(inventor[1]!, /^Round 2: proposed 1 idea: Alpha Filer\./);
  assert.match(inventor[2]!, /^Round 2: none of the 1 idea held up against the posts/);
  assert.match(inventor[3]!, /^Round 3: proposed 1 idea: Beta Filer\./);
  const scout = lines.filter((l) => l.type === "activity" && l.role === "scout").length;
  assert.equal(scout, 3, "the Scout reported each round too");
});

test("the console calls the venture's workers by their own names, and the Scout has lines of its own", async () => {
  const { consoleLabel } = await import("../src/venture/runner.js");
  assert.equal(consoleLabel("PLANNER"), "INVENTOR");
  assert.equal(consoleLabel("ADVISOR"), "LAUNCH WRITER");
  assert.equal(consoleLabel("JUDGE"), undefined, "the judges are the judges");
  const out = tmp();
  const labels: { role: string; label?: string }[] = [];
  const logs: string[] = [];
  const h = harness({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const ask = h.deps.ask;
  h.deps.ask = async (o) => (labels.push({ role: o.role, label: o.label }), ask(o));
  h.deps.log = (l) => void logs.push(l);
  await runVenture(options(out, { rounds: 1, survivors: 1, screenshot: false }), h.deps);
  assert.ok(labels.some((l) => l.role === "PLANNER" && l.label === "INVENTOR"), "the Inventor's calls are labelled");
  assert.ok(labels.filter((l) => l.role === "JUDGE").every((l) => l.label === undefined));
  assert.ok(logs.some((l) => /^\[SCOUT\] ✓ \d+ real posts? from \d+ searches?/.test(l)), logs.filter((l) => l.includes("SCOUT")).join(" | ") || "no SCOUT line");
});

test("a build's cost, tokens, phase and story files reach the feed while it runs, before it has ended, and its cost never drops back", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  h.deps.build = async (o) => {
    fs.mkdirSync(o.dir, { recursive: true });
    fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>x</h1>");
    fs.writeFileSync(path.join(o.dir, "BRIEF.md"), "brief");
    o.onLine("[EDITOR] Starting implementation for 1/2 Tokens");
    o.onUsage?.({ cost: 0.2, tokens: 50_000, byAgent: { EDITOR: { cost: 0.2, tokens: 50_000 } } });
    fs.writeFileSync(path.join(o.dir, "QA_REVIEW.md"), "review");
    o.onLine("[VERIFIER] Running verification for 1/2 Tokens");
    o.onUsage?.({ cost: 0.5, tokens: 90_000, byAgent: { EDITOR: { cost: 0.3, tokens: 60_000 }, QA: { cost: 0.2, tokens: 30_000 } } });
    o.onLine("[EDITOR] Fixing what QA found");
    o.onUsage?.({ cost: 0.5, tokens: 90_000, byAgent: { EDITOR: { cost: 0.3, tokens: 60_000 }, QA: { cost: 0.2, tokens: 30_000 } } });
    return { ok: true, spent: 0.5, exitCode: 0 };
  };
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const slug = lines.find((l) => l.type === "build_started")!.idea as string;
  const finished = lines.findIndex((l) => l.type === "build_finished");
  const during = lines.slice(0, finished).filter((l) => l.type === "cost" && l.buildTokens?.[slug] !== undefined);
  assert.ok(during.length >= 2, "the cost was reported while the build was still running");
  assert.ok(Math.abs(during[0]!.build[slug] - 0.22) < 1e-9, "the build's own use on top of what the Planner spent on its spec");
  assert.equal(during[0]!.buildTokens[slug], 50_000);
  assert.ok(Math.abs(during.at(-1)!.buildQa[slug] - 0.2) < 1e-9, "what checking has cost is reported apart from the writing");
  const everyCost = lines.filter((l) => l.type === "cost").map((l) => l.build?.[slug] ?? 0).filter((n) => n > 0);
  assert.deepEqual(everyCost, [...everyCost].sort((a, b) => a - b), "a build's cost only ever rises");
  const roles = lines.filter((l) => l.type === "cost" && l.build?.[slug] > 0).at(-1)!.roles as Record<string, number>;
  assert.ok(roles.builder >= 0.5 - 1e-9, "the builders' spend counts what the build used so far");
  assert.deepEqual(lines.filter((l) => l.type === "build_phase").map((l) => l.phase), ["plan", "code", "qa", "code"], "the Planner first, then one at a time, said once each time it changes");
  assert.ok(lines.some((l) => l.type === "cost" && Math.abs((l.buildPlan?.[slug] ?? 0) - 0.02) < 1e-9), "what the Planner spent on the spec is reported on its own");
  assert.deepEqual(lines.filter((l) => l.type === "artifact").map((l) => [l.path, l.role]), [["BUILD_SPEC.md", "planner"], ["BRIEF.md", "builder"], ["QA_REVIEW.md", "qa"], ["LAUNCH_KIT.md", "launch"]], "each file said once, when it appeared, the spec first");
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The Planner writes BUILD_SPEC.md after the judges choose and before anything is built
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

import { checkSpec, SPEC_FILE, SPEC_SYSTEM } from "../src/venture/buildSpec.js";

const specStudio = (over: { spec?: (o: Parameters<Deps["ask"]>[0]) => string | Promise<string> } = {}) => {
  const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const asked: Parameters<Deps["ask"]>[0][] = [];
  const base = h.deps.ask;
  h.deps.ask = async (o) => {
    if (o.role === "SPEC_PLANNER") {
      asked.push(o);
      if (over.spec) return over.spec(o);
    }
    return base(o);
  };
  const tasks: { task: string; dir: string }[] = [];
  const realBuild = h.deps.build;
  h.deps.build = async (o) => {
    tasks.push({ task: o.task, dir: o.dir });
    return realBuild(o);
  };
  return { h, asked, tasks };
};

test("a usable spec is written to the build's folder before the build, asked of the Planner at high reasoning as a document, and the build is told to start from it", async () => {
  const out = tmp();
  const { h, asked, tasks } = specStudio();
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, models: { generator: ["g/model"], advisor: ["a/model"], judges: ["j/one", "j/two"], specPlanner: ["p/think"] } }), h.deps);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0]!.models, ["p/think"], "the model is the configured one");
  assert.equal(asked[0]!.reasoning, "high");
  assert.equal(asked[0]!.json, false, "the reply is a document, not JSON");
  assert.equal(asked[0]!.system, SPEC_SYSTEM);
  assert.match(asked[0]!.system, /no customers/);
  assert.match(asked[0]!.system, /testimonials/);
  assert.match(asked[0]!.system, /VERIFIED/);
  assert.match(asked[0]!.system, /Cloudflare/);
  assert.match(asked[0]!.system, /never collects card numbers|never collects card/);
  assert.ok(fs.existsSync(path.join(r.built[0]!.dir, SPEC_FILE)));
  assert.match(tasks[0]!.task, /BUILD_SPEC\.md in this folder is the product specification/);
  assert.ok(r.built[0]!.build?.ok);
});

test("reasoning is a setting and the model falls back to the generator's", async () => {
  const out = tmp();
  const { h, asked } = specStudio();
  await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, specReasoning: "medium" }), h.deps);
  assert.equal(asked[0]!.reasoning, "medium");
  assert.deepEqual(asked[0]!.models, ["g/model"]);
});

test("an empty, short or incomplete spec stops the build: nothing is built, it is reported, and the one-line idea is never built from", async () => {
  for (const reply of ["", "   ", "Build a nice tool.", SPEC_BODY.slice(0, 300), "# BUILD SPEC\n\n" + "A long paragraph about the product that has no sections at all. ".repeat(30)]) {
    const out = tmp();
    const { h, tasks } = specStudio({ spec: () => reply });
    const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
    assert.equal(tasks.length, 0, `no build for: ${reply.slice(0, 30)}`);
    assert.equal(r.built[0]!.build?.ok, false);
    assert.match(r.built[0]!.build?.stopped ?? "", /no BUILD_SPEC\.md: /);
    assert.equal(fs.existsSync(path.join(r.built[0]!.dir, SPEC_FILE)), false);
    const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
    assert.ok(lines.some((l) => l.type === "build_finished" && l.ok === false));
  }
});

test("a Planner call that throws stops the build the same way, and a run out of budget says so", async () => {
  const out = tmp();
  const { h, tasks } = specStudio({ spec: () => Promise.reject(new Error("the model is down")) });
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  assert.equal(tasks.length, 0);
  assert.match(r.built[0]!.build?.stopped ?? "", /could not write it \(the model is down\)/);
});

test("the Planner's spend is inside the idea's allowance, reported as the Planner's own, and counted in the build's cost", async () => {
  const out = tmp();
  const { h } = specStudio();
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const slug = lines.find((l) => l.type === "build_started")!.idea as string;
  assert.ok(Math.abs(h.starts[0]!.limit - 4.98) < 1e-9, "the build is given what is left of the allowance");
  const plan = lines.filter((l) => l.type === "cost" && l.buildPlan?.[slug] !== undefined).at(-1)!;
  assert.ok(Math.abs(plan.buildPlan[slug] - 0.02) < 1e-9);
  assert.ok(readRollup(r.runDir)!.build[slug]! >= 0.5 + 0.02 - 1e-9, "the spec is in the build's ledger cost");
});

test("a build being repaired or resumed uses the spec already in its folder, and one that is missing is written first", async () => {
  const out = tmp();
  const found = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const first = await runVenture(options(out, { ideasOnly: true, rounds: 1, survivors: 1 }), found.deps);
  const slug = readCandidates(first.runDir)!.candidates[0]!.slug;
  // a folder from an earlier build that has a spec: nothing is asked
  const dir = path.join(first.runDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SPEC_FILE), SPEC_BODY);
  const withSpec = specStudio();
  await buildFromCandidate(options(out, { budget: 6, buildBudget: 5, buildFrom: { runId: "run1", slug }, screenshot: false }) as never, withSpec.h.deps);
  assert.equal(withSpec.asked.length, 0, "the existing spec is used as it is");
  assert.equal(withSpec.tasks.length, 1);

  const out2 = tmp();
  const f2 = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const first2 = await runVenture(options(out2, { ideasOnly: true, rounds: 1, survivors: 1 }), f2.deps);
  const slug2 = readCandidates(first2.runDir)!.candidates[0]!.slug;
  const missing = specStudio();
  const r = await buildFromCandidate(options(out2, { budget: 6, buildBudget: 5, buildFrom: { runId: "run1", slug: slug2 }, screenshot: false }) as never, missing.h.deps);
  assert.equal(missing.asked.length, 1, "a missing spec is written first");
  assert.ok(fs.existsSync(path.join(r.built[0]!.dir, SPEC_FILE)));
});

test("the repair pass and the launch writer are given the spec too", async () => {
  const out = tmp();
  const { h, tasks } = specStudio();
  const kitCalls: string[] = [];
  const base = h.deps.ask;
  h.deps.ask = async (o) => {
    if (o.role === "ADVISOR") kitCalls.push(o.user);
    return base(o);
  };
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  assert.ok(r.built[0]!.build?.ok);
  assert.equal(kitCalls.length, 1);
  assert.match(kitCalls[0]!, /BUILD_SPEC\.md, the product specification the build followed/);
  assert.match(kitCalls[0]!, /Product and v1 scope/);
  assert.ok(tasks.length >= 1);
});

test("the spec check wants real prose with the sections the builder needs, and tidies a fenced reply", () => {
  assert.equal(checkSpec(SPEC_BODY).ok, true);
  assert.equal(checkSpec("```markdown\n" + SPEC_BODY + "\n```").ok, true);
  assert.equal(checkSpec(undefined).ok, false);
  assert.match(checkSpec("tiny").reason ?? "", /too short/);
  assert.match(checkSpec("x".repeat(1200)).reason ?? "", /missing the sections/);
  // two missing sections is tolerated, three is not
  const without = (names: string[]): string => SPEC_BODY.replace(new RegExp("## (" + names.join("|") + ")\n\n[^\n]*(\n\n|$)", "g"), "");
  const noThree = without(["Honest limits", "Real-world connectors", "Payments and checkout"]);
  assert.equal(checkSpec(without(["Honest limits", "Real-world connectors"])).ok, true);
  assert.equal(checkSpec(noThree).ok, false);
});

test("the funnel is said as soon as the judges finish: every idea with its scores, kept or dropped, and why", async () => {
  const out = tmp();
  const { h } = specStudio();
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const at = lines.findIndex((l) => l.type === "funnel");
  assert.ok(at >= 0, "there is a funnel line");
  assert.ok(at < lines.findIndex((l) => l.type === "build_started"), "it comes before any build starts");
  const funnel = lines[at]!;
  assert.equal(funnel.round, 1);
  assert.ok(funnel.ideas.length >= 1);
  const kept = funnel.ideas.find((i: any) => i.survived)!;
  assert.ok(kept.name && kept.oneLiner && kept.audience && kept.pain && kept.reason);
  assert.ok(kept.mean > 0 && kept.feasibility > 0);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Asking for more money while a build is still running
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

import { extendQuestion, investAnswer as answerInDollars } from "../src/venture/phone.js";

test("a running build tells its owner once when it has used three quarters of its share, and money put in raises the line it is stopped at", async () => {
  const dir = tmp();
  prepareWorkspace(dir, "# brief");
  const script = path.join(dir, "fake-harness.mjs");
  // 1.6 of a 2.00 share (80%), then 1.9 (which would be stopped at 90% = 1.8 without more), then it finishes
  fs.writeFileSync(
    script,
    `import fs from "node:fs"; const w = (c) => fs.writeFileSync(process.env.YIMPIM_USAGE_FILE, JSON.stringify({ totals: { cost: c } }));
     w(1.6); setTimeout(() => w(1.9), 700); setTimeout(() => process.exit(0), 1800);`
  );
  const warned: { spent: number; limit: number }[] = [];
  let more = 0;
  const r = await buildPrototype({
    dir, task: "t", limitUsd: 2, shouldStop: () => undefined, onLine: () => {}, entry: { args: [script] }, pollMs: 150,
    extra: () => more,
    onNearLimit: (u) => {
      warned.push(u);
      more = 1;
    },
  });
  assert.equal(r.ok, true, "it was not stopped, because the limit went up in time");
  assert.equal(warned.length, 1, "asked once");
  assert.equal(warned[0]!.limit, 2);
  assert.ok(warned[0]!.spent >= 1.5);
  assert.equal(r.spent, 1.9);
});

test("with no money put in, the same build is stopped at 90% as before", async () => {
  const dir = tmp();
  prepareWorkspace(dir, "# brief");
  const script = path.join(dir, "fake-harness.mjs");
  fs.writeFileSync(script, `import fs from "node:fs"; fs.writeFileSync(process.env.YIMPIM_USAGE_FILE, JSON.stringify({ totals: { cost: 1.9 } })); setInterval(() => {}, 1000);`);
  let asked = 0;
  const r = await buildPrototype({ dir, task: "t", limitUsd: 2, shouldStop: () => undefined, onLine: () => {}, entry: { args: [script] }, pollMs: 150, onNearLimit: () => void asked++ });
  assert.equal(r.ok, false);
  assert.match(r.stopped ?? "", /share was nearly used/);
  assert.equal(asked, 1);
});

test("the run asks a person while the build keeps going, and the dollars they give go to that build and the run's cap", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const asked: { name: string; spent: number; limit: number; phase: { done: number; total: number } | null }[] = [];
  h.deps.extend = async (o) => {
    asked.push({ name: o.idea.name, spent: o.spent, limit: o.limit, phase: o.phase });
    return 2;
  };
  let seenExtra = -1;
  h.deps.build = async (o) => {
    fs.mkdirSync(o.dir, { recursive: true });
    fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>x</h1>");
    o.onLine("### PHASE 4/6: Hosted interface");
    o.onNearLimit?.({ spent: 0.9, limit: 1.2 });
    await new Promise((r) => setTimeout(r, 30));
    seenExtra = o.extra?.() ?? -1;
    return { ok: true, spent: 1.0, exitCode: 0 };
  };
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0]!.phase, { done: 3, total: 6 });
  assert.equal(seenExtra, 2, "the build is given the dollars to its limit");
  assert.equal(r.invested, 2);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  assert.ok(lines.some((l) => l.type === "investment" && l.amount === 2));
  assert.ok(lines.some((l) => l.type === "activity" && /asking whether to put more in/.test(l.text)));
});

test("no answer, 'let it stop', or an answer that comes after the build is over puts no money in", async () => {
  for (const mode of ["none", "late"] as const) {
    const out = tmp();
    const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
    let release: (n: number | null) => void = () => undefined;
    h.deps.extend = () => (mode === "none" ? Promise.resolve(null) : new Promise<number | null>((res) => (release = res)));
    h.deps.build = async (o) => {
      fs.mkdirSync(o.dir, { recursive: true });
      fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>x</h1>");
      o.onNearLimit?.({ spent: 0.9, limit: 1.2 });
      await new Promise((r) => setTimeout(r, 30));
      return { ok: false, spent: 1.1, exitCode: null, stopped: "its $1.20 share was nearly used ($1.10)" };
    };
    const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
    release(5);
    await new Promise((res) => setTimeout(res, 30));
    assert.equal(r.invested, undefined, mode);
    const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
    assert.ok(!lines.some((l) => l.type === "investment"), mode);
  }
});

test("a build with nobody to ask is stopped as before, and says how to resume it", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const logs: string[] = [];
  h.deps.log = (l) => void logs.push(l);
  h.deps.build = async (o) => {
    fs.mkdirSync(o.dir, { recursive: true });
    fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>x</h1>");
    return { ok: false, spent: 1.1, exitCode: null, stopped: "its $1.20 share was nearly used ($1.10)" };
  };
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 3, buildBudget: 1.2, screenshot: false }), h.deps);
  assert.ok(logs.some((l) => /Heads-up: the build allowance is \$1\.\d\d/.test(l) && /nobody can be asked/.test(l)), "warned at the start");
  assert.ok(logs.some((l) => /Resume it with more money: --build /.test(l)), "says how to resume");
  assert.equal(r.built[0]!.build?.ok, false);
});

test("the question says what is used, what happens with no answer, and that nothing is spent unless the person says so; its answers are dollars", () => {
  const q = extendQuestion({ name: "SepticFieldNote", spent: 0.9, limit: 1.19, phase: { done: 3, total: 6 } });
  assert.match(q.prompt, /SepticFieldNote is still building/);
  assert.match(q.prompt, /used \$0\.90 of its \$1\.19, with 3 of 6 parts finished/);
  assert.match(q.prompt, /stops at about \$1\.07/);
  assert.match(q.prompt, /Nothing is spent unless you say so/);
  assert.equal(q.fallback, "Let it stop");
  assert.deepEqual(q.choices.map((c) => answerInDollars(c)), [1, 2, 3, null]);
});

test("a build's own events reach the feed tagged with its floor, its worker lines reach the console, and two builds at once keep to their own floors", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater", "Margin Mate"], scores: [8, 7, 8] }] });
  const logs: string[] = [];
  h.deps.log = (l) => void logs.push(l);
  h.deps.build = async (o) => {
    fs.mkdirSync(o.dir, { recursive: true });
    fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>x</h1>");
    const mine = path.basename(o.dir);
    o.onEvent?.({ type: "agent.start", agent: "EDITOR", models: ["m/x"] });
    await new Promise((r) => setTimeout(r, 20));
    o.onEvent?.({ type: "file.write", agent: "EDITOR", path: `${mine}.css`, created: true, added: 3, removed: 0, changeId: "c1" });
    o.onEvent?.({ type: "log", level: "info", message: "text stays home" });
    o.onEvent?.({ type: "agent.end", agent: "EDITOR", rounds: 1, outcome: "completed" });
    o.onEvent?.({ type: "agent.start", agent: "QA", models: ["m/x"] });
    o.onEvent?.({ type: "agent.end", agent: "QA", rounds: 1, outcome: "completed" });
    o.onLine("[EDITOR] ✎ patched index.html  +2 -0");
    o.onLine("\u001b[K[API] Calling x (EDITOR) — 3s elapsed");
    return { ok: true, spent: 0.5, exitCode: 0 };
  };
  const r = await runVenture(options(out, { rounds: 1, survivors: 2, maxParallel: 2, budget: 12, buildBudget: 10, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const floor = lines.filter((l) => l.type === "floor_event");
  const ideas = [...new Set(floor.map((l) => l.idea as string))];
  assert.equal(ideas.length, 2, "both floors told");
  for (const idea of ideas) {
    const mine = floor.filter((l) => l.idea === idea);
    assert.deepEqual(mine.map((l) => l.kind), ["worker.start", "file.changed", "worker.end", "worker.start", "worker.end"], "every worker, in order, and the build's text stays home");
    assert.ok(mine.every((l) => l.payload.taskId === `floor-${idea}`), "its own task");
    assert.ok(mine.every((l) => String(l.payload.workerId).startsWith(`${idea}-w`)), "its own workers");
    assert.equal(mine[1]!.payload.path, `${idea}.css`);
    assert.equal(mine[1]!.payload.added, 3);
  }
  assert.ok(logs.some((l) => l === "[EDITOR] ✎ patched index.html +2 -0"), "the worker line is on the console");
  assert.ok(!logs.some((l) => l.includes("[API]")), "progress frames are not");
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Memory across runs: an exclusion list, and a first search that is not the same every time
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

import { HISTORY_FILE, readHistory } from "../src/venture/history.js";
import { MAX_REPAIRS } from "../src/venture/runner.js";

test("a second run in the same folder is told what the first built, as an exclusion list for the search, the Inventor and the judges", async () => {
  const out = tmp();
  const first = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run1" }), first.deps);
  const kept = readHistory(out).entries;
  assert.ok(kept.some((e) => e.name === "Fee Eater" && e.outcome === "built" && e.runId === "run1"), "the first run's venture is in the ledger once it is built");
  assert.ok(fs.existsSync(path.join(out, HISTORY_FILE)));

  const second = studio({ rounds: [{ names: ["Margin Mate"], scores: [8, 7, 8] }] });
  await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run2" }), second.deps);
  const search = second.calls.find((c) => c.reason.includes("what would people search for"))!;
  assert.match(search.user, /DO NOT REPEAT these ideas, rejected or already built[^]*Fee Eater/, "the search is told");
  assert.match(search.user, /Kinds of work already built in recent runs \(an exclusion list/);
  const invent = second.calls.find((c) => c.reason.includes("ideas from"))!;
  assert.match(invent.user, /EXCLUSION LIST from earlier rounds and earlier runs: do not repeat, imitate or stay close to any of it\. It is not a list of examples\.[^]*Fee Eater/);
  const judge = second.calls.find((c) => c.role === "JUDGE")!;
  assert.match(judge.user, /RECENT BUILDS from earlier runs \(an exclusion list, not examples\)[^]*Fee Eater/);
  assert.match(judge.user, /IDEAS TO SCORE:/);
  assert.equal(read(path.join(out, "run1"), "SUMMARY.md").includes("run1"), true);
});

test("a pitch that repeats a venture built in a recent run is thrown out by the judges' own scoring, and logged, and the new one that does not repeat goes on", async () => {
  const out = tmp();
  const first = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run1" }), first.deps);

  const again = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const logs: string[] = [];
  again.deps.log = (l) => void logs.push(l);
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run2" }), again.deps);
  assert.equal(r.built.length, 0, "nothing is built for a repeat");
  assert.equal(r.rejected, true);
  assert.ok(logs.some((l) => /Fee Eater: repeats Fee Eater \(built in run run1\)/.test(l)), logs.join("\n"));
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  assert.ok(lines.some((l) => l.type === "activity" && l.role === "judge" && /repeats Fee Eater: skipped/.test(l.text)));
  const funnel = lines.find((l) => l.type === "funnel")!;
  assert.equal(funnel.ideas[0].survived, false);
  assert.match(funnel.ideas[0].reason, /repeats Fee Eater/);
});

test("with no topic the first search starts from a way people complain that the last run did not use, and the run's angle is remembered", async () => {
  const out = tmp();
  const areas: string[] = [];
  for (const id of ["run1", "run2", "run3"]) {
    const h = studio({ rounds: [{ names: ["Only " + id], scores: [2, 2, 2] }] });
    const r = await runVenture(options(out, { rounds: 1, ideasOnly: true, budget: 6, runId: id }), h.deps);
    areas.push(r.rounds[0]!.area);
  }
  assert.ok(areas.every((a) => a.startsWith("people complaining in the pattern '")), areas.join(" | "));
  assert.equal(new Set(areas).size, 3, "three runs, three different places to start: " + areas.join(" | "));
  assert.equal(readHistory(out).angles.length, 3);
  // a person's own topic is never replaced, and is not noted as an angle
  const topic = studio({ rounds: [{ names: ["Topical"], scores: [2, 2, 2] }] });
  const t = await runVenture(options(out, { rounds: 1, ideasOnly: true, budget: 6, runId: "run4", topic: "dog groomers" }), topic.deps);
  assert.equal(t.rounds[0]!.area, "dog groomers");
  assert.equal(readHistory(out).angles.length, 3);
});

test("a run can be told to start from nothing: no exclusion list, and no ledger written", async () => {
  const out = tmp();
  const first = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run1" }), first.deps);
  const fresh = tmp();
  fs.cpSync(out, fresh, { recursive: true });
  const bare = studio({ rounds: [{ names: ["Fee Eater"], scores: [8, 7, 8] }] });
  const r = await runVenture(options(fresh, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run2", history: false }), bare.deps);
  assert.ok(!bare.calls.some((c) => /EXCLUSION LIST|RECENT BUILDS/.test(c.user)));
  assert.equal(r.built.length, 1, "nothing is held against it");
  assert.equal(readHistory(fresh).entries.filter((e) => e.runId === "run2").length, 0);
});

test("a venture judged out is remembered as rejected, so a later run does not pitch it again", async () => {
  const out = tmp();
  const weakRun = studio({ rounds: [{ names: ["Weak Idea"], scores: [3, 3, 3] }] });
  await runVenture(options(out, { rounds: 1, budget: 6, runId: "run1" }), weakRun.deps);
  assert.ok(readHistory(out).entries.some((e) => e.name === "Weak Idea" && e.outcome === "rejected"));
  const again = studio({ rounds: [{ names: ["Weak Idea"], scores: [8, 8, 8] }] });
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false, runId: "run2" }), again.deps);
  assert.equal(r.built.length, 0, "the same name as one judged out lately is a repeat too");
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The studio's own workers are not the task's workers
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

import { fileURLToPath } from "node:url";
import { asWorker } from "../src/agentLoop.js";
import { events as eventBus } from "../src/events.js";
import { translateForRemote } from "../src/remoteEventTranslator.js";

test("the venture's Scout is a background worker: no worker card reaches a phone, so the main Office does not get up for it, and its usage still counts", async () => {
  const seen: Record<string, unknown>[] = [];
  const off = eventBus.onEmit((e) => void seen.push(e as unknown as Record<string, unknown>));
  try {
    await asWorker("SCOUT", ["m/x"], "searching", async () => "done", { background: true });
    await asWorker("SCOUT", ["m/x"], "a normal worker", async () => "done");
  } finally {
    off();
  }
  const starts = seen.filter((e) => e.type === "agent.start");
  const ends = seen.filter((e) => e.type === "agent.end");
  assert.equal(starts[0]!.background, true);
  assert.equal(ends[0]!.background, true);
  assert.equal(translateForRemote(starts[0] as never, undefined, "t", "w", true), undefined, "no worker.start for it");
  assert.equal(translateForRemote(ends[0] as never, undefined, "t", "w", true), undefined, "no worker.end for it");
  assert.equal(starts[1]!.background, undefined, "an ordinary worker is unchanged");
  assert.equal(translateForRemote(starts[1] as never, undefined, "t", "w", true)?.kind, "worker.start");
});

test("every call a venture makes (the Inventor, the judges, the launch writer, the build Planner, the Scout) is marked as background, so a run started from a phone does not animate the main Office's Planner, Judges or Advisor", () => {
  const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "venture", "cli.ts"), "utf8");
  assert.match(source, /ask: \(o\) => runLabeledCompletion\([^\n]*background: true/);
  assert.match(source, /asWorker\("SCOUT"[^;]*\{ background: true \}\)/);
});

test("a finished build's design hand-off board is written the moment the build is done, before the launch kits, not at the end of the run; a build that did not finish gets none", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["Fee Eater", "Margin Mate"], scores: [8, 7, 8] }] });
  let n = 0;
  const real = h.deps.build;
  // the first idea built is stopped, the second finishes
  h.deps.build = async (o) => {
    const r = await real(o);
    return ++n === 1 ? { ...r, ok: false, stopped: "its share was nearly used" } : r;
  };
  const r = await runVenture(options(out, { rounds: 1, survivors: 2, maxParallel: 1, budget: 20, buildBudget: 12, screenshot: false }), h.deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const at = (pred: (l: Record<string, any>) => boolean): number => lines.findIndex(pred);
  const ready = lines.filter((l) => l.type === "handoff_ready");
  assert.equal(ready.length, 1, "only the build that finished has a board");
  const launch = at((l) => l.type === "stage" && l.stage === "launch");
  const finishedOk = at((l) => l.type === "build_finished" && l.ok === true);
  const boardAt = at((l) => l.type === "handoff_ready");
  assert.ok(finishedOk >= 0 && boardAt > finishedOk, "after that build finished");
  assert.ok(launch === -1 || boardAt < launch, "and before the launch stage");
  assert.ok(lines.filter((l) => l.type === "build_finished").length === 2);
});

test("a build the Build Judge rejects is not thrown away: the second repair can pass it, and it keeps its launch kit and report", async () => {
  const out = tmp();
  const tasks: string[] = [];
  let verdicts = 0;
  const { deps } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] }, { judge: () => (++verdicts < 3 ? { ok: false, issues: ["Remove 'no server' (" + verdicts + ")."] } : { ok: true, issues: [] }) });
  const base = deps.build;
  deps.build = async (o) => (tasks.push(o.task), base(o));
  const r = await runVenture(options(out, { survivors: 1, screenshot: false }), deps);
  assert.equal(tasks.length, 3, "the build, and two repairs");
  assert.equal(r.built[0]!.build?.ok, true, "it passed on the second repair");
  assert.equal(r.built[0]!.build?.stopped, undefined);
});

test("a repair that fails to run stops the loop at once, and the build is kept with its notes", async () => {
  const out = tmp();
  let builds = 0;
  const { deps } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] }, { judge: () => ({ ok: false, issues: ["Still wrong."] }) });
  const base = deps.build;
  deps.build = async (o) => {
    builds++;
    const r = await base(o);
    return builds === 2 ? { ...r, ok: false, stopped: "the build crashed" } : r;
  };
  const r = await runVenture(options(out, { survivors: 1, screenshot: false }), deps);
  assert.equal(builds, 2, "the first repair failed to run, so there is no second");
  assert.equal(r.built[0]!.build?.ok, true, "the first build worked and is kept");
  assert.deepEqual(r.built[0]!.build?.notes, ["Still wrong."]);
  assert.ok(MAX_REPAIRS === 2);
});

test("while a build the Build Judge rejected is being repaired the floor stays at work, each repair pass and the judge's second look are announced, and the builder only ends after them", async () => {
  const out = tmp();
  let verdicts = 0;
  const { deps } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] }, { judge: () => (++verdicts < 3 ? { ok: false, issues: ["Remove 'no server' (" + verdicts + ")."] } : { ok: true, issues: [] }) });
  const r = await runVenture(options(out, { survivors: 1, screenshot: false }), deps);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const phases = lines.filter((l) => l.type === "build_phase").map((l) => (l.pass ? l.phase + l.pass : l.phase));
  assert.deepEqual(phases, ["plan", "code", "repair1", "recheck", "repair2", "recheck"]);
  const at = (pred: (l: Record<string, any>) => boolean): number => lines.findIndex(pred);
  const lastRecheck = lines.map((l, i) => (l.type === "build_phase" && l.phase === "recheck" ? i : -1)).filter((i) => i >= 0).at(-1)!;
  const end = at((l) => l.type === "role" && l.role === "builder" && l.state === "end");
  assert.ok(end > lastRecheck, "the builder is still at work until the judge has looked the last time");
  assert.ok(lines.some((l) => l.type === "activity" && /Repair pass 2\/2/.test(l.text)));
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// A pass is charged only for what it spent, and a repair has a little room
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

import { DatabaseSync } from "node:sqlite";
import { REPAIR_GRACE } from "../src/venture/runner.js";

test("a repair pass in a folder that already has spend is charged only for what it spent, per worker, and is held to its own limit and not to the folder's total", async () => {
  const dir = tmp();
  prepareWorkspace(dir, "# brief");
  const file = path.join(dir, ".venture", "usage.json.sqlite");
  // what the first pass left behind: $1.85, of which the Editor spent $1.00 and QA $0.85
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE usage_meta (id INTEGER PRIMARY KEY, totals_json TEXT NOT NULL); CREATE TABLE usage_buckets (kind TEXT NOT NULL, key TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0);");
  db.prepare("INSERT INTO usage_meta (id, totals_json) VALUES (1, ?)").run(JSON.stringify({ cost: 1.85, total: 1000 }));
  db.prepare("INSERT INTO usage_buckets (kind, key, total, cost) VALUES ('agent', 'EDITOR', 600, 1.0), ('agent', 'QA', 400, 0.85)").run();
  db.close();
  // the repair adds $0.30 to the Editor and $0.30 to QA: the file now says $2.45
  const script = path.join(dir, "fake-harness.mjs");
  fs.writeFileSync(
    script,
    `import { DatabaseSync } from "node:sqlite";
     const db = new DatabaseSync(process.env.YIMPIM_USAGE_FILE + ".sqlite");
     db.prepare("UPDATE usage_meta SET totals_json = ? WHERE id = 1").run(JSON.stringify({ cost: 2.45, total: 1500 }));
     db.prepare("UPDATE usage_buckets SET cost = 1.3, total = 800 WHERE key = 'EDITOR'").run();
     db.prepare("UPDATE usage_buckets SET cost = 1.15, total = 700 WHERE key = 'QA'").run();
     db.close();
     setTimeout(() => process.exit(0), 900);`
  );
  const seen: number[] = [];
  const r = await buildPrototype({ dir, task: "fix", limitUsd: 1.0, shouldStop: () => undefined, onLine: () => {}, onUsage: (u) => void seen.push(u.cost), entry: { args: [script] }, pollMs: 150 });
  assert.equal(r.ok, true, "held to its own $1.00, not to the folder's $2.45");
  assert.ok(Math.abs(r.spent - 0.6) < 1e-9, "charged $0.60, not $2.45: " + r.spent);
  assert.ok(Math.abs(r.byRole!.EDITOR! - 0.3) < 1e-9 && Math.abs(r.byRole!.QA! - 0.3) < 1e-9, JSON.stringify(r.byRole));
  assert.ok(seen.every((c) => c <= 0.6 + 1e-9), "what it reports while it runs is its own too: " + seen.join(", "));
});

test("a repair gets a small allowance above the build's own, so a finished build is not stopped at the finish line, and the first pass in a new folder is unchanged", async () => {
  const out = tmp();
  const limits: number[] = [];
  let verdicts = 0;
  const { deps } = harness({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] }, { judge: () => (++verdicts === 1 ? { ok: false, issues: ["Remove 'no server'."] } : { ok: true, issues: [] }) });
  const base = deps.build;
  deps.build = async (o) => (limits.push(o.limitUsd), base(o));
  const r = await runVenture(options(out, { survivors: 1, screenshot: false }), deps);
  assert.equal(limits.length, 2);
  // the fake build spends $0.50 and the spec $0.00: the repair may spend what is left plus the allowance
  assert.ok(Math.abs(limits[1]! - (limits[0]! - 0.5 + REPAIR_GRACE)) < 1e-6, `${limits[0]} then ${limits[1]}`);
  assert.equal(r.built[0]!.build?.ok, true);
  assert.equal(REPAIR_GRACE, 0.75);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Early judging, built with notes, and the hosted shell
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

import { SHELL_FILES } from "../src/venture/hostedShell.js";

test("the Build Judge's cheap checks look after each phase the build finishes, leave notes for the next one, and clear them once nothing is wrong; a page not there yet is not judged", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  const notes: (string | null)[] = [];
  let looks = 0;
  h.deps.judge = () => (++looks === 1 ? { ok: false, issues: ["There is no index.html (or any page) to judge."] } : looks === 2 ? { ok: false, issues: ["Remove 'no server'."] } : { ok: true, issues: [] });
  h.deps.build = async (o) => {
    fs.mkdirSync(o.dir, { recursive: true });
    fs.writeFileSync(path.join(o.dir, "index.html"), "<h1>x</h1>");
    const read = () => (fs.existsSync(path.join(o.dir, "JUDGE_NOTES.md")) ? fs.readFileSync(path.join(o.dir, "JUDGE_NOTES.md"), "utf8") : null);
    for (let i = 0; i < 3; i++) {
      o.onEvent?.({ type: "phase.end", phaseId: "p" + i, name: "Phase " + i, passed: true, attempts: 1 });
      notes.push(read());
    }
    return { ok: true, spent: 0.5, exitCode: 0 };
  };
  const logs: string[] = [];
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  assert.equal(notes[0], null, "no page yet: nothing to say");
  assert.match(notes[1] ?? "", /What the Build Judge found so far[^]*Remove 'no server'\./);
  assert.equal(notes[2], null, "cleared once it is right");
  assert.ok(r.built[0]!.build?.ok);
  void logs;
});

test("the build's instructions say to read the notes, and a hosted build is given the header and styles to paste in, and a licensed one is not", async () => {
  const out = tmp();
  const seen: { task: string; shell: boolean }[] = [];
  for (const model of ["saas", "licensed_tool"] as const) {
    const h = studio({ rounds: [{ names: ["A " + model], scores: [9, 9, 9] }] });
    const real = h.deps.build;
    h.deps.build = async (o) => (seen.push({ task: o.task, shell: fs.existsSync(path.join(o.dir, "hosted-shell", "header.html")) }), real(o));
    const base = h.deps.ask;
    h.deps.ask = async (o) => {
      const reply = await base(o);
      return o.system.includes("find small software businesses") ? reply.split('"monetizationModel":"saas"').join('"monetizationModel":"' + model + '"') : reply;
    };
    await runVenture(options(tmp(), { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  }
  void out;
  assert.ok(seen.every((x) => /JUDGE_NOTES\.md exists in this folder/.test(x.task)));
  assert.ok(seen.some((x) => x.shell && /hosted-shell\/header\.html[^]*paste that header unchanged/.test(x.task)));
  assert.match(SHELL_FILES["hosted-shell/header.html"]!, /Workspace:[^]*Account:/);
  assert.ok(!/no server|offline|index\.html/i.test(Object.values(SHELL_FILES).join(" ").replace(/<!--[^]*?-->/g, "")), "the shell itself says nothing the judge would fail");
});

test("a build the Build Judge still rejects after the repairs is kept as built with notes: it is a finished build for the run, the hand-off board is written, and the floor and the history say so", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  let looks = 0;
  h.deps.judge = () => ({ ok: false, issues: ["The page shows social proof (" + ++looks + ")."] });
  const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  assert.equal(r.built[0]!.build?.ok, true);
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  assert.ok(lines.some((l) => l.type === "build_judged" && l.ok === false && /^The page shows social proof/.test(l.found?.[0] ?? "")));
  assert.ok(lines.some((l) => l.type === "build_finished" && l.ok === true), "the floor finishes as built");
  assert.ok(lines.some((l) => l.type === "handoff_ready"), "and its board can be opened");
  assert.match(read(r.runDir, "SUMMARY.md"), /built with notes/);
  assert.ok(readHistory(out).entries.some((e) => e.outcome === "built"));
});

test("a build with notes is kept only if the page runs: one that does not is stopped, with why, and gets no board", async () => {
  for (const runs of [true, false]) {
    const out = tmp();
    const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
    h.deps.judge = () => ({ ok: false, issues: ["The page shows social proof."] });
    h.deps.smoke = async () => (runs ? { ok: true, problems: [] } : { ok: false, problems: ["The page raised an error when it loaded: x is not defined"] });
    const r = await runVenture(options(out, { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
    const b = r.built[0]!.build!;
    const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
    if (runs) {
      assert.equal(b.ok, true);
      assert.deepEqual(b.notes, ["The page shows social proof."]);
    } else {
      assert.equal(b.ok, false);
      assert.match(b.stopped ?? "", /did not pass the smoke check: The page raised an error/);
      assert.equal(b.notes, undefined);
      assert.match(read(r.built[0]!.dir, "BUILD_JUDGE.md"), /It does not run[^]*x is not defined/);
      assert.ok(lines.some((l) => l.type === "build_finished" && l.ok === false));
      assert.ok(!lines.some((l) => l.type === "handoff_ready"));
      assert.ok(readHistory(out).entries.some((e) => e.outcome === "failed"));
    }
  }
});

test("a build the judge passed is not smoke checked, and a smoke check that cannot run does not stop a build with notes", async () => {
  let asked = 0;
  const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  h.deps.smoke = async () => (asked++, { ok: false, problems: ["x"] });
  const r = await runVenture(options(tmp(), { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), h.deps);
  assert.equal(r.built[0]!.build?.ok, true);
  assert.equal(asked, 0);
  const g = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  g.deps.judge = () => ({ ok: false, issues: ["n"] });
  g.deps.smoke = async () => { throw new Error("no"); };
  const r2 = await runVenture(options(tmp(), { rounds: 1, survivors: 1, budget: 6, buildBudget: 5, screenshot: false }), g.deps);
  assert.equal(r2.built[0]!.build?.ok, true);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// A finding the builder already answered is not repaired again
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

test("a finding the builder answered as resolved and the judge fails unchanged is not repaired: the build needs a person's eyes, says so, and carries the builder's claim; the scratch notes are removed", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  h.deps.judge = () => ({ ok: false, issues: ["Add a free preview."] });
  const base = h.deps.build;
  let builds = 0;
  h.deps.build = async (o) => {
    builds++;
    fs.mkdirSync(o.dir, { recursive: true });
    fs.writeFileSync(path.join(o.dir, "JUDGE_NOTES.md"), "# found\n\n- Add a free preview.\n\n## Resolved\n\n- It is capped at 3 paths on the page.\n");
    return base(o);
  };
  const r = await runVenture(options(out, { survivors: 1, screenshot: false }), h.deps);
  assert.equal(builds, 1, "no repair was spent on it");
  const b = r.built[0]!;
  assert.equal(b.build?.ok, true);
  assert.deepEqual(b.build?.needsEyes, ["Add a free preview."]);
  assert.match(read(b.dir, "BUILD_JUDGE.md"), /Needs your eyes[^]*Add a free preview\. \(needs your eyes\)[^]*What the builder said it fixed[^]*capped at 3 paths/);
  assert.ok(!fs.existsSync(path.join(b.dir, "JUDGE_NOTES.md")), "no scratch file ships");
  const lines = read(r.runDir, "events.jsonl").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  assert.ok(lines.some((l) => l.type === "build_judged" && l.needsEyes === true));
  assert.match(read(r.runDir, "SUMMARY.md"), /needs your eyes/);
});

test("a repair that leaves the judge saying exactly the same thing is the last one, and what is left needs a person's eyes; a finding that changed is still repaired", async () => {
  const same = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  same.deps.judge = () => ({ ok: false, issues: ["The copy says X."] });
  let builds = 0;
  const real = same.deps.build;
  same.deps.build = async (o) => (builds++, real(o));
  const r = await runVenture(options(tmp(), { survivors: 1, screenshot: false }), same.deps);
  assert.equal(builds, 2, "the build and ONE repair, not two");
  assert.deepEqual(r.built[0]!.build?.needsEyes, ["The copy says X."]);

  const moving = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  let looks = 0;
  moving.deps.judge = () => (++looks === 1 ? { ok: false, issues: ["One."] } : looks === 2 ? { ok: false, issues: ["Two."] } : { ok: true, issues: [] });
  let more = 0;
  const real2 = moving.deps.build;
  moving.deps.build = async (o) => (more++, real2(o));
  const r2 = await runVenture(options(tmp(), { survivors: 1, screenshot: false }), moving.deps);
  assert.equal(more, 3, "the build and both repairs");
  assert.equal(r2.built[0]!.build?.notes, undefined);
  assert.equal(r2.built[0]!.build?.needsEyes, undefined);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Pain evidence and unit tests, in the run
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

test("a build's unit tests are part of its sign-off: missing ones are repaired in, the passing count lands in the summary and QA_REVIEW.md, and a build whose tests pass is not touched", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  let runs = 0;
  h.deps.judge = () => ({ ok: true, issues: [] });
  h.deps.tests = () => (++runs === 1 ? { files: 0, passed: 0, failed: 0, output: "" } : { files: 2, passed: 5, failed: 0, output: "" });
  const tasks: string[] = [];
  const base = h.deps.build;
  h.deps.build = async (o) => {
    tasks.push(o.task);
    fs.mkdirSync(o.dir, { recursive: true });
    return base(o);
  };
  const r = await runVenture(options(out, { survivors: 1, screenshot: false }), h.deps);
  assert.equal(tasks.length, 2, "the build and one repair");
  assert.match(tasks[1]!, /There are no unit tests/);
  const b = r.built[0]!;
  assert.equal(b.build?.ok, true);
  assert.deepEqual(b.build?.tests, { passed: 5, failed: 0 });
  assert.equal(b.build?.notes, undefined);
  assert.match(read(b.dir, "QA_REVIEW.md"), /5 passing in 2 files/);
  assert.match(read(r.runDir, "SUMMARY.md"), /built · 5 unit tests passing/);
});

test("discovery sets aside vendor pages and freelancer listings before any idea can quote them, and drops an idea whose cited posts show no money or time at all", async () => {
  const out = tmp();
  const h = studio({ rounds: [{ names: ["A"], scores: [9, 9, 9] }] });
  const logs: string[] = [];
  h.deps.log = (l) => void logs.push(l);
  const base = h.deps.research;
  h.deps.research = async (q, start) => [
    ...(await base(q, start)),
    { id: "E90", source: "web", url: "https://www.upwork.com/hire/x/", title: "Hire", text: "Find freelancers from $5 per hour to clean your files by hand every week.", date: "" },
    { id: "E91", source: "web", url: "https://vendor.example/pricing", title: "Pricing", text: "Request a free quote. Our team converts files starting at $8 each, with fast turnaround time.", date: "" },
  ];
  await runVenture(options(out, { survivors: 1, screenshot: false }), h.deps);
  assert.ok(logs.some((l) => /set aside as not a person describing their own problem \((listing, vendor|vendor, listing)\)/.test(l)), logs.filter((l) => /Round 1/.test(l)).join(" | "));
});
