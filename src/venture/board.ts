import fs from "node:fs";
import { readPin } from "../uiBank.js";
import path from "node:path";
import type { Candidate } from "./candidates.js";
import type { IdeaReport } from "./feed.js";
import { ideaReportOf } from "./ideaReport.js";
import { allChecks, needsRuleTracking, readSite, type BuildCheck } from "./buildJudge.js";
import { redactDeep } from "../outputRedaction.js";
import type { Rollup } from "./ledger.js";

/**
 * The Design Handoff Artboard: what a phone shows for a finished build, in place of a page to run. It is data only: two pictures of the
 * built site (desktop and mobile), the colours and fonts the site really uses, and the review facts (scores, price, spend, how it earns money
 * and the Build Judge's checklist). The interactive index.html stays on the computer for testing in a real browser; nothing from it is sent.
 */
export const BOARD_FILE = "HANDOFF_BOARD.json";
export const BOARD_VERSION = 1;

/** The most the board may weigh on the wire, pictures included. */
export const MAX_BOARD_BYTES = 8 * 1024 * 1024;

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
} as const;
export type ViewportName = keyof typeof VIEWPORTS;

/** The tallest page picture taken, in CSS pixels. */
export const MAX_PAGE_HEIGHT = 8000;
/**
 * Pictures are taken at twice the page's own pixel size (a phone has about 2.6 device pixels to each CSS pixel, so one pixel per CSS pixel looks soft the moment it is enlarged) and cut
 * into strips of TILE_HEIGHT CSS pixels: one tall picture would be shrunk by the phone to fit its largest image size, which blurs it again. The strips are the same page, top to bottom.
 */
export const SHOT_SCALE = 2;
export const TILE_HEIGHT = 1000;
/** The most a viewport's strips may weigh together, in bytes, before their JPEG quality is lowered. */
const MAX_VIEWPORT_BYTES: Record<string, number> = { desktop: 3_000_000, mobile: 1_800_000 };

/** The strips a page of this height is cut into: [start, height] in CSS pixels. */
export function tileRanges(pageHeight: number, tile: number = TILE_HEIGHT): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < pageHeight; y += tile) out.push([y, Math.min(tile, pageHeight - y)]);
  return out;
}

export interface BoardShot {
  viewport: ViewportName;
  width: number;
  height: number;
  mime: "image/jpeg" | "image/png";
  /** The picture, base64: the top of the page (the first strip), or the whole page for an older board or a short page. */
  data: string;
  /** CSS pixels the `data` picture covers from the top, when it is only the first strip of a taller page. */
  tileHeight?: number;
  /** How many picture pixels there are to each CSS pixel (2 for the strips). */
  scale?: number;
  /** The rest of the page after the first strip, top to bottom. `y` and `h` are in CSS pixels. */
  more?: { y: number; h: number; data: string }[];
}

export interface BoardColors {
  bg: string | null;
  surface: string | null;
  text: string | null;
  muted: string | null;
  accent: string | null;
  border: string | null;
}

export interface Board {
  version: typeof BOARD_VERSION;
  idea: string;
  name: string;
  runId: string;
  at: string;
  model: "saas" | "licensed_tool";
  valueMoat: string;
  /** Set when a judge moved the idea from a subscription to a licensed tool. */
  reclassifiedFrom?: "saas" | "licensed_tool";
  pricing: string;
  usersFor500: number | null;
  spend: { discovery: number; build: number };
  /** The three things the judges score, each out of 10. The demand evidence is the grounding, not a score of its own. */
  scores: { feasibility: number; willingnessToPay: number; differentiation: number };
  grounding: Candidate["grounding"];
  design: {
    colors: BoardColors;
    fonts: { heading: string | null; body: string | null; stack: string | null };
    /** The design step's style id (for example "swiss"), when it wrote one. */
    shell: string | null;
    /** The pinned look from the UI bank, when there is one: what it is and why it won the choice of three. */
    look?: { palette: string; mode: "dark" | "light"; heading: string; body: string; sections: string[]; chosen?: { n: number; of: number; role: string; why: string } };
  };
  judge: { ok: boolean; checks: { id: string; label: string; ok: boolean }[] };
  /** The Inventor's report on the idea: what it is, who pays, the numbers, the risks and the first test. */
  report?: IdeaReport;
  screens: BoardShot[];
  /** Why there are no pictures, when there are none: the board still carries everything else. */
  screensNote?: string;
}

