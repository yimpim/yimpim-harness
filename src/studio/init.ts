/**
 * `yimpim studio init <folder>`: brings any static project (one written by hand or by another tool) to the point where `yimpim studio plan` can run.
 * It reads the folder, writes a starter studio.json (the only file it ever writes, and never over an existing one without --force), and prints a read-only pre-flight
 * checklist of what `studio plan` would refuse or warn about: inline scripts and style blocks, files loaded from other sites, missing files, an older page's own gate,
 * and export or paid buttons that are not marked with data-paid. Questions it cannot answer from the folder are asked, or listed when there is nobody to ask.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { assetProblems, hygiene } from "./baseline.js";
import { DEFAULT_DATA, DEFAULT_PROCESSORS, DEFAULT_REFUND_DAYS, type Region } from "./legal.js";
import { readProfile } from "./profile.js";
import { collectBundle, detectOwnGate, MANIFEST_FILE, readManifest, removeById, type Manifest, type OwnGate } from "./package.js";

export interface Candidate {
  /** A selector the manifest can use, when the button has an id or a class. */
  selector?: string;
  /** What the button says or is called, for the person. */
  label: string;
  /** Already carries data-paid. */
  marked: boolean;
}

export interface Inspection {
  entry: string;
  title: string;
  name: string;
  productName: string;
  candidates: Candidate[];
  marked: number;
  gate: OwnGate[];
}

const PAID_WORDS = /export|download|save|print|generate|stl|3mf|obj|png|svg|pdf|share|batch|high[- ]?res|premium|pro\b|full/i;
const PLACEHOLDER_DOMAIN = "mail.example.com";
const ident = /^[A-Za-z_][A-Za-z0-9_-]{0,60}$/;

const attr = (tag: string, name: string): string => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1] ?? "";
const plain = (s: string): string => s.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

export function slug(s: string): string {
  const x = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 38)
    .replace(/-+$/g, "");
  return x.length >= 3 ? x : "";
}

