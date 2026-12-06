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

// design-system/ holds the look the build was given (reference pages with their own forms and links), not pages of the build itself
const SKIP = new Set(["node_modules", ".git", ".venture", "design-system"]);
/** What is written about or after a build, not part of the product: the judge reads the product, so a finished folder re-checks the same as it did. */
const NOT_PRODUCT = new Set(["launch_kit.md", "handoff.html", "handoff_board.json", "build_judge.md", "judge_notes.md", "summary.md", "qa_review.md", "progress.md", "yimpim.md", "actions.json"]);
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
      } else if (TEXT.test(e.name) && !(depth === 0 && NOT_PRODUCT.has(e.name.toLowerCase()))) files.push(path.join(d, e.name));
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
const OFFLINE_CLAIM = /(works?|runs?|run|use[ds]?|opens?)[^.<\n]{0,40}(offline|from (a|your|the) (local )?(folder|disk|computer)|without (an? )?(account|internet|sign[- ]?up|login|server|connection))|no (account|sign[- ]?up|login|internet|server)(?![-\w]|\s+(uploads?|side|storage|copy|copies|retention|logs?|logging|processing|render|round[- ]?trips?))|100% (offline|local)|(open|double[- ]click)[^.<\n]{0,20}index\.html/i;
/** A recurring price or the word subscription, which a one-off license cannot carry (unless it is denied). */
const MONTHLY_CLAIM = /(\/\s*(mo|month)\b|per month|a month|monthly|each month)/i;
const SUBSCRIPTION_WORD = /(?<!no |not a |not |non-|never a )subscription/i;

const has = (text: string, re: RegExp): boolean => re.test(text);

/** What a proof of concept must not carry: a price or pricing section, a buy button, a licence or unlock form, a sample key, a capped or watermarked preview. */
const OWN_PAYWALL = new RegExp(
  [
    "(licen[sc]e|activation)[ _-]?key",
    "company or dealer id",
    "try sample licen[sc]e",
    "unlock (the |your )?(gate|full|export|tool|licen[sc]e)",
    "(get|buy|purchase|buy now|buy the)[^<>]{0,16}licen[sc]e",
    "one-time[^<>]{0,16}licen[sc]e",
    "licen[sc]e[^<>]{0,24}(one-time|per seat|per workstation)",
    "(free )?preview mode",
    "free preview[^<>]{0,40}(capped|limited|first|only|up to)",
    "(capped|limited) (at|to)[^<>]{0,12}\\d+[^<>]{0,24}(preview|free)",
    "(id|class)\\s*=\\s*[\"'][^\"']*(pricing|paywall|licen[sc]e-gate|unlock-gate|checkout)[^\"']*[\"']",
    "\\bper seat\\b",
  ].join("|"),
  "i",
);

/** A free preview with a number on what it handles, in whatever the product works on ("3 paths", "5 pages", "10 files"): a count of anything but time, money or a size. */
const COUNTED = String.raw`(?<![$\d.,])\b\d+\s*(?!(?:days?|weeks?|months?|years?|hours?|hrs?|minutes?|mins?|seconds?|secs?|px|pt|mm|cm|kb|mb|gb|usd|eur|percent|x)\b)[a-z]{3,}`;
const CAPPED_PREVIEW = new RegExp("(preview|trial|free)[^<]{0,80}" + COUNTED + "|" + COUNTED + "[^<]{0,80}(preview|trial|free)", "i");

/** One rule of the Build Judge: a short label for a pill, whether the build passes it, and what to tell the builder when it does not. */
export interface BuildCheck {
  id: string;
  label: string;
  ok: boolean;
  issue?: string;
}

type Site = { all: string; page: string; scripts: string; readme: string };

/**
 * Whether a product works under rules that change and must be tracked (a regulator's, a standard's, a contract's), which is the only case where its hosted app must show a rules
 * sync status and keep an audit log. Read from what the idea says about itself; nothing else is asked for them.
 */
export function needsRuleTracking(idea: Partial<Pick<Idea, "name" | "oneLiner" | "audience" | "painPoint" | "valueMoat">>): boolean {
  const text = [idea.name, idea.oneLiner, idea.audience, idea.painPoint, idea.valueMoat].filter(Boolean).join(" ");
  return /regulat|complian|statut|legal requirement|audit trail|audit log|certif|inspection|filing deadline|rule changes|rules change/i.test(text);
}

