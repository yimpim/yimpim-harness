/**
 * Persistent, bottom-pinned terminal input.
 *
 * Collapses what used to be several independent raw-mode/keypress owners
 * (installEscToAbort's own listener, a fresh readline.Interface created by
 * every startPrompt() call, ...) into ONE readline.Interface, alive for the
 * whole interactive session — installed once, right where installEscToAbort
 * used to be installed. The point: the prompt line used to exist only
 * between tasks (nothing was listening on stdin once Discovery/a phase
 * started running, other than a bare Esc-keypress listener); now it stays
 * visible and typeable at every moment, so `/stop` is reachable the same way
 * the phone's Stop button always is — not just Esc, which depends on raw
 * keypress detection actually working in a given terminal.
 *
 * Every other module that used to print via plain console.log/process.stdout
 * keeps doing exactly that — this module's job is only to make sure that
 * output never corrupts whatever the user has half-typed on the pinned
 * line, by clearing the line, letting the real write happen (genuine
 * terminal scrollback, not a fake viewport), then redrawing the prompt +
 * in-progress buffer on top.
 */

import readline from "node:readline";
import process from "node:process";
import { runControl } from "./remote/control.js";
import { stripAnsi } from "./richText.js";
import { Writable } from "node:stream";
import { PasteCollector, settlePaste } from "./pasteCollector.js";
import { readClipboardText } from "./clipboard.js";
import { DESKTOP_SLASH_COMMANDS, SlashCommand, matchesTyped } from "./slashCommands.js";

export interface CancellablePrompt {
  /** Resolves with the full answer, or rejects if cancel() ran first. */
  answer: Promise<string>;
  /** Closes the prompt without a normal answer — e.g. a racing answer surface
   *  won first. Safe to call after `answer` has already settled (no-op). */
  cancel: () => void;
}

const IDLE_PROMPT = "(type /stop to interrupt) › ";
// Same paste-debounce window the old per-call startPrompt used: a fast
// multi-line paste delivers every line in one burst, well under this gap; a
// person typing takes far longer between pressing Enter and starting their
// next line. See claim()'s own comment for the full reasoning.
const SETTLE_MS = 60;

interface ActiveClaim {
  lines: string[];
  settleTimer?: NodeJS.Timeout;
  settled: boolean;
  resolve: (answer: string) => void;
  reject: (err: Error) => void;
}

let rl: readline.Interface | undefined;
let installed = false; // true once installPersistentInput ran and stayed on a real TTY
let activeClaim: ActiveClaim | undefined;
let lastPromptRows = 1;
let lastSuggestionRows = 0;
let lastStatusRows = 0;
let currentSuggestions: SlashCommand[] = [];
let statusLine: string | undefined;
/** A second pinned row under the status line: the models in use (see modelQueue.ts). */
let modelStrip: string | undefined;
let lastPanelRows = 0;

/** A small interactive panel drawn in the pinned area, above the prompt, while the stream keeps scrolling above it. */
export interface PinnedPanel {
  rows(): string[];
  /** Receives every key while the panel is open. "close" closes it; "redraw" repaints it. */
  key(str: string | undefined, key: { name?: string; ctrl?: boolean } | undefined): "close" | "redraw";
}
let panel: PinnedPanel | undefined;
let panelSavedLine = "";
// Bracketed paste: a paste is one answer, never several submitted lines.
const BRACKETED_PASTE_ON = "\x1b[?2004h";
const BRACKETED_PASTE_OFF = "\x1b[?2004l";
const paste = new PasteCollector();
let exitHookSet = false;
const liveCommands = new Map<string, { run: () => void | Promise<void>; when?: () => boolean }>();

/** Commands that run the moment they are typed, even mid-run or at a question. Returns a function that removes them. */
export function registerLiveCommands(commands: string[], run: () => void | Promise<void>, when?: () => boolean): () => void {
  const entry = { run, when };
  for (const c of commands) liveCommands.set(c.toLowerCase(), entry);
  return () => {
    for (const c of commands) if (liveCommands.get(c.toLowerCase()) === entry) liveCommands.delete(c.toLowerCase());
  };
}

/**
 * readline's own output, with its echo dropped while a paste is arriving: a
 * pasted block would otherwise be typed out on screen line by line before the
 * placeholder replaces it. Everything else this module draws goes straight to
 * process.stdout, so only readline's per-keystroke echo is gated.
 */
