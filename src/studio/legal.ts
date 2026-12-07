/**
 * The legal pages: /terms, /privacy and /refund, assembled in plain Node from the Markdown clauses in templates/legal/ and the person's business profile. No model is involved
 * and the profile is never sent anywhere: the same inputs always give the same pages, so the plan hash is stable. Which processor and region clauses are included is decided
 * by what studio.json declares. The lint checks that the pages exist, that no {{placeholder}} is left, and that the product's page links to all three from its footer.
 * The clauses are plain-language starting points, not legal advice: read them before you sell.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COUNTRY_NAME, type Profile } from "./profile.js";

export const DATA_KINDS = ["email", "license_key", "ip_address", "usage_analytics", "none_local_only"] as const;
export const PROCESSORS = ["paddle", "cloudflare", "neon", "resend", "sentry"] as const;
export const REGIONS = ["CA", "US", "EU"] as const;
export type DataKind = (typeof DATA_KINDS)[number];
export type ProcessorId = (typeof PROCESSORS)[number];
export type Region = (typeof REGIONS)[number];

/** What studio.json declares for the legal pages. None of it is personal. */
export interface LegalDeclaration {
  productName: string;
  priceUsd: number;
  refund_days?: number;
  data_collected?: DataKind[];
  processors?: ProcessorId[];
  regions?: Region[];
  legal_effective_date?: string;
}

export const DEFAULT_REFUND_DAYS = 14;
export const DEFAULT_PROCESSORS: ProcessorId[] = ["paddle", "cloudflare", "resend"];
export const DEFAULT_DATA: DataKind[] = ["email", "license_key"];
export const LEGAL_PAGES = [
  { path: "/terms", file: "terms.html", title: "Terms of Service", template: "terms.md" },
  { path: "/privacy", file: "privacy.html", title: "Privacy Policy", template: "privacy.md" },
  { path: "/refund", file: "refund.html", title: "Refund Policy", template: "refund.md" },
] as const;
export const LEGAL_CSS_FILE = "legal.css";

const REGION_FILE: Record<Region, string> = { CA: "canada-pipeda-casl.md", US: "us-ccpa.md", EU: "eu-gdpr.md" };
const DATA_TEXT: Record<DataKind, string> = {
  email: "- Your email address, given at checkout. Our payment partner passes it to us so we can send your licence key and answer your messages.",
  license_key: "- Your licence key and the order it belongs to, kept so we can check that the key is valid.",
  ip_address: "- Your IP address and request details, which our hosting provider processes to deliver the service and prevent abuse.",
  usage_analytics: "- Basic usage counts (which pages and features are used), without your name or your files, to understand how the Product is used.",
  none_local_only: "- The Product itself collects no personal information: the files you open stay in your browser and are never uploaded to us. The only personal information we receive is what is needed to sell and deliver your licence, as described below.",
};

/** Where the clause library is: templates/legal beside src (or dist) in the package. */
export function legalDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "legal");
}

const read = (rel: string): string => fs.readFileSync(path.join(legalDir(), rel), "utf8").replace(/\r\n/g, "\n").trim();

/** The problems with the declarations, by field. */
export function declarationProblems(d: Partial<LegalDeclaration>): string[] {
  const bad: string[] = [];
  const oneOf = <T extends string>(name: string, v: unknown, allowed: readonly T[]): void => {
    if (v === undefined) return;
    if (!Array.isArray(v) || v.length === 0 || v.some((x) => !allowed.includes(x as T))) bad.push(`${name} must be a list made of: ${allowed.join(", ")}`);
  };
  if (d.refund_days !== undefined && (!Number.isInteger(d.refund_days) || d.refund_days < 1 || d.refund_days > 365)) bad.push("refund_days must be a whole number from 1 to 365");
  oneOf("data_collected", d.data_collected, DATA_KINDS);
  oneOf("processors", d.processors, PROCESSORS);
  oneOf("regions", d.regions, REGIONS);
  if (Array.isArray(d.data_collected) && d.data_collected.includes("none_local_only") && d.data_collected.length > 1) bad.push("data_collected: none_local_only cannot be combined with other entries");
  if (Array.isArray(d.processors) && !d.processors.includes("paddle")) bad.push("processors must include paddle: it is the merchant of record for every sale");
  if (d.legal_effective_date !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(d.legal_effective_date) || Number.isNaN(Date.parse(d.legal_effective_date)))) bad.push("legal_effective_date must be a date like 2026-12-06");
  return bad;
}

