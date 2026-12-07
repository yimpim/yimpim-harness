/**
 * The monetization packager (stage 2). A product that passed its proof-of-concept review is a plain folder; this reads its studio.json manifest and makes, without editing the
 * folder, the bundle that goes live: only the files the page reaches (not the notes, tests and build records beside it), the standard licence section and checkout wired into the
 * page, the security headers file, the generated public files, and the licence service with an email in the product's colours. Run twice it gives the same bundle and the same plan
 * hash. The product's own folder is never changed.
 */
import fs from "node:fs";
import path from "node:path";
import { hygiene } from "./baseline.js";
import { declarationProblems, injectLegalLinks, legalProblems, renderLegal, type DataKind, type ProcessorId, type Region } from "./legal.js";
import type { Profile } from "./profile.js";
import type { GeneratedFile, PlanInput } from "./plan.js";
import { headersFile } from "./templates/headers.js";
import { LICENCE_CLIENT_FILE, LICENCE_CLIENT_SOURCE } from "./templates/licenceClient.js";
import { checkBrand, DEFAULT_BRAND, licenceWorkerSource, type EmailBrand } from "./templates/licenceWorker.js";
import { MONETIZE_CSS_FILE, MONETIZE_JS, MONETIZE_JS_FILE, MONETIZE_MARKER, MONETIZE_OPTIONS_FILE, monetizeCss, monetizeOptionsJs, monetizeSection, validSelector, type MonetizeOptions } from "./templates/monetize.js";

export const MANIFEST_FILE = "studio.json";

export interface Manifest {
  /** The product's short name: lowercase letters, digits and dashes. It becomes the staging address and every resource's name. */
  name: string;
  productName: string;
  priceUsd: number;
  /** The page that gets the licence section. */
  entry?: string;
  licence?: { keyPrefix?: string; mailFromName?: string; mailFromLocal?: string };
  email: { domain: string; zone?: string };
  /** Colours for the licence email. Anything left out is read from the product's tokens file (design-system/tokens.css) or falls back to a neutral look. */
  brand?: Partial<EmailBrand>;
  /** Selectors of the product's own buy buttons, which then open the checkout too. */
  triggers?: string[];
  /** Parts of the page to hide or dim until licensed. */
  lock?: { selector: string; mode?: "hide" | "disable" }[];
  /**
   * For an older proof of concept that built its own licence gate or pricing section: the elements to take out, by id ("#license-gate"), so the studio's one licence section is the
   * only one. The packager never guesses what to delete: without this, a page that has a licence form is refused and the elements it found are listed.
   */
  replace_gate?: { remove: string[] };
  /** Days a buyer can ask for a refund; it is written into /refund and /terms. Default 14. */
  refund_days?: number;
  /** What the product collects (none of it personal in this file): email, license_key, ip_address, usage_analytics, or none_local_only on its own. Default email and license_key. */
  data_collected?: DataKind[];
  /** Services that handle customer data: paddle (always), cloudflare, neon, resend, sentry. Each one adds its clause to /privacy. Default paddle, cloudflare, resend. */
  processors?: ProcessorId[];
  /** Which regional clauses /privacy carries: CA, US, EU. Default: the country in the business profile. */
  regions?: Region[];
  /** The date written on the legal pages (YYYY-MM-DD). It is fixed in this file so the pages, and the plan hash, do not change from day to day. */
  legal_effective_date?: string;
}