// ------------------------------------------------------------------------------------------------ design tokens

const COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|hsl)a?\(\s*[-0-9.%\s,/]+\))$/i;
/** Names a build might give each role, most specific first. */
const ROLE_NAMES: Record<keyof BoardColors, string[]> = {
  bg: ["--bg", "--color-background", "--background", "--color-bg", "--page"],
  surface: ["--surface", "--color-surface", "--card", "--panel"],
  text: ["--text", "--fg", "--color-text", "--color-foreground", "--color-text-primary", "--foreground", "--ink"],
  muted: ["--muted", "--mut", "--color-muted", "--color-text-muted", "--color-text-secondary", "--text-muted"],
  accent: ["--accent", "--acc", "--color-accent", "--primary", "--color-primary-600", "--color-brand-1", "--color-primary"],
  border: ["--border", "--line", "--color-border", "--rule", "--hairline"],
};

/** The custom properties declared in the first :root block of each stylesheet text, last declaration winning. */
export function cssVariables(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of css.matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const d of block[1]!.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);?/g)) out.set(d[1]!, d[2]!.replace(/\/\*.*?\*\//g, "").trim());
  }
  return out;
}

/** A value that can be shown as a swatch: a plain colour, or one var() reference to another variable that is. Anything else is not trusted. */
function resolveColor(vars: ReadonlyMap<string, string>, value: string | undefined, depth = 0): string | null {
  if (!value) return null;
  const v = value.trim();
  if (COLOR.test(v)) return v.length <= 40 ? v.toLowerCase() : null;
  const ref = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^)]*)?\)$/.exec(v);
  return ref && depth < 3 ? resolveColor(vars, vars.get(ref[1]!), depth + 1) : null;
}

export function extractColors(css: string): BoardColors {
  const vars = cssVariables(css);
  const pick = (role: keyof BoardColors): string | null => {
    for (const name of ROLE_NAMES[role]) {
      const c = resolveColor(vars, vars.get(name));
      if (c) return c;
    }
    return null;
  };
  return { bg: pick("bg"), surface: pick("surface"), text: pick("text"), muted: pick("muted"), accent: pick("accent"), border: pick("border") };
}

const FONT = /^[A-Za-z0-9 ,'"._-]{1,120}$/;
const font = (v: unknown): string | null => (typeof v === "string" && FONT.test(v.trim()) ? v.trim() : null);

/** Fonts and style: the design step's own record when there is one, else what the site's CSS says. */
export function extractFonts(dir: string, css: string): Board["design"]["fonts"] & { shell: string | null } {
  let heading: string | null = null;
  let body: string | null = null;
  let shell: string | null = null;
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, "design-system", "design.json"), "utf8")) as Record<string, unknown>;
    heading = font(d.heading);
    body = font(d.body);
    shell = typeof d.style === "string" && /^[a-z0-9 _-]{1,40}$/i.test(d.style) ? d.style : null;
  } catch {
    // no design record: fall back to the CSS below
  }
  const vars = cssVariables(css);
  const stack = font(vars.get("--font-body") ?? vars.get("--font-sans") ?? vars.get("--font") ?? /body\s*\{[^}]*font-family\s*:\s*([^;}]+)/i.exec(css)?.[1]) ?? null;
  return { heading: heading ?? font(vars.get("--font-heading") ?? vars.get("--font-display")), body: body ?? stack, stack, shell };
}

/** The look pinned into the build from the UI bank, as the board shows it; nothing when the build has none. */
function pinnedLook(dir: string): { look: NonNullable<Board["design"]["look"]> } | Record<string, never> {
  const pin = readPin(path.join(dir, "design-system"));
  if (!pin) return {};
  const c = pin.look.chosen;
  return {
    look: {
      palette: pin.palette.name,
      mode: pin.palette.mode,
      heading: pin.pairing.heading,
      body: pin.pairing.body,
      sections: pin.patterns.map((p) => p.name).slice(0, 12),
      ...(c ? { chosen: { n: c.n, of: c.of, role: c.role, why: String(c.why).slice(0, 600) } } : {}),
    },
  };
}

