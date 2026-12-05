/**
 * The smoke check: does the build run at all? A build the Build Judge still has notes on is kept as "built with notes", which must mean a working page with copy to fix, not a
 * broken one. Three things are checked: index.html exists and has content; each inline or local script parses; and one headless load finishes with no uncaught page error, no
 * console error, and something shown in the body. No headless browser on the computer means the load is skipped (said so), never failed.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

export interface SmokeResult {
  ok: boolean;
  problems: string[];
  /** Set when the load could not be made (no browser): the first two checks still counted. */
  skipped?: string;
}

/** What one headless load saw. */
export interface PageLoad {
  errors: string[];
  bodyText: number;
  bodyElements: number;
}
export type LoadPage = (indexPath: string) => Promise<PageLoad | { skipped: string }>;

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

/** Syntax problems in the page's own scripts (inline and local files). Modules, JSON and remote scripts are not parsed here. */
export function scriptProblems(dir: string, html: string): string[] {
  const out: string[] = [];
  let n = 0;
  for (const m of html.matchAll(SCRIPT)) {
    n++;
    const attrs = m[1] ?? "";
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
    if (type && !/^(text|application)\/(javascript|ecmascript)$/.test(type)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    let code = m[2] ?? "";
    let name = `script ${n}`;
    if (src) {
      if (/^(https?:)?\/\//i.test(src) || src.startsWith("data:")) continue;
      const file = path.resolve(dir, src.split(/[?#]/)[0]!);
      if (!file.startsWith(path.resolve(dir)) || !fs.existsSync(file)) {
        out.push(`The page loads ${src}, which is not in the build.`);
        continue;
      }
      code = fs.readFileSync(file, "utf8");
      name = src;
    }
    if (!code.trim()) continue;
    // import and export only parse in a module
    if (/^\s*(import|export)\s/m.test(code)) continue;
    try {
      new vm.Script(code, { filename: name });
    } catch (err) {
      out.push(`${name} has a syntax error: ${String((err as Error).message).slice(0, 140)}`);
    }
  }
  return out;
}

/** The headless load, with playwright when it is installed. */
export const loadWithPlaywright: LoadPage = async (index) => {
  let pw: { chromium: { launch(o?: object): Promise<any> } };
  try {
    pw = (await import("playwright")) as unknown as typeof pw;
  } catch {
    return { skipped: "no headless browser is installed" };
  }
  let browser: any;
  try {
    browser = await pw.chromium.launch({ timeout: 20000 });
  } catch (err) {
    return { skipped: "the headless browser could not start: " + String((err as Error).message ?? err).split("\n")[0]!.slice(0, 100) };
  }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: false, serviceWorkers: "block" });
    await ctx.route("**/*", (r: any) => (/^(file:|data:|about:|blob:)/i.test(r.request().url()) ? r.continue() : r.abort()));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(String(e.message ?? e).split("\n")[0]!.slice(0, 160)));
    page.on("console", (m: any) => {
      if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::/i.test(String(m.text()))) errors.push("console.error: " + String(m.text()).slice(0, 160));
    });
    await page.goto("file:///" + index.replace(/\\/g, "/").replace(/^\//, ""), { timeout: 20000, waitUntil: "load" });
    await page.waitForTimeout(300);
    const seen = (await page.evaluate('({ text: (document.body ? document.body.innerText : "").trim().length, els: document.body ? document.body.querySelectorAll("*").length : 0 })')) as { text: number; els: number };
    return { errors, bodyText: seen.text, bodyElements: seen.els };
  } catch (err) {
    return { errors: ["the page did not load: " + String((err as Error).message ?? err).split("\n")[0]!.slice(0, 140)], bodyText: 0, bodyElements: 0 };
  } finally {
    await browser.close().catch(() => undefined);
  }
};

export async function smokeCheck(dir: string, load: LoadPage = loadWithPlaywright): Promise<SmokeResult> {
  const index = path.join(dir, "index.html");
  if (!fs.existsSync(index)) return { ok: false, problems: ["There is no index.html."] };
  const html = fs.readFileSync(index, "utf8");
  if (!html.trim()) return { ok: false, problems: ["index.html is empty."] };
  const problems = scriptProblems(dir, html);
  let skipped: string | undefined;
  try {
    const seen = await load(index);
    if ("skipped" in seen) skipped = seen.skipped;
    else {
      for (const e of [...new Set(seen.errors)].slice(0, 4)) problems.push("The page raised an error when it loaded: " + e);
      if (seen.bodyText === 0 && seen.bodyElements <= 1) problems.push("The page shows nothing when it loads.");
    }
  } catch (err) {
    skipped = "the load could not be made: " + String((err as Error).message ?? err).slice(0, 100);
  }
  return { ok: problems.length === 0, problems, ...(skipped ? { skipped } : {}) };
}