const plain = (s: string): string => s.replace(/[<>[\]`*{}\\\r\n]/g, "").trim();
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const bullets = (items: string[]): string => items.join("\n");

/** Fills {{TOKEN}} in a template. Unknown tokens stay, so the lint can name them. */
export function fillTokens(text: string, tokens: Record<string, string>): string {
  return text.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (all, k: string) => (k in tokens ? tokens[k]! : all));
}

/** The values for one product: personal ones come from the profile, the rest from studio.json. */
export function legalTokens(d: LegalDeclaration, p: Profile): Record<string, string> {
  const processors = d.processors ?? DEFAULT_PROCESSORS;
  const regions = d.regions ?? [p.country];
  const tokens: Record<string, string> = {
    LEGAL_NAME: p.legal_name,
    BUSINESS_TYPE: p.business_type,
    MAILING_ADDRESS: p.mailing_address,
    CITY_REGION_POSTAL: p.city_region_postal,
    COUNTRY_NAME: COUNTRY_NAME[p.country],
    GOVERNING_LAW: p.governing_law,
    SUPPORT_EMAIL: p.support_email,
    PRIVACY_EMAIL: p.privacy_email,
    PRODUCT_NAME: plain(d.productName),
    PRICE_USD: Number.isInteger(d.priceUsd) ? String(d.priceUsd) : d.priceUsd.toFixed(2),
    REFUND_DAYS: String(d.refund_days ?? DEFAULT_REFUND_DAYS),
    EFFECTIVE_DATE: d.legal_effective_date ?? "{{EFFECTIVE_DATE}}",
  };
  tokens.DATA_COLLECTED = bullets((d.data_collected ?? DEFAULT_DATA).map((k) => DATA_TEXT[k]));
  tokens.PROCESSORS = bullets(PROCESSORS.filter((x) => processors.includes(x)).map((x) => fillTokens(read(`processors/${x}.md`), tokens)));
  tokens.REGIONAL = REGIONS.filter((r) => regions.includes(r)).map((r) => fillTokens(read(`regions/${REGION_FILE[r]}`), tokens)).join("\n\n");
  return tokens;
}

/** Inline Markdown to HTML. Only **bold**, [text](/path or https://...), bare https links and email addresses are understood; everything else is text and is escaped. */
function inline(text: string): string {
  let out = "";
  let last = 0;
  const re = /\[([^\]]+)\]\(((?:\/|https:\/\/)[^)\s]*)\)|\*\*([^*]+)\*\*|(https:\/\/[^\s<>)]*[^\s<>).,;])|([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)*[.][A-Za-z]{2,})/g;
  for (const m of text.matchAll(re)) {
    out += esc(text.slice(last, m.index));
    if (m[2] !== undefined) out += `<a href="${esc(m[2])}">${esc(m[1]!)}</a>`;
    else if (m[3] !== undefined) out += `<strong>${esc(m[3])}</strong>`;
    else if (m[4] !== undefined) out += `<a href="${esc(m[4])}" rel="noopener">${esc(m[4])}</a>`;
    else out += `<a href="mailto:${esc(m[5]!)}">${esc(m[5]!)}</a>`;
    last = m.index! + m[0].length;
  }
  return out + esc(text.slice(last));
}

/** Markdown (headings, paragraphs, bullet lists) to HTML. */
export function markdownToHtml(md: string): string {
  const out: string[] = [];
  for (const block of md.replace(/\r\n/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    if (!lines.length) continue;
    const h = /^(#{1,3})\s+(.*)$/.exec(lines[0]!);
    if (h && lines.length === 1) out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`);
    else if (lines.every((l) => /^-\s+/.test(l))) out.push(`<ul>\n${lines.map((l) => `<li>${inline(l.replace(/^-\s+/, ""))}</li>`).join("\n")}\n</ul>`);
    else out.push(`<p>${lines.map(inline).join(" ")}</p>`);
  }
  return out.join("\n");
}

export const LEGAL_CSS = `body{margin:0;font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2330;background:#fff}
.legal{max-width:46rem;margin:0 auto;padding:2.5rem 1.25rem 1rem}
.legal h1{font-size:1.9rem;line-height:1.2;margin:0 0 .5rem}
.legal h2{font-size:1.2rem;margin:2rem 0 .5rem}
.legal ul{padding-left:1.25rem}
.legal a,.legal-nav a,.yp-legal a{color:inherit}
.legal-nav,.yp-legal{display:flex;flex-wrap:wrap;gap:.5rem 1.25rem;justify-content:center;max-width:46rem;margin:0 auto;padding:1.5rem 1.25rem 2.5rem;font-size:.9rem}
.yp-legal-footer{border-top:1px solid #d8dce4}
`;

