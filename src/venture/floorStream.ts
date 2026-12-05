/**
 * What a build floor shows is what the build is really doing. A venture build is a copy of the harness running in its own folder, and with `--json` it prints its own event
 * stream, one JSON object a line. This turns that stream into the same events a paired phone already understands for a normal task (a worker starting and ending, a file
 * changed with its lines added and removed, a check's result, a phase), so a floor can be drawn exactly as the Office is: every hand-over from one worker to the next, every
 * file, every check. Each build has its own stream, so two builds at once never mix.
 */
import type { YimpimEvent } from "../events.js";
import { translateForRemote, type PhaseContext, type TranslatedRemoteEvent } from "../remoteEventTranslator.js";

/** The kinds a floor needs. Everything else the build prints stays on the computer. */
export const FLOOR_KINDS = new Set(["plan.ready", "phase.start", "phase.end", "worker.start", "worker.end", "file.changed", "gate.result", "verdict"]);

/** The most a single floor event may weigh, as JSON: a bigger one is dropped, not cut. */
export const MAX_FLOOR_EVENT_BYTES = 6000;

export class FloorStream {
  private count = 0;
  private open: { agent: string; id: string }[] = [];
  private phase: PhaseContext | undefined;

  constructor(readonly slug: string) {}

  /** The one task this floor's events belong to. */
  get taskId(): string {
    return `floor-${this.slug}`;
  }

  /** One event of the build, as the wire events it becomes (usually none or one). */
  feed(event: YimpimEvent): TranslatedRemoteEvent[] {
    let workerId: string | undefined = this.open.at(-1)?.id;
    if (event.type === "phase.start") this.phase = { id: event.phaseId, name: event.name, verification: [] };
    else if (event.type === "agent.start" && !event.background) {
      workerId = `${this.slug}-w${++this.count}`;
      this.open.push({ agent: event.agent, id: workerId });
    } else if (event.type === "agent.end" && !event.background) {
      // the innermost worker of that name is the one that ended
      const at = this.open.map((w) => w.agent).lastIndexOf(event.agent);
      if (at >= 0) {
        workerId = this.open[at]!.id;
        this.open.splice(at, 1);
      }
    }
    const out = translateForRemote(event, this.phase, this.taskId, workerId, true);
    if (!out || !FLOOR_KINDS.has(out.kind)) return [];
    return [{ kind: out.kind, payload: clip(out.payload) as Record<string, unknown> }];
  }
}

/** Long strings cut and undefined fields dropped, so what is sent is plain JSON of a sensible size. */
function clip(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 1200 ? value.slice(0, 1200) : value;
  if (Array.isArray(value)) return value.slice(0, 60).map((v) => clip(v, depth + 1));
  if (value && typeof value === "object" && depth < 4) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = clip(v, depth + 1);
    return out;
  }
  return typeof value === "number" || typeof value === "boolean" || value === null ? value : undefined;
}
