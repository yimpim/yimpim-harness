/**
 * The vision pass for a finished build: does the page look the way its chosen design intended? After a build has passed the Build Judge and runs, the page is opened in a headless
 * browser at 1280x800 and at 390x844 (full-page pictures), a deterministic layout check reads the page's geometry, and a vision model compares the pictures with the design's
 * intended hierarchy on five things only: the hero graphic, the balance of grids, where controls sit, anything redundant or left over, and spacing and rhythm. Whatever either finds goes into ONE
 * targeted fix pass (CSS and HTML only; the product's behaviour and copy are not changed). The page is then looked at once more and the build is marked ready either way:
 * what is still wrong is written down for a person, never looped on.
 *
 * Two parts are code, not a model: the geometry check (overflow, broken images, empty sections, uneven grid rows) and the cap on passes. The model only describes what it sees.
 */
import fs from "node:fs";
import path from "node:path";
import { parseLenient } from "../jsonRepair.js";
import { PAGE_RULES } from "./prompts.js";

export interface Viewport {
  name: "desktop" | "phone";
  width: number;
  height: number;
}
export const VIEWPORTS: Viewport[] = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
];

export const AREAS = ["hero", "grid", "controls", "redundant", "spacing"] as const;
export type Area = (typeof AREAS)[number];

export interface Issue {
  area: Area | "layout";
  viewport: "desktop" | "phone" | "both";
  finding: string;
  /** One concrete CSS or HTML change. */
  fix: string;
  /** Set on a measured finding that has one known remedy: a model finding about the same thing is dropped in its favour. */
  kind?: "panes" | "strip" | "scroll";
}

/** What a model says when it means the same as a measured finding of that kind. */
const KIND_WORDS: Record<NonNullable<Issue["kind"]>, RegExp> = {
  panes: /(column|panel|preview|canvas|workspace|sidebar|controls?)[^.]*(tall|height|blank|gap|unequal|uneven|stretch|level)|(tall|height|blank|gap|unequal|uneven)[^.]*(column|panel|preview|canvas|workspace|sidebar)/i,
  strip: /(strip|standards|badges?|chips?|pills?)[^.]*(row|rows|ragged|uneven|equal|height|wrap|wraps|orphan|alone)/i,
  scroll: /(wider than|scrolls? sideways|horizontal(ly)? scroll|cut off at the right|overflow)/i,
};

export interface Shot {
  viewport: Viewport["name"];
  /** Absolute path of the PNG. */
  file: string;
  /** The picture as a data URL, for the model. */
  data: string;
}

export interface Capture {
  shots: Shot[];
  /** What the geometry check found, as issues. */
  geometry: Issue[];
}
export type Capturer = (dir: string, outDir: string, label: string) => Promise<Capture | { skipped: string }>;

// ---- the geometry check and the pictures -------------------------------------------------------------------------------------------------------------------------

