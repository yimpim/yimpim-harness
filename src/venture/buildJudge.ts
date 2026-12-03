import fs from "node:fs";
import path from "node:path";
import type { Idea } from "./funnel.js";
import { checkPin } from "../uiBankCheck.js";

/**
 * The Build Judge's hard check: the pricing and the landing copy of a finished build must agree with how it works. It reads the files, not
 * a model's opinion, so a SaaS price on an offline file anyone can copy, or a paid local tool with no unlock gate, fails every time.
 */
export interface BuildVerdict {
  ok: boolean;
  /** Each contradiction or missing part, worded as an instruction to the builder. */
  issues: string[];
}

const SKIP = new Set(["node_modules", ".git", ".venture"]);
const TEXT = /\.(html?|js|mjs|css|md|json|txt)$/i;

/** Every readable text file of the build (page, scripts, README), joined; capped so a huge file cannot slow the check. */
export function readSite(dir: string): { all: string; page: string; scripts: string; readme: string } {
  const files: string[] = [];
  const walk = (d: string, depth: number): void => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && depth < 3) walk(path.join(d, e.name), depth + 1);
      } else if (TEXT.test(e.name)) files.push(path.join(d, e.name));
    }
  };
  walk(dir, 0);
  const read = (f: string): string => {
    try {
      return fs.readFileSync(f, "utf8").slice(0, 400_000);
    } catch {
      return "";
    }
  };
  const by = (re: RegExp): string => files.filter((f) => re.test(path.basename(f))).map(read).join("\n");
  return { all: files.map(read).join("\n"), page: by(/\.html?$/i), scripts: by(/\.m?js$/i), readme: by(/^readme/i) };
}

/** A claim that the product works alone, which a subscription product cannot say. */
const OFFLINE_CLAIM = /(works?|runs?|run|use[ds]?|opens?)[^.<\n]{0,40}(offline|from (a|your|the) (local )?(folder|disk|computer)|without (an? )?(account|internet|sign[- ]?up|login|server|connection))|no (account|sign[- ]?up|login|internet|server)\b|100% (offline|local)|(open|double[- ]click)[^.<\n]{0,20}index\.html/i;
/** A recurring price or the word subscription, which a one-off license cannot carry (unless it is denied). */
const MONTHLY_CLAIM = /(\/\s*(mo|month)\b|per month|a month|monthly|each month)/i;
const SUBSCRIPTION_WORD = /(?<!no |not a |not |non-|never a )subscription/i;

const has = (text: string, re: RegExp): boolean => re.test(text);

/** One rule of the Build Judge: a short label for a pill, whether the build passes it, and what to tell the builder when it does not. */
export interface BuildCheck {
  id: string;
  label: string;
  ok: boolean;
  issue?: string;
}

type Site = { all: string; page: string; scripts: string; readme: string };

/** Every rule for the idea's model, each passed or failed. The verdict is these, so the pills a phone shows are exactly what failed a build. */
export function judgeChecks(model: Idea["monetizationModel"], site: Site): BuildCheck[] {
  if (site.page.trim().length === 0) return [{ id: "page", label: "Has a page", ok: false, issue: "There is no index.html (or any page) to judge." }];
  const copy = site.page + "\n" + site.readme;
  const check = (id: string, label: string, ok: boolean, issue: string): BuildCheck => (ok ? { id, label, ok } : { id, label, ok, issue });
  if (model === "saas") {
    const claim = OFFLINE_CLAIM.exec(copy);
    return [
      check("no_offline_claim", "No offline claims", !claim, `The copy says the product works on its own ("${claim?.[0].trim().slice(0, 80) ?? ""}"), which contradicts a hosted subscription. Remove that claim.`),
      check("account_header", "Workspace & account header", has(site.page, /workspace/i) && has(site.page, /account/i), "Add a workspace and account header, so it reads as a hosted app."),
      check("sync_badge", "Rules sync badge", has(site.page, /(sync|synced|updated)[^<]{0,60}(v\d|\d{4})|(v\d|\d{4})[^<]{0,60}(sync|synced)/i), "Add a live rules or schema sync status with a version badge (for example 'Rules v2026.12 · synced')."),
      check("audit_log", "Audit log", has(site.all, /audit/i), "Add an audit log of submissions that the server keeps."),
      check("api_boundary", "Backend API boundary", has(site.all, /(api\.js|api boundary|backend api|\/api\/)/i), "Add an honest backend API boundary (api.js or a clearly marked section listing the calls the real backend serves)."),
      check("demo_sandbox", "Demo Sandbox toggle", has(site.page, /interactive demo sandbox/i), "Add a clearly labelled 'Interactive Demo Sandbox' toggle so the preview works without faking production guarantees."),
    ];
  }
  const monthly = MONTHLY_CLAIM.test(copy);
  const subscription = !monthly && SUBSCRIPTION_WORD.test(copy);
  return [
    check("no_monthly", "No monthly pricing", !monthly && !subscription, monthly ? "The copy prices or describes a monthly charge, but a licensed tool is sold as a one-time or yearly license. Remove the monthly wording." : "The copy calls it a subscription, but a licensed tool is sold as a license. Say license."),
    check("verify_license", "License verifier", has(site.scripts + site.page, /verifyLicense/), "Add a deterministic offline verifier named verifyLicense that checks the license key against the Company or Dealer ID."),
    check("dealer_id", "Company / Dealer ID", has(site.page, /(company|dealer|organi[sz]ation)[^<]{0,20}id/i), "Add a Company or Dealer ID field that the license key is tied to."),
    check("sample_key", "Sample key button", has(site.page, /try sample licen[sc]e key/i), "Add a 'Try Sample License Key' button that fills in a sample ID and a valid key."),
    check("capped_preview", "Capped free preview", has(site.page, /(preview|trial|free)[^<]{0,80}\b\d+\s*(rows?|records?|lines?|entries)|\b\d+\s*(rows?|records?|lines?|entries)[^<]{0,80}(preview|trial|free)/i), "Add a free preview mode capped at a few rows and say the cap on the page."),
    check("export_gated", "Export gated by key", has(site.all, /export/i) && has(site.scripts, /(licen[sc]e|unlocked|isUnlocked|verified)/i), "Keep the full batch export blocked until a valid license key unlocks it."),
  ];
}

/** Every rule for a build in its folder: the ones for how it earns money, and, when a look was pinned for it, the ones that hold it to that look. */
export function allChecks(model: Idea["monetizationModel"], dir: string): BuildCheck[] {
  return [...judgeChecks(model, readSite(dir)), ...(checkPin(dir) ?? [])];
}

export function judgeBuild(idea: Pick<Idea, "monetizationModel">, dir: string): BuildVerdict {
  const issues = allChecks(idea.monetizationModel, dir).flatMap((c) => (c.ok || !c.issue ? [] : [c.issue]));
  return { ok: issues.length === 0, issues };
}

export function judgeSite(model: Idea["monetizationModel"], site: Site): BuildVerdict {
  const issues = judgeChecks(model, site).flatMap((c) => (c.ok || !c.issue ? [] : [c.issue]));
  return { ok: issues.length === 0, issues };
}
