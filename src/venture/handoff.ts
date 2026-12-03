/**
 * HANDOFF.html: one self-contained page about one built venture, written into its folder. It holds a live, sandboxed preview of the
 * site, a still picture of it when one could be taken, the verified quotes and how well they ground the idea, what it costs to keep
 * running at 10 and at 100 paying users, what the run spent finding it and building it, and the launch kit.
 *
 * The page has no script of its own and loads nothing from the network. Everything the model wrote is escaped; the preview is an
 * iframe with a sandbox that gives the site no access to this page.
 */
import fs from "node:fs";
import path from "node:path";
import type { Candidate } from "./candidates.js";
import type { Rollup } from "./ledger.js";

export const HANDOFF_FILE = "HANDOFF.html";

const esc = (s: unknown): string => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const usd = (n: number): string => `$${n.toFixed(2)}`;

const MAX_INLINE = 1_500_000;

/** Reads a file the page names, only if it is inside the folder and small enough. */
function readLocal(root: string, ref: string): string | null {
  const clean = ref.split(/[?#]/)[0]!;
  if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("//")) return null;
  const file = path.resolve(root, clean);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= MAX_INLINE ? fs.readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

/** The site as one document: its local stylesheets (with their @imports) and scripts written into the page, so the preview needs no files. */
export function inlineSite(root: string, html: string): string {
  const css = (ref: string, depth = 0): string | null => {
    const text = readLocal(root, ref);
    if (text === null) return null;
    if (depth > 2) return text;
    return text.replace(/@import\s+(?:url\()?["']?([^"')]+)["']?\)?\s*;/g, (m, r: string) => {
      const inner = css(path.posix.join(path.posix.dirname(ref), r), depth + 1);
      return inner ?? m;
    });
  };
  let out = html.replace(/<link\b[^>]*\brel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    const text = href ? css(href) : null;
    return text === null ? tag : `<style>${text.replace(/<\/style/gi, "<\\/style")}</style>`;
  });
  out = out.replace(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, a: string, src: string, b: string) => {
    const text = readLocal(root, src);
    const attrs = `${a}${b}`.replace(/\s+/g, " ").trimEnd();
    return text === null ? tag : `<script${attrs}>${text.replace(/<\/script/gi, "<\\/script")}</script>`;
  });
  return out;
}

export interface HandoffInput {
  candidate: Candidate;
  /** The built folder. */
  dir: string;
  /** The run's ledger roll-up; the page says so when there is none. */
  rollup: Rollup | null;
  launchKit?: string;
  /** A PNG of the site, when one could be taken. */
  screenshotPng?: Buffer | null;
  runId: string;
}

const groundingLabel = (g: Candidate["grounding"]): string => (g === "direct" ? "Direct: two or more verified quotes from real posts" : g === "partial" ? "Partial: one verified quote from a real post" : "Reasoned: no verified post, so it rests on like tools and a scenario");

