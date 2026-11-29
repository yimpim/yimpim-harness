/** What is sent to a paired client. The desktop keeps every event in full; routine console lines are not sent and long text is cut. */
type Payload = Record<string, unknown>;

const ERROR_CHARS = 800;
const DETAIL_CHARS = 300;
const LIST_ITEMS = 12;

const clip = (value: unknown, max: number): unknown =>
  typeof value === "string" && value.length > max ? `${value.slice(0, max - 1)}…` : value;

const clipList = (value: unknown, max: number): unknown =>
  Array.isArray(value) ? value.slice(0, LIST_ITEMS).map((item) => clip(item, max)) : value;

/** The payload to send, or null to keep the event on the desktop only. */
export function forRemote(kind: string, payload: Payload): Payload | null {
  if (kind === "log") {
    // Only errors are sent.
    if (payload.level !== "error") return null;
    return { ...payload, ...(typeof payload.message === "string" ? { message: clip(payload.message, ERROR_CHARS) } : {}) };
  }
  if (kind === "gate.result") return { ...payload, detail: clip(payload.detail, DETAIL_CHARS) };
  if (kind === "verdict") {
    return { ...payload, blockingFailures: clipList(payload.blockingFailures, DETAIL_CHARS), advisories: clipList(payload.advisories, 160) };
  }
  return payload;
}