const navLinks = (): string => ["/", ...LEGAL_PAGES.map((p) => p.path)].map((h, i) => `<a href="${h}">${i === 0 ? "Home" : LEGAL_PAGES[i - 1]!.title}</a>`).join("\n");

/** The three pages and their stylesheet, as files for the bundle. */
export function renderLegal(d: LegalDeclaration, p: Profile): Record<string, string> {
  const tokens = legalTokens(d, p);
  const files: Record<string, string> = { [LEGAL_CSS_FILE]: LEGAL_CSS };
  for (const page of LEGAL_PAGES) {
    const body = markdownToHtml(fillTokens(read(page.template), tokens));
    files[page.file] = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(page.title)} - ${esc(plain(d.productName))}</title>\n<link rel="stylesheet" href="/${LEGAL_CSS_FILE}">\n</head>\n<body>\n<main class="legal">\n${body}\n</main>\n<footer class="legal-nav">\n${navLinks()}\n</footer>\n</body>\n</html>\n`;
  }
  return files;
}

const linksTo = (html: string, p: string): boolean => new RegExp(`href\\s*=\\s*["'](?:[.]?/)?${p.slice(1)}(?:[.]html?)?/?["']`, "i").test(html);
const lastFooter = (html: string): { from: number; to: number; inner: string } | null => {
  let found: { from: number; to: number; inner: string } | null = null;
  for (const m of html.matchAll(/<footer\b[^>]*>([\s\S]*?)<\/footer>/gi)) found = { from: m.index!, to: m.index! + m[0].length, inner: m[1]! };
  return found;
};

/** Makes sure the product's page links to all three pages from its footer: adds the missing links to an existing footer, or a small footer when there is none. */
export function injectLegalLinks(html: string): string {
  const footer = lastFooter(html);
  const missing = LEGAL_PAGES.filter((p) => !linksTo(footer?.inner ?? "", p.path));
  let out = html;
  if (missing.length) {
    const nav = `<nav class="yp-legal" aria-label="Legal">\n${missing.map((p) => `<a href="${p.path}">${p.title}</a>`).join("\n")}\n</nav>\n`;
    if (footer) {
      const close = footer.to - "</footer>".length;
      out = out.slice(0, close) + nav + out.slice(close);
    } else {
      const body = /<\/body>/i.exec(out);
      if (!body) throw new Error("The entry page needs a </body> to put the legal links in.");
      out = out.slice(0, body.index) + `<footer class="yp-legal-footer">\n${nav}</footer>\n` + out.slice(body.index);
    }
  }
  if (!new RegExp(`href\\s*=\\s*["']/?${LEGAL_CSS_FILE.replace(".", "[.]")}["']`, "i").test(out)) {
    const head = /<\/head>/i.exec(out);
    if (!head) throw new Error("The entry page needs a </head> to put the legal stylesheet in.");
    out = out.slice(0, head.index) + `<link rel="stylesheet" href="/${LEGAL_CSS_FILE}">\n` + out.slice(head.index);
  }
  return out;
}

/** The lint over the finished bundle: every page present, nothing unresolved, every page linked from the entry page's footer. */
export function legalProblems(files: Record<string, string | object>, entry: string): string[] {
  const bad: string[] = [];
  for (const page of LEGAL_PAGES) {
    const text = files[page.file];
    if (typeof text !== "string") {
      bad.push(`${page.path} is missing: ${page.file} is not in the bundle.`);
      continue;
    }
    const left = [...new Set([...text.matchAll(/\{\{[^}]*\}\}/g)].map((m) => m[0]))];
    if (left.length) bad.push(`${page.file} still has unresolved placeholders: ${left.join(", ")}.`);
  }
  if (typeof files[LEGAL_CSS_FILE] !== "string") bad.push(`${LEGAL_CSS_FILE} is missing from the bundle.`);
  const page = files[entry];
  const footer = typeof page === "string" ? lastFooter(page) : null;
  for (const p of LEGAL_PAGES) if (!footer || !linksTo(footer.inner, p.path)) bad.push(`${entry}: the footer does not link to ${p.path}.`);
  return bad;
}