/** Runs in the page: overflow, broken images, empty sections, and rows of a grid that are uneven. Written without backslashes so it can be carried as plain text. */
export const PAGE_FACTS = `(function () {
  var out = { overflow: 0, broken: [], empty: [], grids: [], squeezed: [], header: null, footer: null, canvases: [], panes: [], unequal: [], clipped: [], vh: window.innerHeight, vw: document.documentElement.clientWidth };
  var doc = document.documentElement;
  out.overflow = Math.max(0, doc.scrollWidth - doc.clientWidth);
  var imgs = document.querySelectorAll("img");
  for (var i = 0; i < imgs.length; i++) {
    var im = imgs[i];
    if (im.complete && im.naturalWidth === 0 && im.getAttribute("src")) out.broken.push(String(im.getAttribute("src")).slice(0, 60));
  }
  var secs = document.querySelectorAll("main section, section");
  for (var s = 0; s < secs.length; s++) {
    var r = secs[s].getBoundingClientRect();
    if (r.height > 120 && (secs[s].textContent || "").trim().length === 0 && secs[s].querySelectorAll("svg,img,canvas,input,button,video").length === 0) out.empty.push(secs[s].id ? "#" + secs[s].id : secs[s].className ? "." + String(secs[s].className).split(" ")[0] : "section");
  }
  var texts = document.querySelectorAll("p,li,span,div,td,label,h1,h2,h3,h4");
  for (var t = 0; t < texts.length && out.squeezed.length < 4; t++) {
    var te = texts[t];
    var own = "";
    for (var c = 0; c < te.childNodes.length; c++) if (te.childNodes[c].nodeType === 3) own += te.childNodes[c].textContent;
    own = own.trim();
    if (own.length < 12) continue;
    var tr = te.getBoundingClientRect();
    var lh = parseFloat(getComputedStyle(te).lineHeight) || 18;
    var words = own.split(/ +/).length;
    if (tr.width > 0 && ((tr.width < 120 && tr.height / lh >= 5) || (words >= 4 && tr.height / lh >= words * 0.7))) out.squeezed.push(own.slice(0, 40));
  }
  var all = document.querySelectorAll("body *");
  for (var g = 0; g < all.length && out.grids.length < 12; g++) {
    var el = all[g];
    var cs = getComputedStyle(el);
    var multi = cs.display === "grid" || (cs.display === "flex" && cs.flexWrap === "wrap");
    if (!multi) continue;
    var kids = [];
    for (var k = 0; k < el.children.length; k++) {
      var kr = el.children[k].getBoundingClientRect();
      if (kr.width > 8 && kr.height > 8) kids.push(kr);
    }
    if (kids.length < 4) continue;
    var rows = {};
    for (var q = 0; q < kids.length; q++) {
      var key = String(Math.round(kids[q].top / 6));
      rows[key] = (rows[key] || 0) + 1;
    }
    var counts = Object.keys(rows).sort(function (a, b) { return Number(a) - Number(b); }).map(function (kk) { return rows[kk]; });
    var gid = el.id ? "#" + el.id : el.className ? "." + String(el.className).split(" ")[0] : el.tagName.toLowerCase();
    var tallest = 0; for (var th = 0; th < kids.length; th++) tallest = Math.max(tallest, kids[th].height);
    out.grids.push({ id: gid, counts: counts, small: tallest < 60 });
    var byRow = {};
    for (var u = 0; u < kids.length; u++) { var rk = String(Math.round(kids[u].top / 6)); (byRow[rk] = byRow[rk] || []).push(kids[u].height); }
    for (var rk2 in byRow) {
      var hs = byRow[rk2];
      if (hs.length < 2) continue;
      var lo = Math.min.apply(null, hs), hi = Math.max.apply(null, hs);
      if (hi < 140 && hi - lo > 10 && hi / lo > 1.3 && out.unequal.length < 3) { out.unequal.push({ id: gid, min: Math.round(lo), max: Math.round(hi) }); break; }
    }
  }
  var nav = document.querySelector("header nav, nav, header");
  if (nav) {
    var host = nav.closest("header") || nav;
    var hr = host.getBoundingClientRect(), nr = nav.getBoundingClientRect();
    var pos = [getComputedStyle(host).position, getComputedStyle(nav).position];
    var items = nav.querySelectorAll("a,button,img,svg");
    var left = 1e9, right = 0;
    for (var n = 0; n < items.length; n++) {
      var ir = items[n].getBoundingClientRect();
      if (ir.width < 2) continue;
      left = Math.min(left, ir.left);
      right = Math.max(right, ir.right);
    }
    // rows: only the plain links (not the brand, a logo or a button), by the vertical centre of each, so a taller brand or a call to action never counts as another row
    var navLinks = nav.querySelectorAll("a"), centres = {};
    for (var nl = 0; nl < navLinks.length; nl++) {
      var lk = navLinks[nl];
      if (lk.querySelector("img,svg") || /brand|logo|btn|button|cta/i.test(String(lk.className))) continue;
      var lr = lk.getBoundingClientRect();
      if (lr.width < 2 || lr.height < 2) continue;
      centres[Math.round((lr.top + lr.height / 2) / 14)] = 1;
    }
    // collisions: any two links or buttons in the header whose boxes overlap (neither inside the other)
    var boxes = host.querySelectorAll("a,button"), overlaps = 0;
    for (var b1 = 0; b1 < boxes.length; b1++) for (var b2 = b1 + 1; b2 < boxes.length; b2++) {
      if (boxes[b1].contains(boxes[b2]) || boxes[b2].contains(boxes[b1])) continue;
      var r1 = boxes[b1].getBoundingClientRect(), r2 = boxes[b2].getBoundingClientRect();
      if (r1.width < 2 || r2.width < 2) continue;
      if (Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left) > 2 && Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top) > 2) overlaps++;
    }
    for (var b3 = 0; b3 < boxes.length; b3++) if (boxes[b3].clientWidth > 1 && boxes[b3].scrollWidth > boxes[b3].clientWidth + 2 && getComputedStyle(boxes[b3]).overflow === "visible") overlaps++;
    out.header = { width: Math.round(Math.max(hr.width, nr.width)), top: Math.round(Math.min(hr.top, nr.top)), floating: pos.indexOf("fixed") >= 0 || pos.indexOf("absolute") >= 0, rows: Object.keys(centres).length, span: right > left ? Math.round(right - left) : 0, overlaps: overlaps };
  }
  // items of a row that sit outside the window or outside the box that holds them: an offset or clipped strip
  for (var sc = 0; sc < all.length && out.clipped.length < 2; sc++) {
    var se = all[sc], scs = getComputedStyle(se);
    if (scs.display !== "flex" && scs.display !== "grid" && scs.display !== "inline-flex") continue;
    var ser = se.getBoundingClientRect(), outside = 0, small = 0, total = 0;
    for (var sk = 0; sk < se.children.length; sk++) {
      var ck = se.children[sk].getBoundingClientRect();
      if (ck.width < 8 || ck.height < 8) continue;
      total++;
      if (ck.height < 160) small++;
      if (ck.left < -1 || ck.right > out.vw + 1 || ck.left < ser.left - 2 || ck.right > ser.right + 2) outside++;
    }
    if (total >= 3 && small === total && outside > 0) out.clipped.push({ id: se.id ? "#" + se.id : se.className ? "." + String(se.className).split(" ")[0] : se.tagName.toLowerCase(), count: outside });
  }
  var ft = document.querySelector("footer");
  if (ft) out.footer = { text: (ft.innerText || "").trim().length, links: ft.querySelectorAll("a[href]").length };
  var cv = document.querySelectorAll("canvas,[class*=canvas],[class*=plot],[class*=preview],[class*=stage]");
  for (var c2 = 0; c2 < cv.length && out.canvases.length < 2; c2++) {
    var cr = cv[c2].getBoundingClientRect();
    if (cr.height > out.vh * 0.45 + 2 && cr.width > 100 && (cv[c2].textContent || "").trim().length < 160) out.canvases.push({ id: cv[c2].id ? "#" + cv[c2].id : cv[c2].className ? "." + String(cv[c2].className).split(" ")[0] : cv[c2].tagName.toLowerCase(), h: Math.round(cr.height) });
  }
  for (var a = 0; a < all.length && out.panes.length < 2; a++) {
    var pe = all[a], pcs = getComputedStyle(pe);
    if (pcs.display !== "grid" && pcs.display !== "flex") continue;
    var side = [];
    for (var pk = 0; pk < pe.children.length; pk++) { var pr = pe.children[pk].getBoundingClientRect(); if (pr.width > 180 && pr.height > 150) side.push(pr); }
    if (side.length < 2 || side.length > 3 || Math.abs(side[0].top - side[side.length - 1].top) > 8) continue;
    var hh = side.map(function (x) { return x.height; });
    var mn = Math.min.apply(null, hh), mx = Math.max.apply(null, hh);
    if (mx > mn * 1.4 && mx - mn > 300) out.panes.push({ id: pe.id ? "#" + pe.id : pe.className ? "." + String(pe.className).split(" ")[0] : pe.tagName.toLowerCase(), min: Math.round(mn), max: Math.round(mx) });
  }
  return JSON.stringify(out);
})()`;