/** Every stylesheet the build has that could carry the tokens: its own CSS, the design system's tokens, and the page's style blocks. */
function allCss(dir: string): string {
  const out: string[] = [];
  const add = (file: string): void => {
    try {
      out.push(fs.readFileSync(file, "utf8").slice(0, 300_000));
    } catch {
      // not there
    }
  };
  add(path.join(dir, "design-system", "tokens.css"));
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isFile() && /\.css$/i.test(e.name)) add(path.join(dir, e.name));
  } catch {
    // no folder
  }
  const page = readSite(dir).page;
  for (const m of page.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) out.push(m[1]!.slice(0, 300_000));
  return out.join("\n");
}

// ------------------------------------------------------------------------------------------------ pictures

export type Shots = { shots: BoardShot[]; note?: string };

/**
 * A picture of the built index.html at each viewport, through the headless browser the harness already depends on. The page is opened from
 * disk with every network request refused, so nothing it asks for leaves the computer. Without a browser the board has no pictures and says why.
 */
export async function captureShots(dir: string, timeoutMs = 20000): Promise<Shots> {
  const index = path.join(dir, "index.html");
  if (!fs.existsSync(index)) return { shots: [], note: "There is no index.html to take a picture of." };
  type Page = { goto(u: string, o?: object): Promise<unknown>; screenshot(o?: object): Promise<Buffer>; waitForTimeout(ms: number): Promise<void>; evaluate(expression: string): Promise<unknown> };
  type Ctx = { newPage(): Promise<Page>; route(p: string, h: (r: { request(): { url(): string }; continue(): Promise<void>; abort(): Promise<void> }) => unknown): Promise<void>; close(): Promise<void> };
  let pw: { chromium: { launch(o?: object): Promise<{ newContext(o?: object): Promise<Ctx>; close(): Promise<void> }> } };
  try {
    pw = (await import("playwright")) as unknown as typeof pw;
  } catch {
    return { shots: [], note: "No headless browser is installed on the computer, so there are no pictures. Run: npx playwright install chromium" };
  }
  let browser: Awaited<ReturnType<typeof pw.chromium.launch>>;
  try {
    browser = await pw.chromium.launch({ timeout: timeoutMs });
  } catch (err) {
    return { shots: [], note: `The headless browser could not start (${String((err as Error).message ?? err).split("\n")[0]!.slice(0, 120)}). Run: npx playwright install chromium` };
  }
  const shots: BoardShot[] = [];
  try {
    for (const name of Object.keys(VIEWPORTS) as ViewportName[]) {
      const v = VIEWPORTS[name];
      const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: SHOT_SCALE, acceptDownloads: false, serviceWorkers: "block" });
      try {
        await ctx.route("**/*", (r) => (/^(file:|data:|about:|blob:)/i.test(r.request().url()) ? r.continue() : r.abort()));
        const page = await ctx.newPage();
        await page.goto(`file:///${index.replace(/\\/g, "/").replace(/^\//, "")}`, { timeout: timeoutMs, waitUntil: "load" });
        await page.waitForTimeout(300);
        // The whole page, not just what is on screen at first: its real height (never less than the window, never more than MAX_PAGE_HEIGHT, so a page that grows forever cannot make a huge picture).
        const found = Number(await page.evaluate("Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)"));
        const height = Math.min(MAX_PAGE_HEIGHT, Math.max(v.height, Number.isFinite(found) ? Math.round(found) : v.height));
        const strips = tileRanges(height);
        const takeAll = async (quality: number): Promise<Buffer[]> => {
          const out: Buffer[] = [];
          for (const [y, h] of strips) out.push(await page.screenshot({ type: "jpeg", quality, fullPage: true, clip: { x: 0, y, width: v.width, height: h } }));
          return out;
        };
        let tiles: Buffer[] = [];
        for (const quality of [80, 66, 52, 40]) {
          tiles = await takeAll(quality);
          if (tiles.reduce((n, b) => n + b.length, 0) <= (MAX_VIEWPORT_BYTES[name] ?? 2_000_000)) break;
        }
        const [first, ...rest] = tiles;
        shots.push({
          viewport: name,
          width: v.width,
          height,
          mime: "image/jpeg",
          data: first!.toString("base64"),
          tileHeight: strips[0]![1],
          scale: SHOT_SCALE,
          ...(rest.length ? { more: rest.map((b, i) => ({ y: strips[i + 1]![0], h: strips[i + 1]![1], data: b.toString("base64") })) } : {}),
        });
      } finally {
        await ctx.close();
      }
    }
  } catch (err) {
    return { shots, note: `Some pictures could not be taken (${String((err as Error).message ?? err).split("\n")[0]!.slice(0, 120)}).` };
  } finally {
    await browser.close().catch(() => undefined);
  }
  return { shots };
}

