/**
 * The ideas backlog: business ideas a person has thought of themselves, kept in ~/.yimpim/ideas.json until a run is started from one
 * (`yimpim venture --from-idea <id>`), which seeds discovery with its text and, when something is built, marks it built with the run and the slug.
 * `--json` on `idea add` and `idea list` gives a phone or another tool the same data, so it can read and append to the backlog.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface IdeaRun {
  runId: string;
  at: string;
  /** built: something was built from it; nothing: the run ended without a build. */
  outcome: "built" | "nothing";
  slug?: string;
}

export interface BacklogIdea {
  id: string;
  text: string;
  tags: string[];
  status: "open" | "built";
  createdAt: string;
  runs: IdeaRun[];
  built?: { runId: string; slug: string; at: string };
}

export interface Backlog {
  ideas: BacklogIdea[];
}

export function ideasPath(home: string = process.env.YIMPIM_HOME || os.homedir()): string {
  return path.join(home, ".yimpim", "ideas.json");
}

const MAX_TEXT = 600;
const TAG = /^[a-z0-9][a-z0-9-]{0,23}$/;

export function readBacklog(file: string = ideasPath()): Backlog {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    if (fs.existsSync(file)) throw new Error(`${file} is not valid JSON. Fix it by hand or remove it; it was not changed.`);
    return { ideas: [] };
  }
  const list = (raw as Backlog | null)?.ideas;
  if (!Array.isArray(list)) throw new Error(`${file} must hold { "ideas": [...] }.`);
  return {
    ideas: list
      .filter((i): i is BacklogIdea => !!i && typeof i.id === "string" && typeof i.text === "string")
      .map((i) => ({ ...i, tags: Array.isArray(i.tags) ? i.tags.filter((t) => typeof t === "string") : [], status: i.status === "built" ? "built" : "open", runs: Array.isArray(i.runs) ? i.runs : [], createdAt: i.createdAt ?? "" })),
  };
}

function save(b: Backlog, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(b, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/** Adds an idea. Ids are i1, i2, ... and never reused. */
export function addIdea(text: string, tags: string[] = [], file: string = ideasPath(), now: () => Date = () => new Date()): BacklogIdea {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 3) throw new Error("An idea needs a few words of text.");
  if (clean.length > MAX_TEXT) throw new Error(`An idea is at most ${MAX_TEXT} characters.`);
  const t = [...new Set(tags.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const badTag = t.find((x) => !TAG.test(x));
  if (badTag) throw new Error(`A tag is lower-case letters, digits and dashes (got "${badTag}").`);
  const b = readBacklog(file);
  const next = Math.max(0, ...b.ideas.map((i) => Number(/^i(\d+)$/.exec(i.id)?.[1] ?? 0))) + 1;
  const idea: BacklogIdea = { id: `i${next}`, text: clean, tags: t, status: "open", createdAt: now().toISOString(), runs: [] };
  b.ideas.push(idea);
  save(b, file);
  return idea;
}

export function findIdea(id: string, file: string = ideasPath()): BacklogIdea | undefined {
  return readBacklog(file).ideas.find((i) => i.id === id);
}

export function listIdeas(o: { status?: "open" | "built" | "all"; tag?: string } = {}, file: string = ideasPath()): BacklogIdea[] {
  const tag = o.tag?.toLowerCase();
  return readBacklog(file).ideas.filter((i) => (o.status ?? "all") === "all" || i.status === o.status).filter((i) => !tag || i.tags.includes(tag));
}

/** Notes how a run started from an idea ended; a run that built something marks the idea built with that run and slug. */
export function recordRun(id: string, run: { runId: string; slug?: string }, file: string = ideasPath(), now: () => Date = () => new Date()): BacklogIdea | undefined {
  const b = readBacklog(file);
  const idea = b.ideas.find((i) => i.id === id);
  if (!idea) return undefined;
  const at = now().toISOString();
  idea.runs.push({ runId: run.runId, at, outcome: run.slug ? "built" : "nothing", ...(run.slug ? { slug: run.slug } : {}) });
  if (run.slug) {
    idea.status = "built";
    idea.built = { runId: run.runId, slug: run.slug, at };
  }
  save(b, file);
  return idea;
}

/** `yimpim venture idea add "<text>" [--tag <tag>]... [--json]` and `yimpim venture idea list [--status open|built|all] [--tag <tag>] [--json]`. */
export function ideaCommand(args: string[], file: string = ideasPath()): number {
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
      const idea = addIdea(words.join(" "), tags, file);
      if (json) console.log(JSON.stringify({ ok: true, idea }));
      else console.log(`Added ${idea.id}: ${idea.text}${idea.tags.length ? ` [${idea.tags.join(", ")}]` : ""}\nStart a run from it with: yimpim venture --from-idea ${idea.id}`);
      return 0;
    }
    if (sub === "list") {
      const status = flag("--status") ?? "all";
      if (status !== "open" && status !== "built" && status !== "all") return fail('--status is "open", "built" or "all".');
      const ideas = listIdeas({ status, ...(flag("--tag") ? { tag: flag("--tag")! } : {}) }, file);
      if (json) console.log(JSON.stringify({ ok: true, file, ideas }));
      else if (ideas.length === 0) console.log(`No ideas${status === "all" ? "" : ` that are ${status}`} yet. Add one: yimpim venture idea add "<text>"`);
      else for (const i of ideas) console.log(`${i.id.padEnd(5)} ${i.status === "built" ? "built" : "open "} ${i.text}${i.tags.length ? ` [${i.tags.join(", ")}]` : ""}${i.built ? `  -> ${i.built.runId}/${i.built.slug}` : ""}`);
      return 0;
    }
  } catch (err) {
    return fail((err as Error).message);
  }
  console.error('Usage: yimpim venture idea add "<text>" [--tag <tag>] [--json] | idea list [--status open|built|all] [--tag <tag>] [--json]');
  return 2;
}