interface Facts {
  overflow: number;
  broken: string[];
  empty: string[];
  grids: { id: string; counts: number[]; small?: boolean }[];
  squeezed: string[];
  // measured since the layout lessons: all optional, so a measurement without them still reads
  vh?: number;
  vw?: number;
  header?: { width: number; top: number; floating: boolean; rows: number; span: number; overlaps?: number } | null;
  footer?: { text: number; links: number } | null;
  canvases?: { id: string; h: number }[];
  panes?: { id: string; min: number; max: number }[];
  unequal?: { id: string; min: number; max: number }[];
  clipped?: { id: string; count: number }[];
}

/** Issues from what the page reported at one size. */
export function geometryIssues(vp: Viewport["name"], f: Facts): Issue[] {
  const out: Issue[] = [];
  if (f.overflow > 1) out.push({ area: "layout", viewport: vp, finding: `The page is ${f.overflow}px wider than the ${vp} window, so it scrolls sideways.`, fix: "Add overflow-x: clip on html and body, and min-width: 0; max-width: 100%; box-sizing: border-box on the flex and grid children that are too wide (the hero card, the header, the strips) so nothing exceeds the window, and let rows wrap (flex-wrap: wrap).", kind: "scroll" });
  for (const b of f.broken.slice(0, 3)) out.push({ area: "layout", viewport: vp, finding: `The image ${b} did not load.`, fix: "Point it at a file that exists in the folder, or remove it." });
  for (const e of f.empty.slice(0, 3)) out.push({ area: "layout", viewport: vp, finding: `The section ${e} is a tall empty block.`, fix: "Remove it, or put its content in." });
  for (const q of f.squeezed.slice(0, 2)) out.push({ area: "spacing", viewport: vp, finding: `The text "${q}" is squeezed into a column so narrow that it wraps a word or two per line.`, fix: "Let that block span the full width of its container (grid-column: 1 / -1, or width: 100%; white-space: normal), or lay it out in a wider column." });
  const vw = f.vw ?? (vp === "desktop" ? 1280 : 390);
  const h = f.header;
  if (h) {
    if (h.width < vw * 0.9 || h.floating && h.width < vw * 0.95) out.push({ area: "layout", viewport: vp, finding: `The top navigation is a floating or narrow pill (${h.width}px of ${vw}px), not a full-width header.`, fix: "Make it a full-width header bar at the top (display:flex; justify-content:space-between; align-items:center; width:100%) with the brand on the left and the links or call to action on the right." });
    else if (h.top > 24) out.push({ area: "layout", viewport: vp, finding: `The top navigation starts ${h.top}px down the page instead of at the very top.`, fix: "Put the header first in the page, at the top, as a sticky full-width bar (position: sticky; top: 0)." });
    else if (vp === "desktop" && h.span < vw * 0.7) out.push({ area: "layout", viewport: vp, finding: "The header's content is bunched together, not spread brand-left, links-right.", fix: "display:flex; justify-content:space-between on the header bar, brand first, links and call to action last." });
    if (h.overlaps) out.push({ area: "controls", viewport: vp, finding: `The header's brand and links overlap each other (${h.overlaps} collision${h.overlaps === 1 ? "" : "s"}).`, fix: "Let the header wrap (flex-wrap: wrap; row-gap: .5rem) and on a phone put the links on their own row under the brand or behind a menu button, with white-space: nowrap on each link." });
  if (vp === "desktop" && h.rows > 1) out.push({ area: "controls", viewport: vp, finding: "The header's links break onto a second row.", fix: "Keep the header on one line (flex-wrap: nowrap; white-space: nowrap) and trim the gaps." });
  }
  if (f.footer === null) out.push({ area: "layout", viewport: vp, finding: "The page has no <footer>.", fix: "End the page with a <footer> holding the product name, a line of text and real links (contact, source or policy)." });
  else if (f.footer && (f.footer.text < 12 || (f.footer.links === 0 && f.footer.text < 40))) out.push({ area: "redundant", viewport: vp, finding: "The footer is empty or has no visible links or text.", fix: "Put the product name, a short line and real links (contact, source, policy) inside the <footer>, or remove the empty block." });
  if (vp === "phone") for (const c of (f.canvases ?? []).slice(0, 1)) out.push({ area: "spacing", viewport: vp, finding: `The preview canvas ${c.id} is ${c.h}px tall on a phone, a screen of blank grid before the controls.`, fix: "@media (max-width: 767px) { the canvas or preview area gets max-height: 45vh; }" });
  if (vp === "desktop") for (const p of (f.panes ?? []).slice(0, 1)) out.push({ area: "controls", viewport: vp, finding: `Side by side in ${p.id}, one column is ${p.max}px tall and the other ${p.min}px, leaving a blank gap under the shorter one.`, fix: "Compact the controls panel (using tabs, collapsible groups, or tighter density) so it is about as tall as the preview canvas; do NOT stretch the canvas height to match a tall sidebar.", kind: "panes" });
  for (const c of (f.clipped ?? []).slice(0, 1)) out.push({ area: "grid", viewport: vp, finding: `Items in the strip ${c.id} sit outside the window or outside the box that holds them (${c.count} item${c.count === 1 ? "" : "s"} clipped or offset).`, fix: "Make the strip display: flex; flex-wrap: wrap; max-width: 100%; box-sizing: border-box with no negative margins or fixed widths, so every item sits inside the page and its own box.", kind: "strip" });
  for (const u of (f.unequal ?? []).slice(0, 1)) out.push({ area: "grid", viewport: vp, finding: `Items in the strip ${u.id} are different heights (${u.min}px to ${u.max}px).`, fix: "Make the strip display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px 16px, each item an equal-height chip (same padding, border, white-space: nowrap), so no item sits alone or lower than the rest.", kind: "strip" });
  for (const g of f.grids) {
    const [first, ...rest] = g.counts;
    if (first === undefined || rest.length === 0) continue;
    const last = g.counts[g.counts.length - 1]!;
    const maxRow = Math.max(...g.counts);
    if (g.small && g.counts.length >= 3 && last === 1 && maxRow >= 2) out.push({ area: "grid", viewport: vp, finding: `The strip ${g.id} wraps onto ${g.counts.length} lines (${g.counts.join(", ")} items) and ends with one item alone.`, fix: "Make the strip display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px 16px, each item an equal-height chip (same padding, border, white-space: nowrap), or a grid of 2 equal columns on a phone, so no item sits alone on the last line.", kind: "strip" });
    else if (maxRow >= 3 && last === 1 && g.counts.length >= 2) out.push({ area: "layout", viewport: vp, finding: `The grid ${g.id} ends with one card on its own row (rows of ${g.counts.join(", ")}).`, fix: "Use a column count that divides the cards evenly (for six cards: 3 by 2, or 2 by 3, or 1 column on a phone)." });
    else if (vp === "desktop" && g.counts.length >= 2 && (g.counts.slice(0, -1).some((c) => c !== first) || maxRow - last >= 2)) out.push({ area: "layout", viewport: vp, finding: `The grid ${g.id} has uneven rows (${g.counts.join(", ")}).`, fix: "Give the grid a fixed number of equal columns so every row holds the same number of cards." });
  }
  return out;
}

