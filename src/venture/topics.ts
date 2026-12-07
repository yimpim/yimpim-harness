/**
 * Topics: niches or seeds a person has thought of, kept in ~/.yimpim/topics.json until a run is started from one (`yimpim venture --from-topic <id>`). A topic is not an idea: nobody has
 * checked that anyone would pay for it. A run started from one seeds discovery with its text, and the topic is marked explored with how that run ended. Ideas that a run finds and the judges
 * pass are a different thing, kept with their run (see shelf.ts). `--json` on `topic add` and `topic list` gives a phone or another tool the same data.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface TopicRun {
  runId: string;
  at: string;
  /** found: the run found ideas that cleared the judges; built: and one of them was built; nothing: it found none worth building. */
  outcome: "found" | "built" | "nothing";
  slug?: string;
}

export interface Topic {
  id: string;
  text: string;
  tags: string[];
  /** open: not tried yet; explored: a run has been started from it (see `runs`). */
  status: "open" | "explored";
  createdAt: string;
  runs: TopicRun[];
}

export interface TopicList {
  topics: Topic[];
}

export function topicsPath(home: string = process.env.YIMPIM_HOME || os.homedir()): string {
  return path.join(home, ".yimpim", "topics.json");
}

const MAX_TEXT = 600;
const TAG = /^[a-z0-9][a-z0-9-]{0,23}$/;

export function readTopics(file: string = topicsPath()): TopicList {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    if (fs.existsSync(file)) throw new Error(`${file} is not valid JSON. Fix it by hand or remove it; it was not changed.`);
    return { topics: [] };
  }
  const list = (raw as TopicList | null)?.topics;
  if (!Array.isArray(list)) throw new Error(`${file} must hold { "topics": [...] }.`);
  return {
    topics: list
      .filter((t): t is Topic => !!t && typeof t.id === "string" && typeof t.text === "string")
      .map((t) => ({ ...t, tags: Array.isArray(t.tags) ? t.tags.filter((x) => typeof x === "string") : [], status: t.status === "explored" ? "explored" : "open", runs: Array.isArray(t.runs) ? t.runs : [], createdAt: t.createdAt ?? "" })),
  };
}

function save(l: TopicList, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(l, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/** Adds a topic. Ids are t1, t2, ... and never reused. */
export function addTopic(text: string, tags: string[] = [], file: string = topicsPath(), now: () => Date = () => new Date()): Topic {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 3) throw new Error("A topic needs a few words of text.");
  if (clean.length > MAX_TEXT) throw new Error(`A topic is at most ${MAX_TEXT} characters.`);
  const t = [...new Set(tags.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const badTag = t.find((x) => !TAG.test(x));
  if (badTag) throw new Error(`A tag is lower-case letters, digits and dashes (got "${badTag}").`);
  const l = readTopics(file);
  const next = Math.max(0, ...l.topics.map((x) => Number(/^t(\d+)$/.exec(x.id)?.[1] ?? 0))) + 1;
  const topic: Topic = { id: `t${next}`, text: clean, tags: t, status: "open", createdAt: now().toISOString(), runs: [] };
  l.topics.push(topic);
  save(l, file);
  return topic;
}

export function findTopic(id: string, file: string = topicsPath()): Topic | undefined {
  return readTopics(file).topics.find((t) => t.id === id);
}

export function listTopics(o: { status?: "open" | "explored" | "all"; tag?: string } = {}, file: string = topicsPath()): Topic[] {
  const tag = o.tag?.toLowerCase();
  return readTopics(file).topics.filter((t) => (o.status ?? "all") === "all" || t.status === o.status).filter((t) => !tag || t.tags.includes(tag));
}

/** Notes how a run started from a topic ended, and marks the topic explored. */
export function recordTopicRun(id: string, run: { runId: string; outcome: TopicRun["outcome"]; slug?: string }, file: string = topicsPath(), now: () => Date = () => new Date()): Topic | undefined {
  const l = readTopics(file);
  const topic = l.topics.find((t) => t.id === id);
  if (!topic) return undefined;
  topic.runs.push({ runId: run.runId, at: now().toISOString(), outcome: run.outcome, ...(run.slug ? { slug: run.slug } : {}) });
  topic.status = "explored";
  save(l, file);
  return topic;
}

/** `yimpim venture topic add "<text>" [--tag <tag>]... [--json]` and `yimpim venture topic list [--status open|explored|all] [--tag <tag>] [--json]`. */
export function topicCommand(args: string[], file: string = topicsPath()): number {
  const [sub = "", ...rest] = args;
  const json = rest.includes("--json");
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const fail = (message: string): number => {
    if (json) console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(message);
    return 1;
  };
  try {
    if (sub === "add") {
      const tags: string[] = [];
      const words: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--tag") tags.push(rest[++i] ?? "");
        else if (rest[i] !== "--json") words.push(rest[i]!);
      }
      const topic = addTopic(words.join(" "), tags, file);
      if (json) console.log(JSON.stringify({ ok: true, topic }));
      else console.log(`Added ${topic.id}: ${topic.text}${topic.tags.length ? ` [${topic.tags.join(", ")}]` : ""}\nStart a run from it with: yimpim venture --from-topic ${topic.id}`);
      return 0;
    }
    if (sub === "list") {
      const status = flag("--status") ?? "all";
      if (status !== "open" && status !== "explored" && status !== "all") return fail('--status is "open", "explored" or "all".');
      const topics = listTopics({ status, ...(flag("--tag") ? { tag: flag("--tag")! } : {}) }, file);
      if (json) console.log(JSON.stringify({ ok: true, file, topics }));
      else if (topics.length === 0) console.log(`No topics${status === "all" ? "" : ` that are ${status}`} yet. Add one: yimpim venture topic add "<text>"`);
      else for (const t of topics) console.log(`${t.id.padEnd(5)} ${t.status === "explored" ? "explored" : "open    "} ${t.text}${t.tags.length ? ` [${t.tags.join(", ")}]` : ""}${t.runs.length ? `  (${t.runs.length} run${t.runs.length === 1 ? "" : "s"})` : ""}`);
      return 0;
    }
  } catch (err) {
    return fail((err as Error).message);
  }
  console.error('Usage: yimpim venture topic add "<text>" [--tag <tag>] [--json] | topic list [--status open|explored|all] [--tag <tag>] [--json]');
  return 2;
}
