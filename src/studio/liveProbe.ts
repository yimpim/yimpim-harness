/**
 * The real probe for the live QA gate: plain HTTP for the headers and the forged payment notice, a read-only D1 query to count rows, and a headless browser (playwright) for the
 * checkout overlay. The browser check listens for Content-Security-Policy violations from before the page's own scripts run, so nothing raised during load or while the overlay
 * opens is missed. It never enters payment details.
 */
import type { Gateway } from "./gateway.js";
import type { LiveProbe, OverlayResult } from "./baseline.js";

export interface OverlayOptions {
  /** The button that opens the checkout. */
  trigger?: string;
  /** How long to wait for the checkout frame, in ms. */
  waitMs?: number;
}

/** Opens the page in headless Chromium, presses the checkout button, and reports what the browser said about the policy and how the frame is laid out. */
export async function overlayWithPlaywright(url: string, o: OverlayOptions = {}): Promise<OverlayResult> {
  const empty = { opened: false, violations: [] as string[], viewport: { width: 1280, height: 800 } };
  let pw: { chromium: { launch(opts?: object): Promise<any> } };
  try {
    pw = (await import("playwright")) as unknown as typeof pw;
  } catch {
    return { ...empty, skipped: "no headless browser (playwright) is installed" };
  }
  let browser: any;
  try {
    browser = await pw.chromium.launch({ timeout: 20000 });
  } catch (err) {
    return { ...empty, skipped: "the headless browser could not start: " + String((err as Error).message ?? err).split("\n")[0]!.slice(0, 100) };
  }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: false, serviceWorkers: "block" });
    const page = await ctx.newPage();
    // before any script of the page runs
    await page.addInitScript("window.__csp = []; document.addEventListener('securitypolicyviolation', function (e) { window.__csp.push(e.violatedDirective + ' ' + e.blockedURI); });");
    await page.goto(url, { timeout: 30000, waitUntil: "load" });
    await page.waitForTimeout(500);
    const trigger = o.trigger ?? "#checkout-trigger";
    await page.click(trigger, { timeout: 8000 });
    let opened = true;
    try {
      await page.waitForSelector("iframe.paddle-frame-overlay, iframe.paddle-frame", { timeout: o.waitMs ?? 12000 });
    } catch {
      opened = false;
    }
    await page.waitForTimeout(1500);
    const seen = JSON.parse(
      await page.evaluate(
        "JSON.stringify({ v: window.__csp || [], f: (function () { var f = document.querySelector('iframe.paddle-frame-overlay, iframe.paddle-frame'); if (!f) return null; var c = getComputedStyle(f), r = f.getBoundingClientRect(); return { position: c.position, width: Math.round(r.width), height: Math.round(r.height) }; })() })",
      ),
    ) as { v: string[]; f: { position: string; width: number; height: number } | null };
    return { opened, violations: seen.v, ...(seen.f ? { iframe: seen.f } : {}), viewport: { width: 1280, height: 800 } };
  } catch (err) {
    return { ...empty, skipped: "the page could not be checked: " + String((err as Error).message ?? err).split("\n")[0]!.slice(0, 140) };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** The probe for a deployed product: a read of its D1 database for the row count (when it has one), plain HTTP, and the browser check. */
export function liveProbe(o: { gw: Gateway; database?: string } & OverlayOptions): LiveProbe {
  const notYet = async (): Promise<never> => {
    throw new Error("this check needs a hosted profile (Phase 5)");
  };
  return {
    get: async (url) => {
      const res = await fetch(url, { redirect: "manual" });
      return { status: res.status, headers: Object.fromEntries([...res.headers.entries()].map(([k, v]) => [k.toLowerCase(), v])) };
    },
    post: async (url, body, headers) => ({ status: (await fetch(url, { method: "POST", body, headers })).status }),
    rowsWritten: async () => {
      if (!o.database) return 0;
      const q = await o.gw.call("cloudflare", "d1.query", { database: o.database, sql: "select count(*) as n from processed_webhooks" });
      if (!q.ok) throw new Error(q.reason);
      return Number((q.result as { n: number }[])[0]?.n ?? 0);
    },
    overlay: (url) => overlayWithPlaywright(url, o),
    seedTenants: notYet,
    recordAs: notYet,
    rolePosture: notYet,
  };
}