function gatedOutput(): NodeJS.WritableStream {
  const out = new Writable({
    write(chunk, _enc, cb) {
      if (!paste.pasting) process.stdout.write(chunk);
      cb();
    },
  }) as Writable & { isTTY: boolean; columns: number; rows: number };
  out.isTTY = true;
  Object.defineProperty(out, "columns", { get: () => process.stdout.columns, enumerable: true });
  Object.defineProperty(out, "rows", { get: () => process.stdout.rows, enumerable: true });
  process.stdout.on("resize", () => out.emit("resize"));
  return out;
}

/** Ctrl+V when the terminal hands it to us as a keystroke instead of pasting. */
async function pasteFromClipboard(): Promise<void> {
  const raw = await readClipboardText();
  const text = raw?.split("\r\n").join("\n").split("\r").join("\n");
  if (!text || !rl) return;
  const lines = text.replace(/\n+$/, "").split("\n");
  if (lines.length < 2) {
    (rl as any).write(lines[0] ?? "");
    return;
  }
  const prefix = rl.line;
  paste.start();
  for (const l of lines.slice(0, -1)) paste.line(l);
  const token = paste.end(lines[lines.length - 1]);
  if (token === undefined) return;
  (rl as any).line = prefix + token;
  (rl as any).cursor = (rl as any).line.length;
  refreshInputArea();
}

let onKeypress: ((str: string, key?: { name?: string; ctrl?: boolean }) => void) | undefined;

// Claude Code's own CLI shows this many candidates at once — matched here so
// the panel reads the same way, and stays well clear of a tiny terminal
// window's height.
const MAX_SUGGESTIONS = 6;

function visibleWidth(s: string): number {
  return stripAnsi(s).length;
}

function currentPromptRows(): number {
  if (!rl) return 1;
  const cols = process.stdout.columns || 80;
  const width = visibleWidth(rl.getPrompt() + rl.line);
  return Math.max(1, Math.ceil((width || 1) / cols));
}

function setPrompt(label: string): void {
  rl?.setPrompt(label);
}

/**
 * Matching commands for whatever's currently typed — empty whenever the line
 * isn't (or is no longer meaningfully) a slash command in progress. Once the
 * line is already an exact, unambiguous command, the panel has nothing left
 * to add over what the user already typed, so it disappears rather than
 * lingering.
 */
export function computeSuggestions(line: string): SlashCommand[] {
  if (!line.startsWith("/") || line.length <= 1) return [];
  const hits = DESKTOP_SLASH_COMMANDS.filter((c) => matchesTyped(c, line));
  if (hits.length === 1 && hits[0].cmd === line) return [];
  // A command with sub-commands shows them all once typed (roadmap has ten); otherwise the list stays short.
  return hits.slice(0, hits.some((c) => c.parent) ? 10 : MAX_SUGGESTIONS);
}

function suggestionsEqual(a: SlashCommand[], b: SlashCommand[]): boolean {
  return a.length === b.length && a.every((s, i) => s.cmd === b[i].cmd);
}

/** One row of the panel: bolded command, padded, then its description —
 *  truncated by VISIBLE width (ANSI-stripped) so a long description can
 *  never wrap and desync the reserved-row bookkeeping below. */
function renderSuggestionLine(entry: SlashCommand, colWidth: number): string {
  const cols = process.stdout.columns || 80;
  const pad = " ".repeat(Math.max(1, colWidth - entry.cmd.length));
  const plainPrefix = `  ${entry.cmd}${pad}`;
  const line = `  \x1b[1m${entry.cmd}\x1b[0m${pad}${entry.desc}`;
  if (visibleWidth(line) <= cols) return line;
  const budget = cols - visibleWidth(plainPrefix) - 1;
  return budget > 0 ? `  \x1b[1m${entry.cmd}\x1b[0m${pad}${entry.desc.slice(0, budget)}…` : `  \x1b[1m${entry.cmd}\x1b[0m`;
}

/** A dim, full-width rule separating scrolled-past output from the pinned
 *  input area below it — always exactly one row regardless of terminal
 *  width, so it never needs its own row-count bookkeeping beyond the fixed
 *  DIVIDER_ROWS constant. */
function dividerLine(): string {
  const cols = process.stdout.columns || 80;
  return `\x1b[2m${"─".repeat(cols)}\x1b[0m`;
}

const DIVIDER_ROWS = 1;

function totalReservedRows(): number {
  return lastStatusRows + DIVIDER_ROWS + lastSuggestionRows + lastPanelRows + lastPromptRows;
}

