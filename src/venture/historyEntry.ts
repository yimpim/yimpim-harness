/**
 * What a venture run leaves in the History list of a paired phone: one entry for the run, written when it ends, titled by what it made, with what it cost and how it came out.
 * A run is not a task (nothing about it is shown live as one), so it is written straight to the history, never announced.
 */
import type { FeedEvent } from "./feed.js";

export interface RunRecord {
  taskId: string;
  title: string;
  /** The title, then a line saying how it came out. */
  prompt: string;
  state: "done" | "failed" | "aborted";
  costUsd: number;
  startedAt: string;
  endedAt: string;
}

export class RunHistory {
  private readonly startedAt = new Date();
  private runId = "";
  private discovery = 0;
  private build: Record<string, number> = {};
  private readonly names = new Map<string, string>();
  private readonly built: string[] = [];
  private readonly noted = new Set<string>();
  private readonly eyes = new Set<string>();
  private readonly failed: string[] = [];
  private dropped = 0;

  constructor(private readonly topic?: string) {}

  feed(e: FeedEvent, runId?: string): void {
    if (runId) this.runId = runId;
    switch (e.type) {
      case "idea_cleared_bar":
        this.names.set(e.idea, e.name);
        break;
      case "funnel":
        this.dropped = Math.max(this.dropped, e.ideas.filter((i) => !i.survived).length);
        break;
      case "build_judged":
        if (!e.ok) this.noted.add(e.idea);
        else this.noted.delete(e.idea);
        if (e.needsEyes) this.eyes.add(e.idea);
        else this.eyes.delete(e.idea);
        break;
      case "build_finished":
        (e.ok ? this.built : this.failed).push(e.idea);
        break;
      case "cost":
        this.discovery = e.discovery;
        this.build = e.build;
        break;
      default:
        break;
    }
  }

  result(o: { code: number; stopped: boolean; at?: Date }): RunRecord {
    const nameOf = (slug: string): string => this.names.get(slug) ?? slug;
    const made = this.built.map(nameOf);
    // ideas that cleared the judges and were not built (an ideas-only run, or ones left on the shelf): they are what the run found, so they name it
    const onShelf = [...this.names.keys()].filter((slug) => !this.built.includes(slug) && !this.failed.includes(slug)).map(nameOf);
    const named = made.length > 0 ? made : onShelf;
    const title = this.topic ? `Venture: ${this.topic}` : named.length > 0 ? `Venture: ${named.slice(0, 3).join(", ")}${named.length > 3 ? ` and ${named.length - 3} more` : ""}` : "Venture run: no idea cleared the bar";
    const parts: string[] = [];
    for (const slug of this.built) parts.push(`${nameOf(slug)} ${this.eyes.has(slug) ? "needs your eyes" : this.noted.has(slug) ? "built with notes" : "built"}`);
    for (const slug of this.failed) parts.push(`${nameOf(slug)} did not finish`);
    if (onShelf.length > 0) parts.push(`${onShelf.join(", ")} cleared the judges and ${onShelf.length === 1 ? "is" : "are"} on your shelf`);
    if (this.dropped > 0) parts.push(`${this.dropped} idea${this.dropped === 1 ? "" : "s"} dropped`);
    if (parts.length === 0) parts.push(o.code === 0 || o.code === 2 ? "no idea cleared the bar" : "the run did not finish");
    const costUsd = Math.round((this.discovery + Object.values(this.build).reduce((a, b) => a + b, 0)) * 10000) / 10000;
    const end = o.at ?? new Date();
    return {
      taskId: `venture_${this.runId || this.startedAt.getTime()}`,
      title,
      prompt: `${title}\n${parts.join("; ")}.`,
      state: o.stopped ? "aborted" : o.code === 0 || o.code === 2 ? "done" : "failed",
      costUsd,
      startedAt: this.startedAt.toISOString(),
      endedAt: end.toISOString(),
    };
  }
}