const NAME = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const HOST = /^(?=.{4,100}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$/i;
const BINARY = /[.](png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|pdf|zip|mp3|mp4|wav|webm)$/i;
const TEXT_REF = /["'`]((?:[.]{0,2}\/)?[A-Za-z0-9_@./-]+[.](?:svg|json|css|js|mjs|html?|txt|xml|webmanifest|png|jpe?g|gif|webp|avif|ico|woff2?))["'`]/g;
const MAX_FILE = 5_000_000;
const MAX_TOTAL = 20_000_000;

/** Reads and checks the manifest, with every problem named at once. */
export function readManifest(dir: string): Manifest {
  const file = path.join(dir, MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(fs.existsSync(file) ? `${MANIFEST_FILE} is not valid JSON: ${(err as Error).message}` : `${dir} has no ${MANIFEST_FILE}. It needs name, productName, priceUsd and email.domain.`);
  }
  const m = raw as Partial<Manifest>;
  const bad: string[] = [];
  if (!m || typeof m !== "object") throw new Error(`${MANIFEST_FILE} must be an object.`);
  if (typeof m.name !== "string" || !NAME.test(m.name)) bad.push("name must be lowercase letters, digits and dashes, 3 to 40 characters");
  if (typeof m.productName !== "string" || m.productName.trim().length < 1 || m.productName.length > 60 || /[\r\n]/.test(m.productName)) bad.push("productName must be 1 to 60 characters on one line");
  if (typeof m.priceUsd !== "number" || !Number.isFinite(m.priceUsd) || m.priceUsd <= 0 || m.priceUsd > 10000) bad.push("priceUsd must be a number above 0 and at most 10000");
  if (!m.email || typeof m.email.domain !== "string" || !HOST.test(m.email.domain)) bad.push("email.domain must be a domain like mail.example.com");
  if (m.email?.zone !== undefined && !HOST.test(String(m.email.zone))) bad.push("email.zone must be a domain like example.com");
  if (m.entry !== undefined && (typeof m.entry !== "string" || !/^[A-Za-z0-9_./-]+[.]html?$/.test(m.entry) || m.entry.includes(".."))) bad.push("entry must be an .html file inside the folder");
  if (m.licence?.keyPrefix !== undefined && !/^[A-Z][A-Z0-9]{1,9}$/.test(m.licence.keyPrefix)) bad.push("licence.keyPrefix must be 2 to 10 capital letters or digits, starting with a letter");
  if (m.licence?.mailFromLocal !== undefined && !/^[a-z0-9._-]{1,40}$/i.test(m.licence.mailFromLocal)) bad.push("licence.mailFromLocal must be the part before the @ (letters, digits, . _ -)");
  if (m.licence?.mailFromName !== undefined && !/^[^<>"\r\n]{1,60}$/.test(m.licence.mailFromName)) bad.push("licence.mailFromName must be plain text without < > or quotes");
  for (const s of [...(m.triggers ?? []), ...(m.lock ?? []).map((l) => l.selector)]) if (typeof s !== "string" || !validSelector(s)) bad.push(`"${String(s)}" is not a plain CSS selector`);
  for (const r of m.replace_gate?.remove ?? []) if (typeof r !== "string" || !/^#[A-Za-z][A-Za-z0-9_-]{0,60}$/.test(r)) bad.push(`replace_gate.remove entries are element ids like "#license-gate" (got "${String(r)}")`);
  for (const l of m.lock ?? []) if (l.mode !== undefined && l.mode !== "hide" && l.mode !== "disable") bad.push(`lock mode must be "hide" or "disable" (got "${String(l.mode)}")`);
  bad.push(...declarationProblems({ ...m, productName: String(m.productName ?? ""), priceUsd: Number(m.priceUsd) }));
  try {
    checkBrand(m.brand);
  } catch (err) {
    bad.push((err as Error).message.replace(/[.]$/, ""));
  }
  if (bad.length) throw new Error(`${MANIFEST_FILE} has problems:\n- ${bad.join("\n- ")}`);
  return m as Manifest;
}

const pickLegal = (m: Manifest) => ({ ...(m.refund_days !== undefined ? { refund_days: m.refund_days } : {}), ...(m.data_collected ? { data_collected: m.data_collected } : {}), ...(m.processors ? { processors: m.processors } : {}), ...(m.regions ? { regions: m.regions } : {}), ...(m.legal_effective_date ? { legal_effective_date: m.legal_effective_date } : {}) });

const norm = (p: string): string => path.posix.normalize(p.replace(/\\/g, "/")).replace(/^(?:[.]?\/)+/, "");

/** The brand: the manifest's colours, else the product's own tokens, else the neutral default. */
export function brandFor(dir: string, m: Manifest): EmailBrand {
  const tokens = ["design-system/tokens.css", "tokens.css"].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  const css = tokens ? fs.readFileSync(tokens, "utf8") : "";
  const token = (...names: string[]): string | undefined => {
    for (const n of names) {
      const v = new RegExp(`--${n}\\s*:\\s*(#[0-9a-fA-F]{3,6})\\s*;`).exec(css)?.[1];
      if (v) return v;
    }
    return undefined;
  };
  const fromTokens: Partial<EmailBrand> = {
    ...(token("color-accent", "color-primary") ? { accent: token("color-accent", "color-primary")! } : {}),
    ...(token("color-on-accent", "color-on-primary") ? { onAccent: token("color-on-accent", "color-on-primary")! } : {}),
    ...(token("color-background") ? { background: token("color-background")! } : {}),
    ...(token("color-surface") ? { surface: token("color-surface")! } : {}),
    ...(token("color-text") ? { text: token("color-text")! } : {}),
    ...(token("color-text-muted") ? { muted: token("color-text-muted")! } : {}),
    ...(token("color-border") ? { border: token("color-border")! } : {}),
  };
  const brand = checkBrand({ ...fromTokens, ...(m.brand ?? {}) });
  // an email's card sits on its background: if the product's surface and background are the same, keep them apart with the default white
  return brand.surface === brand.background ? { ...brand, surface: DEFAULT_BRAND.surface } : brand;
}

/**
 * The files the page reaches, starting from the entry page: scripts, stylesheets, @imports, images, linked local pages, and files a script names in a quoted string (a data
 * file it fetches). Notes, tests, build records and anything else beside the page are left out, so they are never published.
 */
export function collectBundle(dir: string, entry: string): { files: Record<string, string>; problems: string[] } {
  const root = path.resolve(dir);
  const files: Record<string, string> = {};
  const problems: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  const visit = (rel: string): void => {
    const key = norm(rel);
    if (seen.has(key)) return;
    seen.add(key);
    const abs = path.resolve(root, key);
    if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return;
    if (key.split("/").some((p) => p.startsWith(".") || p === "node_modules")) return;
    if (BINARY.test(key)) {
      problems.push(`${key}: a binary file (images other than SVG, fonts) cannot be packaged yet. Use an SVG or inline it as data.`);
      return;
    }
    const size = fs.statSync(abs).size;
    total += size;
    if (size > MAX_FILE || total > MAX_TOTAL) {
      problems.push(`${key}: the bundle is too large (a file over ${MAX_FILE / 1e6} MB or ${MAX_TOTAL / 1e6} MB in all).`);
      return;
    }
    const text = fs.readFileSync(abs, "utf8");
    files[key] = text;
    const dirOf = key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "";
    const follow = (ref: string): void => {
      const clean = ref.split(/[?#]/)[0]!;
      if (!clean || /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(clean) || /^(?:data:|blob:|mailto:|tel:|javascript:|#)/i.test(clean)) return;
      visit(clean.startsWith("/") ? clean.slice(1) : `${dirOf}/${clean}`);
    };
    if (/[.]html?$/i.test(key)) {
      for (const m of text.matchAll(/<(?:script|img|source|video|audio|embed|iframe)\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) follow(m[1]!);
      for (const m of text.matchAll(/<link\b[^>]*?\shref\s*=\s*["']([^"']+)["'][^>]*>/gi)) follow(m[1]!);
      for (const m of text.matchAll(/<a\b[^>]*?\shref\s*=\s*["']([^"'#?]+[.]html?)["']/gi)) follow(m[1]!);
    } else if (/[.]css$/i.test(key)) {
      for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?/gi)) follow(m[1]!);
      for (const m of text.matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/gi)) follow(m[1]!);
    } else if (/[.]m?js$/i.test(key)) {
      for (const m of text.matchAll(TEXT_REF)) {
        const ref = m[1]!;
        const candidates = ref.startsWith("/") ? [ref.slice(1)] : [norm(ref), norm(`${dirOf}/${ref}`)];
        for (const c of candidates) if (fs.existsSync(path.resolve(root, c)) && fs.statSync(path.resolve(root, c)).isFile()) visit(c);
      }
    }
  };
  visit(entry);
  if (!files[norm(entry)]) problems.push(`The entry page ${entry} was not found in ${dir}.`);
  return { files, problems };
}

// ---- a proof of concept's own paywall ---------------------------------------------------------------------------------------------------------------------------

export interface OwnGate {
  kind: "licence form" | "pricing section";
  /** What was found, for the person: the tag and its id or class. */
  where: string;
  /** Its id, when it has one (so replace_gate can name it). */
  id?: string;
}

const attr = (tag: string, name: string): string => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1] ?? "";
const GATE_WORDS = /licen[sc]e|unlock|activation|serial[ -_]?(number|key)|dealer|company-?id/i;
const PRICING_WORDS = /pricing|paywall|checkout|buy-?now/i;

/** The licence forms, key inputs and pricing sections a page already has. Read from the markup only. */
export function detectOwnGate(html: string): OwnGate[] {
  const out: OwnGate[] = [];
  const seen = new Set<string>();
  const add = (g: OwnGate): void => {
    const k = `${g.kind}:${g.where}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(g);
    }
  };
  for (const m of html.matchAll(/<(input|textarea|form|section|div|aside|dialog)\b[^>]*>/gi)) {
    const tag = m[0];
    const name = m[1]!.toLowerCase();
    const id = attr(tag, "id");
    const label = `${id} ${attr(tag, "class")} ${attr(tag, "name")} ${attr(tag, "placeholder")} ${attr(tag, "aria-label")} ${attr(tag, "data-pattern")}`;
    const where = `<${name}${id ? ` id="${id}"` : attr(tag, "class") ? ` class="${attr(tag, "class").split(/\s+/)[0]}"` : ""}>`;
    if (/^(input|textarea|form)$/.test(name) && GATE_WORDS.test(label)) add({ kind: "licence form", where, ...(id ? { id } : {}) });
    else if (/^(section|div|aside|dialog)$/.test(name) && /licen[sc]e-?(gate|form|card)|unlock-?gate|paywall/i.test(label)) add({ kind: "licence form", where, ...(id ? { id } : {}) });
    else if (/^(section|div|aside|dialog)$/.test(name) && PRICING_WORDS.test(`${id} ${attr(tag, "class")}`)) add({ kind: "pricing section", where, ...(id ? { id } : {}) });
  }
  return out;
}

const VOID = new Set(["input", "br", "img", "hr", "meta", "link"]);

/** Takes the element with this id out of the page, with everything inside it. Returns null when there is no such element. */
export function removeById(html: string, id: string): string | null {
  const start = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\sid\\s*=\\s*["']${id.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}["'][^>]*>`, "i").exec(html);
  if (!start) return null;
  const tag = start[1]!.toLowerCase();
  const from = start.index;
  if (VOID.has(tag) || start[0].endsWith("/>")) return html.slice(0, from) + html.slice(from + start[0].length);
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = from + start[0].length;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : m[0].endsWith("/>") ? 0 : 1;
    if (depth === 0) return html.slice(0, from) + html.slice(m.index + m[0].length);
  }
  return null;
}

/** Puts the licence section and its scripts into a page. A page that already has them is left as it is. */
export function injectMonetization(html: string, o: MonetizeOptions): string {
  if (html.includes(MONETIZE_MARKER)) return html;
  const head = /<\/head>/i.exec(html);
  const body = /<\/body>/i.exec(html);
  if (!head || !body) throw new Error("The entry page needs a </head> and a </body> to put the licence section in.");
  const link = `    <link rel="stylesheet" href="${MONETIZE_CSS_FILE}" />\n  `;
  const scripts = [
    "https://cdn.paddle.com/paddle/v2/paddle.js",
    "licence-public.js",
    "checkout-config.js",
    "checkout-price.js",
    LICENCE_CLIENT_FILE,
    MONETIZE_OPTIONS_FILE,
    MONETIZE_JS_FILE,
  ].map((s) => `    <script src="${s}"></script>\n`).join("");
  const section = monetizeSection(o);
  // the later position is cut first so the earlier index stays right
  let out = html.slice(0, body.index) + section + scripts + "  " + html.slice(body.index);
  out = out.slice(0, head.index) + link + out.slice(head.index);
  return out;
}

export interface Packaged {
  manifest: Manifest;
  /** Everything that is deployed, in the order it is written. Generated files hold a reference, made when the plan is promoted. */
  files: Record<string, string | GeneratedFile>;
  input: Omit<PlanInput, "secrets">;
  warnings: string[];
  /** What was left out of the product folder, for the person to see. */
  left: string[];
}

/**
 * Packages a product folder. Throws one error naming every problem found. With a business profile it also writes /terms, /privacy and /refund into the bundle and checks that
 * the page links to them; `studio plan` always passes one (and refuses to run without it), so a plan never goes out without them.
 */
export function packageProduct(dir: string, opts: { profile?: Profile } = {}): Packaged {
  const manifest = readManifest(dir);
  const entry = norm(manifest.entry ?? "index.html");
  const { files: found, problems } = collectBundle(dir, entry);
  const h = hygiene(found);
  const all = [...problems, ...h.errors];
  // A page that already carries its own licence form or pricing: the studio's section is the only one, and what to remove is named by the person, never guessed.
  const gateWarnings: string[] = [];
  if (found[entry] !== undefined && !found[entry]!.includes(MONETIZE_MARKER)) {
    let page = found[entry]!;
    const removes = manifest.replace_gate?.remove ?? [];
    for (const r of removes) {
      const next = removeById(page, r.slice(1));
      if (next === null) all.push(`replace_gate: ${r} is not in ${entry}.`);
      else page = next;
    }
    found[entry] = page;
    for (const g of detectOwnGate(page)) {
      if (g.kind === "licence form") all.push(`${entry}: the page has its own licence form (${g.where}). The studio adds the only one, so two would sit side by side. Name what to take out in studio.json: "replace_gate": { "remove": [${g.id ? `"#${g.id}"` : '"#<the id of its container>"'}] }. Nothing is removed unless you list it.`);
      else gateWarnings.push(`${entry}: the page has a pricing or checkout section of its own (${g.where}). It will sit beside the studio's licence section; list it in replace_gate.remove to take it out.`);
    }
    for (const r of removes) {
      const id = r.slice(1);
      const users = Object.entries(found).filter(([f, t]) => /[.]m?js$/i.test(f) && new RegExp(`["'#]${id.replace(/[-]/g, "[-]")}["']?`).test(t)).map(([f]) => f);
      if (users.length) gateWarnings.push(`${users.join(", ")} still refers to ${r}, which was removed: check that it copes with the element being missing.`);
    }
  }
  if (all.length) throw new Error(`${dir} is not ready to package:\n- ${all.join("\n- ")}`);
  const keyPrefix = manifest.licence?.keyPrefix ?? `${manifest.name.replace(/[^a-z0-9]/g, "").slice(0, 4).toUpperCase().padEnd(2, "X")}1`;
  const fromName = manifest.licence?.mailFromName ?? manifest.productName.replace(/[<>"\r\n]/g, "");
  const mailFrom = `${fromName} <${manifest.licence?.mailFromLocal ?? "licence"}@${manifest.email.domain}>`;
  const price = `$${Number.isInteger(manifest.priceUsd) ? manifest.priceUsd : manifest.priceUsd.toFixed(2)}`;
  const options: MonetizeOptions = {
    productId: manifest.name,
    productName: manifest.productName,
    price,
    triggers: manifest.triggers ?? [],
    // no lock list: the proof of concept's own data-paid marks (the controls its builder said would be the paid feature) are locked until licensed
    lock: (manifest.lock ?? (Object.values(found).some((t) => /data-paid\s*=/.test(t)) ? [{ selector: "[data-paid]", mode: "disable" as const }] : [])).map((l) => ({ selector: l.selector, mode: l.mode ?? "disable" })),
  };
  const warnings = [...h.warnings, ...gateWarnings];
  const left: string[] = [];
  const files: Record<string, string | GeneratedFile> = { ...found };
  files[entry] = injectMonetization(found[entry]!, options);
  if (opts.profile) {
    const legal = renderLegal({ productName: manifest.productName, priceUsd: manifest.priceUsd, ...pickLegal(manifest) }, opts.profile);
    for (const [name, text] of Object.entries(legal)) {
      if (found[name] !== undefined) warnings.push(`${name}: the product's own file of this name is replaced by the generated legal page.`);
      files[name] = text;
    }
    files[entry] = injectLegalLinks(files[entry] as string);
    if ((manifest.refund_days ?? 14) < 14) warnings.push(`refund_days is ${manifest.refund_days}: check the refund period your payment provider requires before you go live.`);
    const lint = legalProblems(files, entry);
    if (lint.length) throw new Error(`${dir} is not ready to package:\n- ${lint.join("\n- ")}`);
  }
  if (files["_headers"] !== undefined) warnings.push("_headers: the product's own file is replaced by the standard security headers.");
  files["_headers"] = headersFile();
  for (const [name, content] of [[LICENCE_CLIENT_FILE, LICENCE_CLIENT_SOURCE], [MONETIZE_JS_FILE, MONETIZE_JS], [MONETIZE_CSS_FILE, monetizeCss(options.lock)], [MONETIZE_OPTIONS_FILE, monetizeOptionsJs(options)]] as const) {
    if (found[name] !== undefined) warnings.push(`${name}: the product's own file of this name is replaced by the standard one.`);
    files[name] = content;
  }
  files["licence-public.js"] = { $ref: "licensekey.publicKey", prefix: `window.YP_LICENCE={prefix:"${keyPrefix}",publicKey:"`, suffix: '"};' };
  files["checkout-price.js"] = { $ref: "price.id", prefix: 'window.YP_PADDLE_PRICE="', suffix: '";' };
  files["checkout-config.js"] = { $vault: "paddle.client_token", prefix: 'window.YP_PADDLE={env:"sandbox",token:"', suffix: '"};' };
  const input: Packaged["input"] = {
    name: manifest.name,
    needs: { sells: true, accounts: false, keepsUserData: false, heavyData: false },
    files,
    workerScript: licenceWorkerSource(brandFor(dir, manifest)),
    licence: { productId: manifest.name, keyPrefix, mailFrom, productName: manifest.productName },
    productName: `${manifest.productName} licence`,
    priceUsd: manifest.priceUsd,
    emailDomain: manifest.email.domain,
    emailZone: manifest.email.zone ?? manifest.email.domain.split(".").slice(-2).join("."),
  };
  return { manifest, files, input, warnings, left };
}

/** Where the packaged bundle is written for a person to look at: beside the product, in .studio (never part of the product's own files). */
export function writeBundle(dir: string, p: Packaged): string {
  const out = path.join(dir, ".studio", "bundle");
  fs.rmSync(out, { recursive: true, force: true });
  for (const [name, v] of Object.entries(p.files)) {
    const to = path.join(out, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, typeof v === "string" ? v : `/* made when the plan is promoted, from ${"$ref" in v ? "the result of an earlier step (" + v.$ref + ")" : "a stored public value (" + v.$vault + ")"} */\n`);
  }
  return out;
}