/** Every rule for the idea's model, each passed or failed. The verdict is these, so the pills a phone shows are exactly what failed a build. */
export function judgeChecks(model: Idea["monetizationModel"], site: Site, tracking = false): BuildCheck[] {
  if (site.page.trim().length === 0) return [{ id: "page", label: "Has a page", ok: false, issue: "There is no index.html (or any page) to judge." }];
  const copy = site.page + "\n" + site.readme;
  const check = (id: string, label: string, ok: boolean, issue: string): BuildCheck => (ok ? { id, label, ok } : { id, label, ok, issue });
  if (model === "saas") {
    const claim = OFFLINE_CLAIM.exec(copy);
    return [
      check("no_offline_claim", "No offline claims", !claim, `The copy says the product works on its own ("${claim?.[0].trim().slice(0, 80) ?? ""}"), which contradicts a hosted subscription. Remove that claim.`),
      check("account_header", "Workspace & account header", has(site.page, /workspace/i) && has(site.page, /account/i), "Add a workspace and account header, so it reads as a hosted app."),
      check("api_boundary", "Backend API boundary", has(site.all, /(api\.js|api boundary|backend api|\/api\/)/i), "Add an honest backend API boundary (api.js or a clearly marked section listing the calls the real backend serves)."),
      check("demo_sandbox", "Demo Sandbox toggle", has(site.page, /interactive demo sandbox/i), "Add a clearly labelled 'Interactive Demo Sandbox' toggle so the preview works without faking production guarantees."),
      ...(tracking
        ? [
          check("sync_badge", "Rules sync badge", has(site.page, /(sync|synced|updated)[^<]{0,60}(v\d|\d{4})|(v\d|\d{4})[^<]{0,60}(sync|synced)/i), "Add a live rules or schema sync status with a version badge (for example 'Rules v2026.12 · synced')."),
          check("audit_log", "Audit log", has(site.all, /audit/i), "Add an audit log of submissions that the server keeps."),
        ]
        : []),
    ];
  }
  const monthly = MONTHLY_CLAIM.test(copy);
  const subscription = !monthly && SUBSCRIPTION_WORD.test(copy);
  return [
    check("no_monthly", "No monthly pricing", !monthly && !subscription, monthly ? "The copy prices or describes a monthly charge, but a licensed tool is sold as a one-time or yearly license. Remove the monthly wording." : "The copy calls it a subscription, but a licensed tool is sold as a license. Say license."),
    check("no_own_paywall", "No paywall of its own", !OWN_PAYWALL.test(site.page) && !/verifyLicense|isUnlocked|licen[sc]e[_-]?key/i.test(site.scripts), "This is the open proof of concept: remove its own paywall (the price or pricing section, the buy button, the licence or unlock form, the Company or Dealer ID, the sample key, the capped or watermarked preview, and any code that checks a key). Payment and licensing are added later by another step."),
    check("paid_marked", "Paid feature marked", has(site.page + site.scripts, /data-paid\s*=/i), "Mark the control that would be the paid feature (the full export, the premium action) with a data-paid=\"<short-name>\" attribute on the element, so a later step can gate it without editing the page."),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// What makes a prototype look like a toy to a real buyer, whatever it sells: invented proof, a form that asks for a customer's real private data, a card form on a
// landing page, a demo that needs an upload before it shows anything, a link or a form that goes nowhere. Read from the files, so they hold every time.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------

/** The text with a denial in front of a phrase left out: "no testimonials", "we have no customers yet" is honest, not proof. */
const NEGATED = /\b(no|not|zero|without|never|aren'?t|isn'?t|don'?t|doesn'?t|yet|any)\b[^.<>\n]{0,40}$/i;
const found = (text: string, re: RegExp): string | null => {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  for (const m of text.matchAll(g)) {
    const before = text.slice(Math.max(0, m.index! - 48), m.index!);
    if (!NEGATED.test(before)) return m[0].replace(/\s+/g, " ").trim().slice(0, 70);
  }
  return null;
};

const TESTIMONIAL = /(class|id)\s*=\s*["'][^"']*(testimonial|customer-quote|review-card|reviews?-(section|list|carousel|widget|wall|slider)|customer-reviews?|star-rating)[^"']*["']|<h[1-4][^>]*>[^<]*(testimonials?|what (our )?(customers|users|clients) say|customer stories|case stud(y|ies)|loved by|(customer|user|client|verified) reviews?)\b|[★⭐]{3,}|\b[1-5](\.\d)?\s*(\/|out of)\s*5\s*(stars?|rating)?|\brated\s+[1-5](\.\d)?\b/i;
const COUNTS = /\btrusted by\s+(over\s+|more than\s+)?[\d,]+\+?|\b[\d,]{2,}\+?\s+(happy\s+|active\s+|paying\s+)?(customers|users|teams|companies|businesses|accountants|clinics|shops|firms|subscribers)\b|\bjoin(ed)?\s+(over\s+)?[\d,]{2,}\+?\b|\bused by\s+(over\s+)?[\d,]{2,}\+?/i;
const SAMPLE_FIRST = /(try|load|use|run|start with|see it with)[^<>\n]{0,30}(sample|example|demo)\b|\b(sample|example|demo) (data|file|document|payroll|invoice|filing|csv|records?)\b/i;
const STAYS_LOCAL = /(stays?|remains?|never leaves?|processed|runs?|handled|kept)[^<>\n]{0,40}(in your browser|on your device|locally|on this page)|not (uploaded|sent|stored)/i;
const UPLOAD_REAL = /(upload|paste|drop|attach|import)\s+(your|the|a)\s+(real|actual|own|company|customer|employee|payroll|production|live)\b|upload your (file|data|csv|spreadsheet|records|documents?)\b/i;

/** Tags of one kind in the page, as their opening tags. */
const tagsOf = (page: string, name: string): string[] => [...page.matchAll(new RegExp("<" + name + "\\b[^>]*>", "gi"))].map((m) => m[0]);

export function safetyChecks(site: Site): BuildCheck[] {
  if (site.page.trim().length === 0) return [];
  const copy = site.page + "\n" + site.readme;
  const check = (id: string, label: string, ok: boolean, issue: string): BuildCheck => (ok ? { id, label, ok } : { id, label, ok, issue });

  const proof = found(site.page, TESTIMONIAL);
  const counts = found(copy, COUNTS);
  const inputs = tagsOf(site.page, "input").concat(tagsOf(site.page, "textarea"));
  const card = inputs.find((t) => /autocomplete\s*=\s*["']cc-|(name|id|placeholder|aria-label)\s*=\s*["'][^"']*(card[ -_]?(number|no)|cvv|cvc|security code|expir(y|ation)|routing number|account number|iban)/i.test(t));
  const cardLabel = found(site.page, /<label[^>]*>[^<]*(card number|cvv|cvc|security code|routing number)/i);
  const ssn = inputs.find((t) => /(name|id|placeholder|aria-label)\s*=\s*["'][^"']*(ssn|social[ -_]?security|tax[ -_]?id|national[ -_]?id)/i.test(t));
  const masks = /(redact|mask|obfuscat|scrub)/i.test(site.scripts + site.page);
  const files = tagsOf(site.page, "input").filter((t) => /type\s*=\s*["']?file/i.test(t));
  const upload = UPLOAD_REAL.exec(copy);
  const sampleFirst = SAMPLE_FIRST.test(copy) && SAMPLE_FIRST.test(site.page);
  const dead = tagsOf(site.page, "a").filter((t) => /href\s*=\s*["'](#|javascript:[^"']*|)["']/i.test(t) && !/(onclick|role\s*=|data-[\w-]+|id\s*=)/i.test(t));
  const listens = /addEventListener\(\s*["']submit["']|\.onsubmit\s*=|onsubmit\s*=|\.requestSubmit|new FormData/i.test(site.all);
  const forms = tagsOf(site.page, "form").filter((t) => !/onsubmit\s*=/i.test(t) && (/action\s*=\s*["'](#|)["']/i.test(t) || !/action\s*=/i.test(t)));
  const handlerless = forms.length > 0 && !listens;

  return [
    check("no_fake_proof", "No made-up testimonials or ratings", !proof, `The page shows social proof ("${proof ?? ""}") that cannot be real for a product with no customers. Remove every testimonial, review, star rating, case study and customer quote; use real proof instead (exactly what it checks, its price, what it does not do).`),
    check("no_fake_counts", "No invented customer counts", !counts, `The copy claims a number of customers or users ("${counts ?? ""}"). There are none yet: remove it, and any 'trusted by' or 'join N' line.`),
    check("no_raw_card", "No card or bank fields on the page", !card && !cardLabel, "The page has its own card or bank-account fields. Payment must go to a hosted checkout link or button; never collect card numbers, CVV or bank details on the page."),
    check("ssn_masked", "Personal identifiers are masked", !ssn || masks, "The page takes an SSN or tax ID in a field with no masking or redaction. Mask identifiers as they are typed or pasted, warn that real ones should not be entered, and never store them."),
    check("sample_first", "Sample data first, no real upload to try it", !((files.length > 0 || upload) && !(sampleFirst && STAYS_LOCAL.test(copy))), "The demo asks for a file or real data without a sample-first flow. Add a clearly labelled 'Try sample data' action that runs the tool in one click, and say plainly that files are processed in the browser and not uploaded; never ask for real company or personal data to try it."),
    check("no_dead_links", "No dead links", dead.length === 0, `There are ${dead.length} link${dead.length === 1 ? "" : "s"} that go nowhere (href="#" or empty, with no handler). Point each at a real section, file or hosted page, or make it a button with a real action.`),
    check("forms_work", "Every form does something", !handlerless, "A form has no submit handler and no action. Wire it to real behaviour in the page (a local calculation, a download, a saved setting) or remove it; a form that goes nowhere is a dead end."),
  ];
}

/**
 * The skeptical buyer reads the page against the spec the Planner wrote for it: when the spec marks any rule it relies on as UNVERIFIED, the page may call it a draft,
 * never claim to be compliant, certified or approved.
 */
export function specChecks(site: Site, spec: string): BuildCheck[] {
  if (!/UNVERIFIED/.test(spec) || site.page.trim().length === 0) return [];
  const claim = found(site.page + "\n" + site.readme, /\b(fully |100% |officially |guaranteed )?(compliant with|compliance certified|certified|approved by|endorsed by|meets all|guarantees compliance)\b/i);
  return [claim ? { id: "no_unverified_claims", label: "No compliance claims the spec cannot back", ok: false, issue: `BUILD_SPEC.md marks some of the rules this relies on as UNVERIFIED, but the page says "${claim}". Describe them as a draft approximation that must be checked against the official source; never claim to be compliant, certified or approved.` } : { id: "no_unverified_claims", label: "No compliance claims the spec cannot back", ok: true }];
}

/** Every rule for a build in its folder: the ones for how it earns money, and, when a look was pinned for it, the ones that hold it to that look. */
export function allChecks(model: Idea["monetizationModel"], dir: string, tracking = false): BuildCheck[] {
  const site = readSite(dir);
  let spec = "";
  try {
    spec = fs.readFileSync(path.join(dir, "BUILD_SPEC.md"), "utf8");
  } catch {
    spec = "";
  }
  return [...judgeChecks(model, site, tracking), ...safetyChecks(site), ...specChecks(site, spec), ...(checkPin(dir) ?? [])];
}

export function judgeBuild(idea: Pick<Idea, "monetizationModel"> & Partial<Pick<Idea, "name" | "oneLiner" | "audience" | "painPoint" | "valueMoat">>, dir: string): BuildVerdict {
  const issues = allChecks(idea.monetizationModel, dir, needsRuleTracking(idea)).flatMap((c) => (c.ok || !c.issue ? [] : [c.issue]));
  return { ok: issues.length === 0, issues };
}

export function judgeSite(model: Idea["monetizationModel"], site: Site): BuildVerdict {
  const issues = judgeChecks(model, site).flatMap((c) => (c.ok || !c.issue ? [] : [c.issue]));
  return { ok: issues.length === 0, issues };
}
