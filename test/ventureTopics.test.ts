import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseVentureArgs } from "../src/venture/cli.js";
import { addTopic, findTopic, listTopics, readTopics, recordTopicRun, topicCommand } from "../src/venture/topics.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "topics-"));
const capture = (fn: () => number): { code: number; out: string; err: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  try {
    return { code: fn(), out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
};

test("topics are added, listed, filtered and marked explored when a run is started from one, with ids that are never reused", () => {
  const file = path.join(tmp(), ".yimpim", "topics.json");
  assert.deepEqual(readTopics(file).topics, []);
  const a = addTopic("  a tool that   tidies print plates ", ["Print", "b2b", "print"], file, () => new Date("2026-12-06T00:00:00Z"));
  assert.deepEqual({ id: a.id, text: a.text, tags: a.tags, status: a.status }, { id: "t1", text: "a tool that tidies print plates", tags: ["print", "b2b"], status: "open" });
  addTopic("keychain makers", [], file);
  assert.equal(listTopics({}, file).length, 2);
  assert.deepEqual(listTopics({ tag: "PRINT" }, file).map((t) => t.id), ["t1"]);
  assert.throws(() => addTopic("x", [], file), /few words/);
  assert.throws(() => addTopic("fine topic", ["Bad Tag!"], file), /tag is lower-case/);
  assert.throws(() => addTopic("y".repeat(700), [], file), /at most 600/);
  const built = recordTopicRun("t1", { runId: "2026-12-06T10-00-00", outcome: "built", slug: "plate-tidy" }, file);
  assert.equal(built!.status, "explored");
  assert.deepEqual(built!.runs.map((r) => [r.outcome, r.slug]), [["built", "plate-tidy"]]);
  assert.deepEqual(listTopics({ status: "open" }, file).map((t) => t.id), ["t2"]);
  recordTopicRun("t2", { runId: "r2", outcome: "nothing" }, file);
  assert.equal(findTopic("t2", file)!.status, "explored", "a topic that found nothing is still explored");
  recordTopicRun("t2", { runId: "r3", outcome: "found" }, file);
  assert.equal(findTopic("t2", file)!.runs.length, 2, "it can be explored again");
  assert.equal(recordTopicRun("t99", { runId: "x", outcome: "nothing" }, file), undefined);
  fs.writeFileSync(file, JSON.stringify({ topics: [{ id: "t7", text: "old one" }] }));
  assert.equal(addTopic("next one", [], file).id, "t8");
  fs.writeFileSync(file, "{nope");
  assert.throws(() => readTopics(file), /not valid JSON/);
});

test("`topic add` and `topic list` print JSON a phone can read and append to, and plain lines for a person", () => {
  const file = path.join(tmp(), "topics.json");
  const add = capture(() => topicCommand(["add", "invoice", "nagger", "--tag", "money", "--json"], file));
  assert.equal(add.code, 0);
  const added = JSON.parse(add.out);
  assert.equal(added.ok, true);
  assert.equal(added.topic.id, "t1");
  assert.deepEqual(added.topic.tags, ["money"]);
  const list = JSON.parse(capture(() => topicCommand(["list", "--json"], file)).out);
  assert.equal(list.topics.length, 1);
  assert.equal(list.topics[0].text, "invoice nagger");
  const bad = capture(() => topicCommand(["add", "x", "--json"], file));
  assert.equal(bad.code, 1);
  assert.equal(JSON.parse(bad.out).ok, false);
  assert.match(capture(() => topicCommand(["list"], file)).out, /t1\s+open\s+invoice nagger \[money\]/);
  assert.match(capture(() => topicCommand(["add", "second topic"], file)).out, /--from-topic t2/);
  assert.equal(capture(() => topicCommand(["list", "--status", "weird"], file)).code, 1);
  assert.equal(capture(() => topicCommand(["nonsense"], file)).code, 2);
  assert.match(capture(() => topicCommand(["list", "--status", "explored"], path.join(tmp(), "none.json"))).out, /No topics that are explored/);
});

test("--from-topic seeds the run with the topic's text, and refuses a missing topic, a second seed, or a mistyped flag", () => {
  const home = tmp();
  const was = process.env.YIMPIM_HOME;
  process.env.YIMPIM_HOME = home;
  try {
    const topic = addTopic("sticker sheet layout checkers");
    const ok = parseVentureArgs(["--from-topic", topic.id, "--ideas-only"]);
    assert.ok(typeof ok !== "string");
    if (typeof ok !== "string") {
      assert.equal(ok.topic, "sticker sheet layout checkers");
      assert.equal(ok.fromTopic, topic.id);
    }
    assert.match(String(parseVentureArgs(["--from-topic", "t42"])), /no topic "t42"/);
    assert.match(String(parseVentureArgs(["--from-topic", topic.id, "--topic", "x"])), /use one of them/);
    assert.match(String(parseVentureArgs(["--from-topic", topic.id, "--build", "2026-12-02T18-40-10/a-b"])), /use one of them/);
    assert.match(String(parseVentureArgs(["--from", "topic", "t1"])), /no --from flag.*--from-topic/);
    assert.match(String(parseVentureArgs(["--from-topic"])), /needs a topic id/);
    assert.match(String(parseVentureArgs(["--from-topic", "--ideas-only"])), /needs a topic id/);
  } finally {
    if (was === undefined) delete process.env.YIMPIM_HOME;
    else process.env.YIMPIM_HOME = was;
  }
});