/** What the folder says about itself. Reads only; no file is changed. */
export function inspectFolder(dir: string): Inspection {
  const root = path.resolve(dir);
  const htmls = fs.existsSync(root) ? fs.readdirSync(root).filter((f) => /[.]html?$/i.test(f)) : [];
  const entry = htmls.includes("index.html") ? "index.html" : htmls.length === 1 ? htmls[0]! : "";
  if (!entry) throw new Error(htmls.length === 0 ? `${dir} has no .html page. studio works on a static page folder.` : `${dir} has no index.html and several pages (${htmls.join(", ")}). Name the entry in studio.json.`);
  const html = fs.readFileSync(path.join(root, entry), "utf8");
  const rawTitle = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "") || plain(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? "") || path.basename(root);
  const productName = rawTitle.split(/\s+[-|–—:·]\s+/)[0]!.slice(0, 60).trim() || path.basename(root);
  const name = slug(productName) || slug(path.basename(root)) || "my-product";
  const candidates: Candidate[] = [];
  let marked = 0;
  const seen = new Set<string>();
  const add = (tag: string, text: string): void => {
    const id = attr(tag, "id");
    const cls = attr(tag, "class").split(/\s+/)[0] ?? "";
    const label = (text || attr(tag, "value") || attr(tag, "aria-label") || attr(tag, "title") || id).slice(0, 50);
    const has = /\sdata-paid\b/i.test(tag);
    if (has) marked++;
    const hay = `${text} ${id} ${attr(tag, "class")} ${attr(tag, "data-action")} ${attr(tag, "aria-label")} ${attr(tag, "title")} ${attr(tag, "download")}`;
    if (!has && !PAID_WORDS.test(hay)) return;
    const selector = id && ident.test(id) ? `#${id}` : cls && ident.test(cls) ? `.${cls}` : undefined;
    const key = `${selector ?? ""}|${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ ...(selector ? { selector } : {}), label: label || "(no label)", marked: has });
  };
  for (const m of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) if (!/\shref\s*=\s*["'](mailto:|tel:|https?:)/i.test(m[2]!)) add(m[2]!, plain(m[3]!));
  for (const m of html.matchAll(/<input\b([^>]*)>/gi)) if (/type\s*=\s*["']?(button|submit)/i.test(m[1]!)) add(m[1]!, "");
  return { entry, title: rawTitle, name, productName, candidates: candidates.slice(0, 12), marked, gate: detectOwnGate(html) };
}

export interface Answers {
  name?: string;
  productName?: string;
  priceUsd?: number;
  domain?: string;
  zone?: string;
  /** The regions for the privacy page, taken from the business profile when there is one. */
  regions?: Region[];
  /** Today, fixed into the file so the legal pages do not change from day to day (tests pass their own). */
  today?: string;
}

/** The starter file: every value is either read from the folder, given by the person, or a clearly marked placeholder. */
export function starterManifest(i: Inspection, a: Answers = {}): { manifest: Manifest; placeholders: string[] } {
  const placeholders: string[] = [];
  const name = a.name ?? i.name;
  const letters = name.replace(/[^a-z]/g, "").toUpperCase().slice(0, 5);
  const domain = a.domain ?? PLACEHOLDER_DOMAIN;
  if (!a.domain) placeholders.push("email.domain");
  if (a.priceUsd === undefined) placeholders.push("priceUsd");
  const lockable = i.candidates.filter((c) => !c.marked && c.selector);
  const manifest: Manifest = {
    name,
    productName: a.productName ?? i.productName,
    priceUsd: a.priceUsd ?? 19,
    ...(i.entry !== "index.html" ? { entry: i.entry } : {}),
    email: { domain, ...(a.zone ? { zone: a.zone } : {}) },
    licence: { keyPrefix: letters.length >= 2 ? `${letters}1`.slice(0, 10) : "PROD1", mailFromName: a.productName ?? i.productName, mailFromLocal: "licence" },
    refund_days: DEFAULT_REFUND_DAYS,
    data_collected: [...DEFAULT_DATA],
    processors: [...DEFAULT_PROCESSORS],
    ...(a.regions ? { regions: a.regions } : {}),
    legal_effective_date: a.today ?? new Date().toISOString().slice(0, 10),
    // marked controls are locked by default (the packager does that); unmarked candidates with a selector are offered here, for the person to keep or delete
    ...(i.marked === 0 && lockable.length ? { lock: lockable.slice(0, 4).map((c) => ({ selector: c.selector!, mode: "disable" as const })) } : {}),
  };
  return { manifest, placeholders };
}

export interface Check {
  level: "ok" | "warn" | "fail";
  text: string;
}

/** The read-only pre-flight: what `studio plan` would say about this folder, plus the paid controls that are not marked. */
export function preflight(dir: string, entry: string, manifest?: Manifest): Check[] {
  const out: Check[] = [];
  const { files, problems } = collectBundle(dir, entry);
  for (const p of problems) out.push({ level: "fail", text: p });
  const h = hygiene(files);
  for (const e of h.errors) out.push({ level: "fail", text: e });
  for (const e of assetProblems(files)) if (!problems.includes(e)) out.push({ level: "fail", text: e });
  for (const w of h.warnings) out.push({ level: "warn", text: w });
  // as the packager does: what replace_gate names is taken out first, then what is left is looked at
  let page = files[entry] ?? "";
  for (const r of manifest?.replace_gate?.remove ?? []) {
    const next = removeById(page, r.slice(1));
    if (next === null) out.push({ level: "fail", text: `replace_gate: ${r} is not in ${entry}.` });
    else page = next;
  }
  // one line for the gate and one for the pricing, naming the outermost elements (a form inside a section is gone when the section is)
  const found = detectOwnGate(page);
  const names = (kind: OwnGate["kind"]): { ids: string[]; where: string } => {
    const of = found.filter((g) => g.kind === kind);
    const boxes = of.filter((g) => /^<(section|div|aside|dialog)/.test(g.where));
    const pick = boxes.length ? boxes : of;
    return { ids: pick.flatMap((g) => (g.id ? [`#${g.id}`] : [])), where: pick.map((g) => g.where).join(", ") };
  };
  const gate = names("licence form");
  if (gate.where) out.push({ level: "fail", text: `${entry}: it has its own licence form (${gate.where}). Add "replace_gate": { "remove": [${gate.ids.length ? gate.ids.map((x) => `"${x}"`).join(", ") : '"#<container id>"'}] } to studio.json.` });
  const price = names("pricing section");
  if (price.where) out.push({ level: "warn", text: `${entry}: it has a pricing or checkout section of its own (${price.where}). List ${price.ids.length ? price.ids.join(", ") : "it"} in replace_gate.remove or it will sit beside the studio's.` });
  const insp = inspectFolder(dir);
  const covered = new Set([...(manifest?.lock ?? []).map((l) => l.selector), ...(manifest?.triggers ?? [])]);
  const unmarked = insp.candidates.filter((c) => !c.marked && !(c.selector && covered.has(c.selector)));
  for (const c of unmarked) out.push({ level: "warn", text: `"${c.label}" looks like an export or paid action and is not marked. Add data-paid="${(slug(c.label) || "export").slice(0, 20)}" to it${c.selector ? ` (or list ${c.selector} under lock in studio.json)` : ""}.` });
  if (insp.marked === 0 && (manifest?.lock ?? []).length === 0) out.push({ level: "warn", text: "Nothing is marked as the paid part, so the licence would unlock nothing. Mark the premium action with data-paid." });
  if (manifest?.email.domain === PLACEHOLDER_DOMAIN) out.push({ level: "warn", text: `email.domain is the placeholder ${PLACEHOLDER_DOMAIN}: use a domain you own, set up with Resend.` });
  if (!out.some((c) => c.level === "fail")) out.unshift({ level: "ok", text: "No file is blocked: scripts and styles are files, nothing loads from another site, every named file exists." });
  return out;
}

