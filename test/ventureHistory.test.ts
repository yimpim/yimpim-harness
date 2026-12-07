import test from "node:test";
import assert from "node:assert/strict";
import { RunHistory } from "../src/venture/historyEntry.js";
import { isNothingReply } from "../src/nothingReply.js";

const feed = (h: RunHistory, events: object[]): void => events.forEach((e) => h.feed({ at: "x", ...e } as never, "run-1"));

test("a run's History entry is named for what it made or found, and says how it came out", () => {
  const built = new RunHistory();
  feed(built, [{ type: "idea_cleared_bar", idea: "aero", name: "AeroDirect", round: 2 }, { type: "build_finished", idea: "aero", floor: 1, ok: true, cost: 1.5 }, { type: "cost", discovery: 0.29, build: { aero: 1.5 } }]);
  const a = built.result({ code: 0, stopped: false });
  assert.equal(a.title, "Venture: AeroDirect");
  assert.match(a.prompt, /AeroDirect built/);
  assert.equal(a.costUsd, 1.79);
  assert.equal(a.state, "done");

  const topic = new RunHistory("tree risk field app");
  assert.equal(topic.result({ code: 0, stopped: false }).title, "Venture: tree risk field app");
});

test("an ideas-only run is named for the ideas that cleared the judges and says they are on the shelf; a run that found nothing says so in its title", () => {
  const ideas = new RunHistory();
  feed(ideas, [{ type: "idea_cleared_bar", idea: "a", name: "BarkRisk", round: 1 }, { type: "idea_cleared_bar", idea: "b", name: "FlueDraft", round: 1 }]);
  const r = ideas.result({ code: 0, stopped: false });
  assert.equal(r.title, "Venture: BarkRisk, FlueDraft");
  assert.match(r.prompt, /BarkRisk, FlueDraft cleared the judges and are on your shelf/);
  const many = new RunHistory();
  feed(many, ["a", "b", "c", "d", "e"].map((n) => ({ type: "idea_cleared_bar", idea: n, name: n.toUpperCase(), round: 1 })));
  assert.equal(many.result({ code: 0, stopped: false }).title, "Venture: A, B, C and 2 more");
  const none = new RunHistory();
  feed(none, [{ type: "funnel", round: 1, bar: 6, posts: 3, proposed: 3, ideas: [{ survived: false }, { survived: false }] }]);
  const n = none.result({ code: 2, stopped: false });
  assert.equal(n.title, "Venture run: no idea cleared the bar");
  assert.match(n.prompt, /2 ideas dropped/);
  assert.equal(none.result({ code: 1, stopped: true }).state, "aborted");
});

test("'None', 'Nothing' and 'No' said at the 'what would you like me to do' prompt are not tasks", () => {
  for (const t of ["None", "nothing", "No.", " nope ", "skip", "Never mind", "n/a", "-"]) assert.equal(isNothingReply(t), true, t);
  for (const t of ["No tests please", "Nothing but the header", "none of the buttons work", "add a page", ""]) assert.equal(isNothingReply(t), false, t);
});

test("the entry's task id is venture_<run id>, which is how the phone finds the run's Garage again", () => {
  const h = new RunHistory();
  feed(h, [{ type: "idea_cleared_bar", idea: "a", name: "A", round: 1 }]);
  assert.equal(h.result({ code: 0, stopped: false }).taskId, "venture_run-1");
});