/** Opens the page in headless Chromium at both sizes, saves full-page pictures, and reads the geometry. No browser on the computer is reported as skipped, never as a pass. */
export const captureWithPlaywright: Capturer = async (dir, outDir, label) => {
  let pw: { chromium: { launch(o?: object): Promise<any> } };
  try {
    pw = (await import("playwright")) as unknown as typeof pw;
  } catch {
    return { skipped: "no headless browser (playwright) is installed" };
  }
  let browser: any;
  try {
    browser = await pw.chromium.launch({ timeout: 20000, args: ["--disable-dev-shm-usage", "--disable-gpu", "--disable-extensions", "--mute-audio"] });
  } catch (err) {
    return { skipped: "the headless browser could not start: " + String((err as Error).message ?? err).split("\n")[0]!.slice(0, 100) };
  }
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const index = path.resolve(dir, "index.html");
    const shots: Shot[] = [];
    const geometry: Issue[] = [];
    // one context and one page for both sizes: the window is resized and the page reloaded, not a second browser context started
    const ctx = await browser.newContext({ viewport: { width: VIEWPORTS[0]!.width, height: VIEWPORTS[0]!.height }, acceptDownloads: false, serviceWorkers: "block" });
    // the page is a folder: only its own files load (a stray remote link must not make the picture depend on the network)
    await ctx.route("**/*", (r: any) => (/^(file:|data:|about:|blob:)/i.test(r.request().url()) ? r.continue() : r.abort()));
    const page = await ctx.newPage();
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("file:///" + index.replace(/\\/g, "/").replace(/^\//, ""), { timeout: 20000, waitUntil: "load" });
      await page.waitForTimeout(600);
      const file = path.join(outDir, `${label}-${vp.name}.png`);
      const png: Buffer = await page.screenshot({ fullPage: true, path: file, type: "png" });
      shots.push({ viewport: vp.name, file, data: `data:image/png;base64,${png.toString("base64")}` });
      geometry.push(...geometryIssues(vp.name, JSON.parse(await page.evaluate(PAGE_FACTS)) as Facts));
    }
    await ctx.close();
    return { shots, geometry };
  } catch (err) {
    return { skipped: "the page could not be captured: " + String((err as Error).message ?? err).split("\n")[0]!.slice(0, 140) };
  } finally {
    await browser.close().catch(() => undefined);
  }
};