function parseFlags(args: string[]): { dir?: string; flags: Record<string, string | true> } {
  const flags: Record<string, string | true> = {};
  let dir: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (["yes", "force", "json"].includes(k)) flags[k] = true;
      else flags[k] = args[++i] ?? "";
    } else if (!dir) dir = a;
  }
  return { ...(dir ? { dir } : {}), flags };
}

export async function initCommand(args: string[]): Promise<number> {
  const { dir, flags } = parseFlags(args);
  if (!dir) {
    console.error("Usage: yimpim studio init <folder> [--name <slug>] [--price <usd>] [--domain <mail.example.com>] [--zone <example.com>] [--yes] [--force] [--json]");
    return 2;
  }
  const abs = path.resolve(dir);
  let insp: Inspection;
  try {
    insp = inspectFolder(abs);
  } catch (err) {
    console.log(`[FAIL] ${(err as Error).message}`);
    return 1;
  }
  const file = path.join(abs, MANIFEST_FILE);
  const exists = fs.existsSync(file);
  const a: Answers = {};
  if (typeof flags.name === "string" && flags.name) a.name = flags.name;
  if (typeof flags.price === "string" && Number(flags.price) > 0) a.priceUsd = Number(flags.price);
  if (typeof flags.domain === "string" && flags.domain) a.domain = flags.domain;
  if (typeof flags.zone === "string" && flags.zone) a.zone = flags.zone;
  // what cannot be read from a folder is asked; with nobody to ask (no terminal, or --yes) the starter is written with placeholders and the questions are listed
  const questions: string[] = [];
  if (!exists || flags.force) {
    const ask = process.stdin.isTTY && !flags.yes && !flags.json;
    if (ask) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        a.name ??= (await rl.question(`Short name for the staging address [${insp.name}]: `)).trim() || undefined;
        if (a.priceUsd === undefined) {
          const p = Number((await rl.question("Price in US dollars (one-time) [19]: ")).trim());
          if (p > 0) a.priceUsd = p;
        }
        a.domain ??= (await rl.question(`Domain licence emails are sent from, set up with Resend [${PLACEHOLDER_DOMAIN}]: `)).trim() || undefined;
        if (a.domain) a.zone ??= (await rl.question("The Cloudflare zone that domain belongs to (blank to skip): ")).trim() || undefined;
      } finally {
        rl.close();
      }
    } else {
      if (a.priceUsd === undefined) questions.push("What one-time price (USD) should the licence cost? (19 is a placeholder)");
      if (!a.domain) questions.push("Which domain should licence emails come from (for example mail.yourdomain.com)? Set up with Resend and Cloudflare.");
    }
  }
  let manifest: Manifest | undefined;
  const lines: Check[] = [];
  if (exists && !flags.force) {
    try {
      manifest = readManifest(abs);
      lines.push({ level: "ok", text: `${MANIFEST_FILE} already exists and is valid; it was not changed (use --force to rewrite).` });
    } catch (err) {
      lines.push({ level: "fail", text: (err as Error).message });
    }
  } else {
    let profileCountry: Region | undefined;
    try {
      profileCountry = readProfile()?.country;
    } catch {
      profileCountry = undefined;
    }
    if (profileCountry && !a.regions) a.regions = [profileCountry];
    const s = starterManifest(insp, a);
    fs.writeFileSync(file, JSON.stringify(s.manifest, null, 2) + "\n");
    try {
      manifest = readManifest(abs);
      lines.push({ level: "ok", text: `Wrote ${MANIFEST_FILE} (${s.manifest.productName}, $${s.manifest.priceUsd}, entry ${insp.entry}).` });
      for (const p of s.placeholders) lines.push({ level: "warn", text: `${p} is a placeholder: edit it in ${MANIFEST_FILE} before \`studio plan\`.` });
    } catch (err) {
      lines.push({ level: "fail", text: (err as Error).message });
    }
  }
  let haveProfile = false;
  try {
    haveProfile = readProfile() !== null;
  } catch {
    haveProfile = false;
  }
  if (!haveProfile) lines.push({ level: "warn", text: "No business profile yet: `studio plan` needs one to write /terms, /privacy and /refund. Run: yimpim studio profile" });
  const checks = [...lines, ...preflight(abs, insp.entry, manifest)];
  const failed = checks.some((c) => c.level === "fail");
  if (flags.json) {
    console.log(JSON.stringify({ folder: abs, inspection: insp, manifest, checks, questions, ready: !failed }, null, 2));
    return failed ? 1 : 0;
  }
  const mark = { ok: "[ok]  ", warn: "[warn]", fail: "[FAIL]" };
  console.log(`studio init: ${insp.productName} (${insp.entry})`);
  for (const c of checks) console.log(`${mark[c.level]} ${c.text}`);
  if (questions.length) {
    console.log("");
    console.log("Questions for you:");
    for (const q of questions) console.log(`  - ${q}`);
  }
  console.log("");
  console.log(failed ? "Not ready: fix the lines marked FAIL, then run `yimpim studio plan` (run `studio init` again any time to re-check; it changes nothing)." : "Ready for `yimpim studio plan` once the warnings are settled. Nothing in the folder was changed except the starter studio.json.");
  return failed ? 1 : 0;
}