// ------------------------------------------------------------------------------------------------ the board

export interface BoardInput {
  candidate: Candidate;
  dir: string;
  runId: string;
  rollup: Rollup | null;
  /** Take pictures. Only when true, as for the page on the computer. */
  screenshot?: boolean;
  /** How pictures are taken; the real browser by default. */
  capture?: (dir: string) => Promise<Shots>;
  now?: () => Date;
}

/** The checklist as the Build Judge sees the finished files. */
export function boardChecks(model: Board["model"], dir: string, tracking = false): BuildCheck[] {
  return allChecks(model, dir, tracking);
}

export async function buildBoard(i: BoardInput): Promise<Board> {
  const c = i.candidate;
  const css = allCss(i.dir);
  const fonts = extractFonts(i.dir, css);
  const checks = boardChecks(c.idea.monetizationModel, i.dir, needsRuleTracking(c.idea));
  const shots: Shots = i.screenshot !== true ? { shots: [], note: "Pictures were turned off for this run." } : await (i.capture ?? captureShots)(i.dir);
  const board: Board = {
    version: BOARD_VERSION,
    idea: c.slug,
    name: c.name.slice(0, 80),
    runId: i.runId,
    at: (i.now ?? (() => new Date()))().toISOString(),
    model: c.idea.monetizationModel,
    valueMoat: c.idea.valueMoat.slice(0, 400),
    ...(c.idea.reclassifiedFrom ? { reclassifiedFrom: c.idea.reclassifiedFrom } : {}),
    pricing: c.pricing.slice(0, 120),
    usersFor500: c.usersFor500,
    spend: { discovery: i.rollup?.discovery ?? 0, build: i.rollup?.build[c.slug] ?? 0 },
    scores: { feasibility: c.scores.feasibility, willingnessToPay: c.scores.willingnessToPay, differentiation: c.scores.differentiation },
    grounding: c.grounding,
    design: { colors: extractColors(css), fonts: { heading: fonts.heading, body: fonts.body, stack: fonts.stack }, shell: fonts.shell, ...pinnedLook(i.dir) },
    judge: { ok: checks.every((k) => k.ok), checks: checks.map((k) => ({ id: k.id, label: k.label, ok: k.ok })) },
    report: ideaReportOf(c.idea),
    screens: shots.shots,
    ...(shots.note ? { screensNote: shots.note } : {}),
  };
  // The words are redacted like every other file a run writes; the pictures are not, since redaction reads text and could change image bytes.
  const { screens, ...words } = board;
  return fitBoard({ ...redactDeep(words), screens });
}

/** The board as it is sent: pictures are dropped, biggest first, until it fits, and the board says so. */
export function fitBoard(board: Board): Board {
  const size = (b: Board): number => Buffer.byteLength(JSON.stringify(b));
  let out = board;
  while (size(out) > MAX_BOARD_BYTES && out.screens.length > 0) {
    const weight = (s: BoardShot): number => s.data.length + (s.more ?? []).reduce((n, t) => n + t.data.length, 0);
    const biggest = [...out.screens].sort((a, b) => weight(b) - weight(a))[0]!;
    out = { ...out, screens: out.screens.filter((s) => s !== biggest), screensNote: `The ${biggest.viewport} picture was too large to send.` };
  }
  return out;
}

/** Writes HANDOFF_BOARD.json into the build's folder. Returns its path. */
export async function writeBoard(i: BoardInput): Promise<{ file: string; board: Board; bytes: number }> {
  const board = await buildBoard(i);
  const file = path.join(i.dir, BOARD_FILE);
  const text = JSON.stringify(board);
  fs.writeFileSync(file, text);
  return { file, board, bytes: Buffer.byteLength(text) };
}