function clearInputArea(): void {
  if (!rl) return;
  readline.cursorTo(process.stdout, 0);
  readline.moveCursor(process.stdout, 0, -(totalReservedRows() - 1));
  readline.clearScreenDown(process.stdout);
}

/**
 * Sets (or clears, with `undefined`) the live status line shown above the
 * divider — "what's running right now", so a user doesn't have to scroll
 * back to see where a task currently stands. Deliberately just ONE MORE row
 * in the same bottom-pinned reserved region every other part of this module
 * already uses, not a true top-of-terminal-fixed header: that would need
 * ANSI scroll-region manipulation (DECSTBM), a meaningfully riskier and
 * less portable technique than the cursor-relative redraw this whole module
 * is built on — see this file's own top-of-file rationale for why that
 * approach was chosen over an alternate-screen/scroll-region UI in the
 * first place. Sits right above the divider, so the visual order reads
 * top-to-bottom as: status → divider → suggestions (if any) → prompt.
 */
export function setStatusLine(text: string | undefined): void {
  if (text === statusLine) return;
  const hadRow = statusLine !== undefined;
  statusLine = text;
  if (!rl) return;
  // The line moves every half second while a step runs (its time, its tokens, the dots). Clearing and redrawing the whole pinned area for
  // that makes some terminals flash. When only the words on the status row change, that one row is rewritten where it is.
  if (hadRow && text !== undefined && paintStatusInPlace(text)) return;
  clearInputArea();
  redrawInputArea();
}

/**
 * The bytes that rewrite one row `up` rows above the cursor and put the cursor back where it was: up, to column 1, clear the row, the
 * text, back down, and to the cursor's own column. One string, written once, so there is no frame in which the row is half done.
 */
export function statusRepaintSequence(text: string, up: number, cursorCol: number): string {
  return `\x1b[${up}A\r\x1b[2K${text}\x1b[${up}B\x1b[${cursorCol + 1}G`;
}

/**
 * Rewrites the status row without touching anything else. Only done when the geometry is certain (a one-row prompt, the cursor on it,
 * the status row present); otherwise it says so and the caller redraws everything, as it always did.
 */
function paintStatusInPlace(text: string): boolean {
  if (!rl || !process.stdout.isTTY || paste.pasting || lastStatusRows !== 1 || lastPromptRows !== 1) return false;
  const pos = (rl as any).getCursorPos?.() as { rows: number; cols: number } | undefined;
  if (!pos || pos.rows !== 0) return false;
  const up = totalReservedRows() - 1; // the same distance clearInputArea travels to reach the top row
  if (up < 2) return false;
  process.stdout.write(statusRepaintSequence(renderStatusLine(text), up, pos.cols));
  return true;
}

/** The row under the prompt shows the countdown while a question is waiting, and the models in use otherwise. */
let countdownRow: string | undefined;

/**
 * The bytes that write the row `down` + 1 rows under the cursor and put the cursor back. Only rows below the cursor are
 * touched, so it is safe however tall the question above is: nothing already on screen is printed again.
 */