export function buildHandoffHtml(i: HandoffInput): string {
  const c = i.candidate;
  const site = fs.existsSync(path.join(i.dir, "index.html")) ? fs.readFileSync(path.join(i.dir, "index.html"), "utf8") : "";
  const preview = site ? inlineSite(i.dir, site) : "";
  const discovery = i.rollup?.discovery ?? 0;
  const build = i.rollup?.build[c.slug] ?? 0;
  const roles = Object.entries(i.rollup?.buildRoles[c.slug] ?? {});
  const costRows = c.runningCosts.map((l) => `<tr><td>${esc(l.service)}</td><td>${esc(l.plan)}</td><td class="n">${usd(l.at10)}</td><td class="n">${usd(l.at100)}</td><td>${l.basis === "from memory" ? "from memory, not checked" : "found by search"}</td></tr>`).join("");
  const quotes = (list: { id: string; quote: string }[]): string => (list.length ? `<ul>${list.map((q) => `<li><q>${esc(q.quote)}</q></li>`).join("")}</ul>` : "<p class=\"none\">None verified.</p>");
  const shot = i.screenshotPng && i.screenshotPng.length > 0 ? `<img class="shot" alt="Still picture of ${esc(c.name)}" src="data:${i.screenshotPng[0] === 0xff ? "image/jpeg" : "image/png"};base64,${i.screenshotPng.toString("base64")}">` : `<p class="none">No still picture could be taken here; the live preview above is the site.</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.name)} hand-off</title>
<style>
:root{--bg:#fff;--fg:#1c1c1e;--mut:#5f6368;--line:#d9d9de;--card:#f6f6f8;--acc:#0b5cad}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#ececf0;--mut:#a0a0a8;--line:#34343a;--card:#202024;--acc:#7db4ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 64px}h1{margin:0 0 4px}h2{margin:32px 0 8px;font-size:1.15rem}
.mut,.none{color:var(--mut)}section{border-top:1px solid var(--line);padding-top:4px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
.card b{display:block;font-size:1.4rem}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}.n{text-align:right;font-variant-numeric:tabular-nums}
iframe{width:100%;height:560px;border:1px solid var(--line);border-radius:8px;background:#fff}.shot{max-width:100%;border:1px solid var(--line);border-radius:8px}
pre{white-space:pre-wrap;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto}q{quotes:"\\201C" "\\201D"}
</style></head><body><main>
<h1>${esc(c.name)}</h1>
<p>${esc(c.oneLiner)}</p>
<p class="mut">For ${esc(c.audience)}. Run ${esc(i.runId)}. Nothing here has been posted or sent.</p>
<div class="grid">
<div class="card"><span class="mut">Discovery cost</span><b>${usd(discovery)}</b><span class="mut">finding and judging the idea (whole run)</span></div>
<div class="card"><span class="mut">Build cost</span><b>${usd(build)}</b><span class="mut">${roles.length ? esc(roles.map(([k, v]) => `${k} ${usd(v)}`).join(", ")) : "this venture's build"}</span></div>
<div class="card"><span class="mut">Scores</span><b>${c.scores.feasibility.toFixed(1)} / ${c.scores.willingnessToPay.toFixed(1)} / ${c.scores.differentiation.toFixed(1)}</b><span class="mut">feasibility / pay / different</span></div>
<div class="card"><span class="mut">Price</span><b>${esc(c.pricing || "not given")}</b><span class="mut">${c.usersFor500 ? `${c.usersFor500} paying users for about $500 a month` : "users needed not readable"}</span></div>
</div>
${i.rollup ? "" : `<p class="none">The run's usage ledger could not be read, so the costs above show as zero.</p>`}
<section><h2>The site</h2>${preview ? `<iframe title="Live preview of ${esc(c.name)}" sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer" srcdoc="${esc(preview)}"></iframe><p class="mut">The preview runs in a sandbox, so saving to the browser and downloads may be limited here. Open index.html in this folder for the whole thing.</p>` : `<p class="none">There is no index.html in the folder.</p>`}${shot}</section>
<section><h2>How well it is grounded</h2><p><b>${esc(groundingLabel(c.grounding))}</b></p>
<h3>Verified quotes from real posts</h3>${quotes(c.verifiedQuotes)}
<h3>Quotes that show money</h3>${quotes(c.moneyQuotes)}
<h3>Quotes about like tools</h3>${quotes(c.likeToolQuotes)}
${c.sources.length ? `<p class="mut">Posts: ${c.sources.map((s) => esc(s)).join(", ")}</p>` : ""}
<h3>A working month for one buyer (assumptions)</h3><p>${esc(c.scenario || "not given")}</p></section>
<section><h2>What it costs to keep running</h2>${costRows ? `<table><thead><tr><th>Service</th><th>Plan</th><th class="n">10 users / month</th><th class="n">100 users / month</th><th>Where the figure comes from</th></tr></thead><tbody>${costRows}<tr><th colspan="2">Total</th><th class="n">${usd(c.runningTotals.at10)}</th><th class="n">${usd(c.runningTotals.at100)}</th><th></th></tr></tbody></table>` : `<p class="none">The Planner gave no line-by-line costs.</p>`}
<p class="mut">${esc(c.economics)}</p></section>
<section><h2>Risks and the cheapest first test</h2><p>${esc(c.risks || "not given")}</p><p>${esc(c.firstTest || "")}</p></section>
${i.launchKit ? `<section><h2>Launch kit</h2><p class="mut">Drafts for a person to read, change and send. Check each community's rules first.</p><pre>${esc(i.launchKit)}</pre></section>` : ""}
</main></body></html>
`;
}

/** Best-effort still picture of the site through the browser library the harness already depends on. Nothing when there is no browser. */
export async function takeScreenshot(dir: string, timeoutMs = 20000): Promise<Buffer | null> {
  const index = path.join(dir, "index.html");
  if (!fs.existsSync(index)) return null;
  try {
    const pw = (await import("playwright")) as { chromium: { launch(o?: object): Promise<{ newPage(o?: object): Promise<{ goto(u: string, o?: object): Promise<unknown>; screenshot(o?: object): Promise<Buffer> }>; close(): Promise<void> }> } };
    const browser = await pw.chromium.launch({ timeout: timeoutMs });
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      await page.goto(`file:///${index.replace(/\\/g, "/").replace(/^\//, "")}`, { timeout: timeoutMs, waitUntil: "load" });
      return await page.screenshot({ type: "png", fullPage: false });
    } finally {
      await browser.close();
    }
  } catch {
    return null;
  }
}

/** Writes HANDOFF.html into the venture's folder. Returns its path. The page is redacted like every other file the runner writes. */
export async function writeHandoff(i: Omit<HandoffInput, "screenshotPng" | "launchKit"> & { screenshot?: boolean; /** A picture already taken (for the board), so the browser is not started twice. */ shot?: Buffer | null; write: (file: string, content: string) => void }): Promise<string> {
  const kit = (() => {
    try {
      return fs.readFileSync(path.join(i.dir, "LAUNCH_KIT.md"), "utf8");
    } catch {
      return undefined;
    }
  })();
  const shot = i.shot !== undefined ? i.shot : i.screenshot === true ? await takeScreenshot(i.dir) : null;
  const html = buildHandoffHtml({ candidate: i.candidate, dir: i.dir, rollup: i.rollup, runId: i.runId, ...(kit ? { launchKit: kit } : {}), screenshotPng: shot });
  const file = path.join(i.dir, HANDOFF_FILE);
  i.write(file, html);
  return file;
}