// ---- the vision read ---------------------------------------------------------------------------------------------------------------------------------------------

export const VISION_SYSTEM =
  "You compare a rendered web page with the layout it was meant to have, using two full-page pictures (a desktop window and a phone window) and a description of the intended hierarchy. " +
  "Judge ONLY these five things: " +
  "hero (is the first visual the one that explains the product at a glance, clear and not cluttered or cut off?); " +
  "grid (are cards or figures arranged in balanced rows of equal weight, aligned, with no orphan or lopsided row?); " +
  "controls (are controls that belong together placed together, side by side where the layout means them to be, close to what they act on, with the main action easy to find?); " +
  "redundant (anything left over or doubled: a second input that does the same job, a duplicate button, an empty block, placeholder or debug text, a menu that repeats another); " +
  "spacing (a steady rhythm: similar gaps between sections, the same kind of hero or intro item taking the same number of rows wherever it appears, no content squeezed into a column so narrow that its words wrap one or two per line, nothing floating over other content, such as a bar sitting on top of the footer). " +
  "Expect a full-width header bar (brand left, links right) at the top, a footer with real text and links, a controls panel about as tall as the preview beside it on desktop, a preview that does not fill a phone screen, " +
  "an empty-state message that spans its box, hero previews drawn as styled interface cards (HTML and CSS) and not as hand-drawn path blobs, and badge or standards strips of equal-height items. " +
  "Say nothing about wording, colour taste, fonts or anything else, and report only what you can actually see. " +
  'Reply with JSON only: {"verdict":"pass"|"fix","issues":[{"area":"hero"|"grid"|"controls"|"redundant"|"spacing","viewport":"desktop"|"phone"|"both","finding":"what is wrong, in one sentence","fix":"one concrete CSS or HTML change that fixes it"}]}. ' +
  "At most 6 issues, most important first. If nothing is wrong, verdict is pass and issues is empty.";