export function rowBelowSequence(text: string, down: number, cursorCol: number): string {
  return `${down > 0 ? `\x1b[${down}B` : ""}\n\r\x1b[2K${text}\x1b[${down + 1}A\x1b[${cursorCol + 1}G`;
}

export function setCountdown(text: string | undefined): void {
  if (text === countdownRow) return;
  countdownRow = text;
  if (!rl || !process.stdout.isTTY || paste.pasting) return;
  const pos = (rl as any).getCursorPos?.() as { rows: number; cols: number } | undefined;
  if (!pos) return;
  const shown = countdownRow ?? modelStrip;
  process.stdout.write(rowBelowSequence(shown ? renderStatusLine(shown) : "", Math.max(0, lastPromptRows - 1 - pos.rows), pos.cols));
}

/** What has been typed on the pinned line so far. */
export function typedSoFar(): string {
  return (rl as any)?.line ?? "";
}

/** The models-in-use row, pinned under the status line. */
export function setModelStrip(text: string | undefined): void {
  if (text === modelStrip) return;
  modelStrip = text;
  if (!rl) return;
  clearInputArea();
  redrawInputArea();
}

/** One panel row cut to the terminal width so it can never wrap and desync the reserved-row count. */
function fitPanelRow(row: string): string {
  const cols = process.stdout.columns || 80;
  if (visibleWidth(row) <= cols - 1) return row;
  const plain = stripAnsi(row);
  const cut = plain.slice(0, Math.max(1, cols - 2)) + "…";
  return row.includes("\x1b[7m") ? "\x1b[7m" + cut + "\x1b[0m" : cut;
}

/** Opens a panel in the pinned area. Returns a function that closes it. No-op (returns a no-op) without a pinned input. */
export function openPanel(p: PinnedPanel): () => void {
  if (!rl) return () => {};
  panel = p;
  panelSavedLine = rl.line;
  refreshInputArea();
  return () => closePanel(p);
}

/**
 * What an Esc press does. Esc closes the picker, and that must never also stop the run: an Esc that arrives just after the picker
 * closed (a second press, or the same key seen twice) is ignored. With something typed, Esc clears it. Only on an empty prompt does
 * it ask to stop, and it takes a second press to do it, so one stray key cannot throw a run away.
 */
export const ESC_GRACE_MS = 800;
export const ESC_CONFIRM_MS = 2000;
export function decideEscape(s: { now: number; panelClosedAt: number; line: string; armedAt: number }): "ignore" | "clear" | "arm" | "abort" {
  if (s.now - s.panelClosedAt < ESC_GRACE_MS) return "ignore";
  if (s.line.length > 0) return "clear";
  return s.now - s.armedAt < ESC_CONFIRM_MS ? "abort" : "arm";
}
let panelClosedAt = 0;
let escArmedAt = 0;

function closePanel(p?: PinnedPanel): void {
  if (!panel || (p && panel !== p)) return;
  panel = undefined;
  panelClosedAt = Date.now();
  if (rl) {
    (rl as any).line = panelSavedLine;
    (rl as any).cursor = panelSavedLine.length;
  }
  lastPanelRows = 0;
  refreshInputArea();
}

/** Repaint the open panel, for when its contents changed without a key. */
export function refreshPanel(): void {
  if (panel) refreshInputArea();
}

function renderStatusLine(text: string): string {
  const cols = process.stdout.columns || 80;
  const line = `\x1b[2m▸\x1b[0m ${text}`;
  return visibleWidth(line) <= cols ? line : `\x1b[2m▸\x1b[0m ${text.slice(0, cols - 3)}…`;
}

/** Writes the status line (if set), the divider, whatever's in
 *  `currentSuggestions` (possibly nothing), then the prompt/line beneath it,
 *  and records how many rows the variable parts took so the next clear
 *  knows exactly how far to erase. Does NOT recompute suggestions — callers
 *  that changed `rl.line` do that themselves first (see
 *  updateSuggestionsIfNeeded/refreshInputArea below). */
function redrawInputArea(): void {
  if (!rl) return;
  // Whatever was written immediately before this call may have left the
  // cursor mid-row with trailing, non-newline-terminated text — the
  // elapsed-time API ticker (writeRawAbove in openrouter.ts) in particular,
  // which deliberately omits its own trailing newline so a SUBSEQUENT
  // identical tick can overwrite it in place. Without resetting to a clean
  // row first, the status line below gets appended onto that leftover text
  // instead of starting fresh, and the real "\n" it ends with then
  // permanently commits that merged line to scrollback — exactly why the
  // per-second ticker used to spam a brand new scrollback line every single
  // second instead of ever overwriting the same line.
  readline.cursorTo(process.stdout, 0);
  readline.clearLine(process.stdout, 0);
  lastStatusRows = 0;
  if (statusLine) {
    process.stdout.write(renderStatusLine(statusLine) + "\n");
    lastStatusRows++;
  }
  process.stdout.write(dividerLine() + "\n");
  const colWidth = currentSuggestions.reduce((w, c) => Math.max(w, c.cmd.length), 0) + 3;
  for (const entry of currentSuggestions) {
    process.stdout.write(renderSuggestionLine(entry, colWidth) + "\n");
  }
  lastSuggestionRows = currentSuggestions.length;
  lastPanelRows = 0;
  if (panel) {
    for (const row of panel.rows()) {
      process.stdout.write(fitPanelRow(row) + "\n");
      lastPanelRows++;
    }
  }
  rl.prompt(true); // preserveCursor: true — re-renders label+line, cursor from rl.cursor
  lastPromptRows = currentPromptRows();
  drawModelStripBelow();
}

/**
 * The models row sits UNDER the prompt, where it reads as part of the input box and never pushes the prompt around. It is
 * written with relative moves only (down to the end of the prompt, one row below it, then back to where the cursor was), so a
 * screen that scrolls because the row is at the very bottom still comes out right. clearInputArea erases it as part of
 * "everything below the cursor".
 */
function drawModelStripBelow(): void {
  const shown = countdownRow ?? modelStrip;
  if (!rl || !shown) return;
  const pos = (rl as any).getCursorPos?.() as { rows: number; cols: number } | undefined;
  if (!pos) return;
  const down = Math.max(0, lastPromptRows - 1 - pos.rows);
  if (down > 0) readline.moveCursor(process.stdout, 0, down);
  process.stdout.write("\n" + renderStatusLine(shown));
  readline.moveCursor(process.stdout, 0, -(down + 1));
  readline.cursorTo(process.stdout, pos.cols);
}

/** Full refresh: recompute suggestions from the CURRENT line and redraw
 *  unconditionally. Used wherever the prompt's own content just changed for
 *  a reason other than a plain keystroke (a line was submitted, a new
 *  question was claimed, a claim settled) — those all need the prompt shown
 *  again regardless of whether the suggestion list happens to be unchanged. */
function refreshInputArea(): void {
  if (!rl) return;
  clearInputArea();
  currentSuggestions = computeSuggestions(rl.line);
  redrawInputArea();
}

/** Per-keystroke path: only pays for a clear+redraw when the suggestion set
 *  actually changed, so ordinary typing (no slash command in progress) never
 *  does extra work beyond readline's own already-fast in-place line update. */
function updateSuggestionsIfNeeded(): void {
  if (!rl) return;
  const next = computeSuggestions(rl.line);
  if (suggestionsEqual(next, currentSuggestions)) {
    // The line's own row count can still have changed (e.g. it just wrapped
    // to a second row) even when the suggestion set didn't — keep this
    // bookkeeping current so a LATER clear (a console.log, Esc, /stop) still
    // erases the right number of rows.
    lastPromptRows = currentPromptRows();
    return;
  }
  clearInputArea();
  currentSuggestions = next;
  redrawInputArea();
}

/**
 * Prints via `write` "above" the pinned prompt (and its suggestion panel,
 * when one is showing) without corrupting whatever the user has half-typed.
 * No-op passthrough (just calls `write()`) when the persistent input isn't
 * installed, so every caller — the console.log patch included — works
 * unchanged in a non-TTY/piped session.
 */
export function printAbove(write: () => void): void {
  if (!rl) {
    write();
    return;
  }
  clearInputArea();
  write();
  redrawInputArea();
}

/** Same idea for a raw write that bypasses console entirely — the elapsed-
 *  time ticker in openrouter.ts, currently a bare process.stdout.write. */
/** True while the pinned prompt is on screen, where a line written every second would scroll instead of updating in place. */
export function hasPinnedInput(): boolean {
  return !!rl;
}

export function writeRawAbove(s: string): void {
  printAbove(() => process.stdout.write(s));
}

/**
 * Settles a claim's answer promise. Also redraws whenever it actually flips
 * the pinned prompt back to the idle label — critical for the paste-debounce
 * path below, where this runs asynchronously, well after handleLine (and
 * whatever redraw IT did) already returned; without this, the screen would
 * keep showing the just-answered question's label until some unrelated
 * later keystroke happened to trigger a redraw.
 */
function settle(claim: ActiveClaim, answer: string): void {
  if (claim.settled) return;
  claim.settled = true;
  if (claim.settleTimer) clearTimeout(claim.settleTimer);
  if (activeClaim === claim) {
    activeClaim = undefined;
    setPrompt(IDLE_PROMPT);
    refreshInputArea();
  }
  claim.resolve(answer);
}

/** What stays in the scrollback after Enter: the pinned line is cleared on submit, so without this what you typed vanishes. */
export function echoedInput(text: string): string {
  const MAX = 600;
  const one = text.length > MAX ? `${text.slice(0, MAX)}… (+${text.length - MAX} more characters)` : text;
  return `\n\x1b[2m›\x1b[0m ${one}\n`;
}

function handleLine(rawLine: string): void {
  // Mid-paste, every embedded newline arrives as its own `line`: hold them
  // until the end marker instead of submitting each one.
  if (paste.pasting) {
    paste.line(rawLine);
    return;
  }
  const raw = paste.expand(rawLine);
  const trimmed = raw.trim();
  // Pressing Enter makes readline end the line with its own newline BEFORE this runs, so the cursor is one row below the prompt. clearInputArea
  // measures from the prompt's last row; from one row lower it stopped one row short and left the TOP row of the pinned area (the status line,
  // or the divider when there is none) on screen. That was the second copy of the progress line above what you typed. Step back up first.
  if (rl && process.stdout.isTTY) readline.moveCursor(process.stdout, 0, -1);
  if (trimmed) writeRawAbove(echoedInput(trimmed));

  // /stop always wins, regardless of what currently owns the line — same
  // priority a phone's Stop button or Esc already has over anything else.
  if (/^\/stop$/i.test(trimmed)) {
    runControl.requestAbort("keyboard (/stop)");
    // settle() already redraws when it flips the prompt back to idle; only
    // need to do it here ourselves when nothing was actually claimed.
    if (activeClaim) settle(activeClaim, "");
    else refreshInputArea();
    return;
  }

  // While the panel is open, Enter belongs to it (its own key handler picks the row), not to the prompt.
  if (panel) {
    refreshInputArea();
    return;
  }

  // A command that must work while a run is in flight (pairing a phone). Handled on the spot instead of being queued as
  // the answer to the next question; the run keeps going and the output scrolls above the pinned line as usual.
  const liveEntry = liveCommands.get(trimmed.toLowerCase());
  const live = liveEntry && (!liveEntry.when || liveEntry.when()) ? liveEntry.run : undefined;
  if (live) {
    if (activeClaim) activeClaim.lines.length = 0;
    refreshInputArea();
    void Promise.resolve()
      .then(live)
      .catch((err) => console.error(`[CONTROL] ${trimmed} failed: ${err?.message ?? err}`));
    return;
  }

  if (activeClaim) {
    const claim = activeClaim;
    claim.lines.push(raw);
    if (claim.settleTimer) clearTimeout(claim.settleTimer);
    claim.settleTimer = setTimeout(() => settle(claim, claim.lines.join("\n")), SETTLE_MS);
    // Immediate feedback for a fast multi-line paste's intermediate lines —
    // the label hasn't changed yet (still mid-paste), but the now-cleared
    // line buffer has. settle() (above) handles the label's own eventual
    // change back to idle once the whole paste actually finishes.
    refreshInputArea();
    return;
  }

  // Nothing is currently asking anything (a worker is mid-run) — queue it
  // exactly like a phone message that arrives with nothing pending: used the
  // instant anything is next asked, including the idle "what should I do"
  // prompt. Not a new mechanism — this is RunControl's own existing path.
  if (trimmed) runControl.provideForNextQuestion(trimmed);
  refreshInputArea();
}

/**
 * Tab-completion for slash commands — the standard readline `completer`
 * mechanism every Node CLI that supports this uses, not a custom renderer:
 * readline itself decides what to do with what this returns (auto-fill the
 * line on a single match, print a candidate list on several, do nothing on
 * none), so there's no bespoke redraw/cursor logic here to get wrong. Fires
 * only on an explicit Tab keypress — never on plain typing — and only ever
 * matches against the fixed, hardcoded DESKTOP_SLASH_COMMANDS list, so it
 * can't be steered into completing to anything unexpected.
 */
export function slashCompleter(line: string): [string[], string] {
  if (!line.startsWith("/")) return [[], line];
  const hits = DESKTOP_SLASH_COMMANDS.filter((c) => matchesTyped(c, line)).map((c) => c.cmd);
  // A single, unambiguous match auto-fills the line (readline's own
  // behavior for a one-element result) — trailing space lets the user keep
  // typing an argument (e.g. "/branch ") without an extra keystroke, and is
  // harmless for an argument-less command since every dispatch site already
  // trims input. Several matches instead print a plain candidate list
  // (readline's behavior for a multi-element result), left untouched so it
  // reads like a normal shell completion list rather than one with stray
  // trailing spaces — the live suggestion panel (see computeSuggestions)
  // already shows descriptions for that case.
  return hits.length === 1 ? [[`${hits[0]} `], line] : [hits, line];
}

function setup(): void {
  process.stdin.resume();
  // readline.createInterface itself puts a TTY input into raw mode and
  // manages keypress-level line editing (backspace, arrow-key history,
  // paste) internally — nothing here needs to touch setRawMode by hand,
  // which is what made the old design (five+ independent raw-mode
  // save/restore sites) fragile in the first place.
  rl = readline.createInterface({
    input: process.stdin,
    output: gatedOutput() as any,
    prompt: IDLE_PROMPT,
    terminal: true,
    completer: slashCompleter,
  });

  rl.on("line", handleLine);
  // Fires whenever the interface is closed out from under us unexpectedly
  // (should not happen in normal operation — pauseInput is the only other
  // closer, and it clears `rl` itself first) so state never points at a
  // dead interface.
  rl.once("close", () => {
    if (rl) rl = undefined;
  });

  // Registered AFTER readline.createInterface's own internal keypress
  // handling has already run for a given keystroke (Node fires listeners in
  // registration order), so rl.line/rl.cursor here reflect the keystroke
  // readline already applied.
  onKeypress = (_str, key) => {
    if (key?.ctrl && key.name === "v") {
      void pasteFromClipboard();
      return;
    }
    if (key?.name === "paste-start") {
      paste.start();
      return;
    }
    if (key?.name === "paste-end") {
      const settled = settlePaste(paste, rl?.line ?? "");
      if (rl) {
        if (settled.folded) {
          (rl as any).line = settled.line;
          (rl as any).cursor = settled.line.length;
        }
        // Always repainted: nothing of the paste was echoed while it arrived (see settlePaste).
        refreshInputArea();
      }
      return;
    }
    if (panel && !(key?.ctrl && key.name === "c")) {
      // While the panel is open every key belongs to it. readline has already applied the key to its own line (an arrow
      // loads history, a letter is inserted), so put the line back as it was.
      (rl as any).line = panelSavedLine;
      (rl as any).cursor = panelSavedLine.length;
      const outcome = panel.key(_str, key);
      if (outcome === "close") closePanel();
      else refreshInputArea();
      return;
    }
    if (key?.name === "escape") {
      // /stop is the primary way to interrupt from the keyboard, reachable whether or not raw keypress detection behaves in a
      // given terminal. Esc also works, but only deliberately: see decideEscape.
      const now = Date.now();
      const act = decideEscape({ now, panelClosedAt, line: rl?.line ?? "", armedAt: escArmedAt });
      if (act === "clear" && rl) {
        (rl as any).line = "";
        (rl as any).cursor = 0;
        refreshInputArea();
      } else if (act === "arm") {
        escArmedAt = now;
        console.log("[CONTROL] Press Esc again within 2 seconds to stop the run, or type /stop.");
      } else if (act === "abort") {
        escArmedAt = 0;
        runControl.requestAbort("keyboard (Esc)");
      }
      return;
    }
    if (key?.ctrl && key.name === "c") {
      // Raw mode intercepts Ctrl-C as a plain keystroke instead of letting
      // the terminal driver raise SIGINT — re-raised by hand here, exactly
      // as the retired installEscToAbort did, or Ctrl-C would silently do
      // nothing for the whole interactive session.
      process.emit("SIGINT");
      return;
    }
    // Every other keystroke (including Tab, after readline's own completer
    // has already run) — keep the live suggestion panel in sync with
    // whatever's now typed.
    updateSuggestionsIfNeeded();
  };
  process.stdin.on("keypress", onKeypress);
  // Tell the host terminal this app handles paste markers itself, so it stops
  // showing its own "paste N lines / paste as one line?" confirmation.
  if (process.stdout.isTTY) {
    process.stdout.write(BRACKETED_PASTE_ON);
    if (!exitHookSet) {
      exitHookSet = true;
      // Never leave the user's shell in bracketed-paste mode after we exit.
      process.once("exit", () => process.stdout.write(BRACKETED_PASTE_OFF));
    }
  }

  redrawInputArea();
}

/**
 * Installs the persistent input line for the life of the interactive
 * session. TTY-only; a non-interactive/piped session (or a terminal that
 * doesn't support raw mode) gets a no-op teardown and every prompt in this
 * module transparently falls back to the old one-shot-readline behavior via
 * claim()'s own guard.
 */
export function installPersistentInput(): () => void {
  // Both failure modes used to return the same silent no-op as success under
  // the retired installEscToAbort — someone hits Esc (or now, types /stop),
  // nothing happens, with no way to tell "this terminal can't do that" from
  // "it's broken". An IDE-embedded terminal panel routinely fails one or
  // both of these checks even though it looks like an ordinary interactive
  // terminal.
  if (!process.stdin.isTTY) {
    console.warn(
      "[CONTROL] ⚠️ The pinned input line is unavailable in this terminal (stdin is not a TTY) — use Ctrl+C to stop instead."
    );
    return () => {};
  }
  if (typeof process.stdin.setRawMode !== "function") {
    console.warn(
      "[CONTROL] ⚠️ The pinned input line is unavailable in this terminal (raw input mode is unsupported here) — use Ctrl+C to stop instead."
    );
    return () => {};
  }
  installed = true;
  setup();
  return () => {
    // Leaving for good: erase the pinned area (status, divider, prompt, the models row under it) so the shell's own prompt starts
    // on a clean row. Left on screen, the models row looks like text typed at the shell prompt, and typing over it garbles both.
    if (rl && process.stdout.isTTY) {
      try {
        clearInputArea();
      } catch {
        // a terminal that cannot move the cursor keeps what it has
      }
    }
    installed = false;
    teardown();
  };
}

function teardown(): void {
  if (process.stdout.isTTY) process.stdout.write(BRACKETED_PASTE_OFF);
  if (onKeypress) process.stdin.off("keypress", onKeypress);
  onKeypress = undefined;
  rl?.close();
  rl = undefined;
}

/**
 * Closes the persistent interface entirely so a caller that needs true
 * exclusive raw stdin (askHidden's masked input, the /model /model-sort
 * /api-key menu pickers' own ESC-aware prompts) doesn't have two things
 * reacting to the same keystrokes. Close-and-recreate rather than
 * rl.pause()/resume(): askHidden unconditionally calls input.resume() as
 * part of its own contract, which would silently re-enable flow to this
 * interface's still-attached listeners too if they weren't fully torn down.
 */
/** True once the persistent input line is installed for this session, whether or not it is paused right now. */
export function inputInstalled(): boolean {
  return installed;
}

/** True while the persistent input line is installed and listening (not paused). */
export function inputActive(): boolean {
  return installed && Boolean(rl);
}

export function pauseInput(): void {
  if (!installed || !rl) return;
  teardown();
}

/** Recreates the persistent interface after pauseInput(). No-op if it was
 *  never installed in the first place, or is already active. */
export function resumeInput(): void {
  if (!installed || rl) return;
  setup();
  // The menus that ran in between each closed their own readline, and closing one pauses stdin and drops raw mode. The new
  // interface asks for both, but say it outright: a terminal left cooked or paused only delivers a line once Enter is pressed.
  process.stdin.resume();
  process.stdin.setRawMode?.(true);
}

/**
 * Claims the next submitted line(s) as the answer to `query`, exactly like
 * the old per-call startPrompt did — same shape, same multi-line-paste
 * debounce — but reusing the ONE persistent interface instead of creating
 * its own. Falls back to a private one-shot readline when the persistent
 * input was never installed (non-TTY), so every caller works unchanged
 * either way.
 */
export function claim(query: string): CancellablePrompt {
  if (!rl) return legacyClaim(query);

  // Discard anything the user had half-typed under the PREVIOUS owner (the
  // idle default prompt, or nothing) rather than letting it silently become
  // part of this new question's answer.
  (rl as any).line = "";
  (rl as any).cursor = 0;

  const claimObj: ActiveClaim = {
    lines: [],
    settled: false,
    resolve: () => {},
    reject: () => {},
  };
  const answer = new Promise<string>((resolve, reject) => {
    claimObj.resolve = resolve;
    claimObj.reject = reject;
  });

  activeClaim = claimObj;
  setPrompt(query);
  refreshInputArea();

  return {
    answer,
    cancel: () => {
      if (claimObj.settled) return;
      claimObj.settled = true;
      if (claimObj.settleTimer) clearTimeout(claimObj.settleTimer);
      if (activeClaim === claimObj) {
        activeClaim = undefined;
        setPrompt(IDLE_PROMPT);
        refreshInputArea();
      }
      claimObj.reject(new Error("prompt cancelled"));
    },
  };
}

/**
 * The original startPrompt implementation, verbatim in spirit — used only
 * when the persistent interface isn't installed (non-interactive/piped
 * stdin, or a terminal without raw-mode support). Owns its own short-lived
 * readline.Interface exactly as before.
 */
function legacyClaim(query: string): CancellablePrompt {
  process.stdin.resume();
  const wasRaw = Boolean((process.stdin as any).isRaw);
  process.stdin.setRawMode?.(false);
  const local = readline.createInterface({ input: process.stdin, output: process.stdout });

  const lines: string[] = [];
  let settleTimer: NodeJS.Timeout | undefined;
  let settled = false;

  const doSettle = (): boolean => {
    if (settled) return false;
    settled = true;
    if (settleTimer) clearTimeout(settleTimer);
    process.stdin.setRawMode?.(wasRaw);
    return true;
  };

  const answer = new Promise<string>((resolve, reject) => {
    const finish = () => {
      if (!doSettle()) return;
      local.close();
      resolve(lines.join("\n"));
    };
    local.on("line", (line) => {
      lines.push(line);
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(finish, SETTLE_MS);
    });
    local.once("close", () => {
      if (doSettle()) reject(new Error("prompt cancelled"));
    });
    process.stdout.write(query);
  });

  return { answer, cancel: () => local.close() };
}