/** The model's answer, bounded: only the four areas, short text, at most six issues. */
export function parseVision(text: string): { verdict: "pass" | "fix"; issues: Issue[] } | null {
  const j = parseLenient(text)?.value as { verdict?: unknown; issues?: unknown } | null | undefined;
  if (!j || typeof j !== "object") return null;
  const raw = Array.isArray(j.issues) ? j.issues : [];
  const issues: Issue[] = [];
  for (const r of raw.slice(0, 12)) {
    const o = r as Record<string, unknown>;
    const area = String(o.area ?? "").toLowerCase();
    const vp = String(o.viewport ?? "both").toLowerCase();
    const finding = String(o.finding ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
    const fix = String(o.fix ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
    if (!(AREAS as readonly string[]).includes(area) || !finding) continue;
    issues.push({ area: area as Area, viewport: vp === "desktop" || vp === "phone" ? vp : "both", finding, fix: fix || "Fix it with the smallest CSS or HTML change." });
    if (issues.length === 6) break;
  }
  return { verdict: issues.length === 0 ? "pass" : "fix", issues };
}

const head = (file: string, n: number): string => {
  try {
    return fs.readFileSync(file, "utf8").slice(0, n);
  } catch {
    return "";
  }
};

/** What the page was meant to look like: the pinned look and screen patterns the builder was given, and the brief's opening. */
export function intendedHierarchy(dir: string): string {
  const parts = [
    ["The design's master rules", head(path.join(dir, "design-system", "MASTER.md"), 2800)],
    ["The intended screens and section patterns", head(path.join(dir, "design-system", "screens.md"), 2200)],
    ["What the product is", head(path.join(dir, "BRIEF.md"), 1100)],
  ].filter(([, t]) => t.trim() !== "");
  return parts.map(([h, t]) => `## ${h}\n${t.trim()}`).join("\n\n") || "No design notes were kept for this page: judge it on clear hierarchy, balanced grids, sensible control placement and nothing redundant.";
}

export const visionUser = (intended: string, geometry: Issue[]): string =>
  `${intended}\n\nThe first picture is the desktop window (1280x800), the second the phone window (390x844), both full page.\n` +
  (geometry.length ? `A measurement of the page already found: ${geometry.map((g) => g.finding).join(" ")}\n` : "") +
  "Compare what you see with the intended hierarchy and report only the five things above.";

// ---- the one fix pass --------------------------------------------------------------------------------------------------------------------------------------------

export const visionFixTask = (name: string, issues: readonly Issue[]): string =>
  `A visual check of the rendered "${name}" page (full-page pictures at 1280x800 and 390x844) found these layout problems. Fix exactly these, in this folder, with the smallest CSS and HTML change that does it:\n` +
  issues.map((i, n) => `${n + 1}. [${i.area}, ${i.viewport}] ${i.finding} Fix: ${i.fix}`).join("\n") +
  "\nDo not redesign the page, change its copy, its prices or what it does, or touch anything these items do not name. Keep every unit test passing and keep the page's own hierarchy and the pinned design. " +
  "Where an item says to compact a panel, do that: never fix a height imbalance by stretching the canvas to match a tall sidebar. " +
  "Check the result at both sizes before you finish. " +
  PAGE_RULES;

// ---- the pass ----------------------------------------------------------------------------------------------------------------------------------------------------

export interface VisionDeps {
  capture: Capturer;
  /** One call to a vision model: the pictures go with the text. */
  vision(o: { system: string; user: string; images: string[]; reason: string }): Promise<string>;
  /** The one targeted fix pass: run the builder with this task. */
  fix(o: { task: string }): Promise<{ ok: boolean; spent: number }>;
  /** Things a person already knows are wrong: they go into the one fix pass together with what is found. */
  extra?: Issue[];
  /** Whether there is money for the fix. */
  canAfford?(): boolean;
  log(line: string): void;
}

export interface VisionResult {
  /** The pass could not run (no browser, the page would not open): nothing was judged. */
  skipped?: string;
  /** Problems found before the fix, and what was still wrong after it. */
  before: Issue[];
  after: Issue[];
  fixed: boolean;
  spent: number;
  shots: { before: string[]; after: string[] };
}

/** The same thing said twice (once measured, once seen): the first words match, whatever area it was filed under. */
const same = (a: Issue, b: Issue): boolean => a.finding.slice(0, 30).toLowerCase() === b.finding.slice(0, 30).toLowerCase();

/**
 * Capture, measure, look; if anything is wrong, one fix pass, then capture, measure and look once more to say what is left. The build is ready either way; the report says what to look at.
 * The vision model is asked even when the geometry check found something, because there is only one fix pass and it should carry everything.
 */
export async function visionPolish(dir: string, name: string, deps: VisionDeps): Promise<VisionResult> {
  const out = path.join(dir, ".agent", "vision");
  const empty: VisionResult = { before: [], after: [], fixed: false, spent: 0, shots: { before: [], after: [] } };
  const first = await deps.capture(dir, out, "before");
  if ("skipped" in first) return { ...empty, skipped: first.skipped };
  const intended = intendedHierarchy(dir);
  const look = async (c: Capture, reason: string): Promise<Issue[]> => {
    let text = "";
    try {
      text = await deps.vision({ system: VISION_SYSTEM, user: visionUser(intended, c.geometry), images: c.shots.map((s) => s.data), reason });
    } catch (err) {
      deps.log(`[VENTURE] ${name}: the vision check could not run (${String((err as Error).message ?? err).slice(0, 100)}).`);
    }
    for (const s of c.shots) s.data = ""; // the pictures are on disk; do not keep them in memory through the fix pass
    const read = parseVision(text);
    const seen = read?.issues ?? [];
    // the model's issues first, then what the measurement found that it did not say
    // a measured finding with a known remedy wins over the model's wording of the same thing (the model's remedy for a tall sidebar was to stretch the canvas)
    const decided = c.geometry.filter((g) => g.kind);
    const kept = seen.filter((m) => !decided.some((g) => KIND_WORDS[g.kind!].test(m.finding)));
    return [...decided, ...kept, ...c.geometry.filter((g) => !g.kind && !kept.some((s) => same(s, g)))].slice(0, 8);
  };
  const found = await look(first, "vision check of the finished page");
  const before = [...(deps.extra ?? []), ...found.filter((f) => !(deps.extra ?? []).some((e) => same(e, f)))];
  const shots = { before: first.shots.map((s) => s.file), after: [] as string[] };
  if (before.length === 0) {
    deps.log(`[VENTURE] ${name}: the vision check found nothing to fix.`);
    return { ...empty, shots };
  }
  if (deps.canAfford && !deps.canAfford()) {
    deps.log(`[VENTURE] ${name}: the vision check found ${before.length} thing(s), and there is no money left for the one fix pass. They are written down.`);
    return { ...empty, before, after: before, shots };
  }
  deps.log(`[VENTURE] ${name}: the vision check found ${before.length} thing(s); one fix pass.`);
  const fix = await deps.fix({ task: visionFixTask(name, before) });
  if (!fix.ok) return { ...empty, before, after: before, spent: fix.spent, shots };
  const second = await deps.capture(dir, out, "after");
  if ("skipped" in second) return { ...empty, before, after: before, fixed: true, spent: fix.spent, shots };
  shots.after = second.shots.map((s) => s.file);
  const after = await look(second, "vision check after the fix");
  return { before, after, fixed: true, spent: fix.spent, shots };
}

export function visionReport(name: string, r: VisionResult): string {
  const list = (xs: Issue[]): string => (xs.length ? xs.map((i) => `- **${i.area}** (${i.viewport}): ${i.finding}\n  - fix: ${i.fix}`).join("\n") : "- nothing");
  if (r.skipped) return `# Vision check: ${name}\n\nNot run: ${r.skipped}.\n`;
  return [
    `# Vision check: ${name}`,
    "",
    "The page was opened at 1280x800 and 390x844 and compared with the design it was meant to have. One targeted fix pass is allowed; what is left is for a person.",
    "",
    "## Found",
    list(r.before),
    "",
    r.fixed ? "## After the one fix pass" : "## Fix pass",
    r.fixed ? list(r.after) : "- not run",
    "",
    r.after.length > 0 ? "**Needs your eyes:** the items above are still there after the one allowed fix pass." : "**Ready.**",
    "",
    "Pictures: " + [...r.shots.before, ...r.shots.after].map((f) => path.basename(f)).join(", "),
    "",
  ].join("\n");
}
