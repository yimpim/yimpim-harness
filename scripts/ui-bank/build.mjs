#!/usr/bin/env node
// Builds assets/ui/bank from the authored families and the derived palettes. Offline: nothing is fetched here (sweep.mjs does the measuring).
//   node scripts/ui-bank/build.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KIT_CSS, G } from "./families/common.mjs";
import { NAV } from "./families/nav.mjs";
import { HERO } from "./families/hero.mjs";
import { PROOF } from "./families/proof.mjs";
import { FEATURES } from "./families/features.mjs";
import { PRICING } from "./families/pricing.mjs";
import { CLOSING } from "./families/closing.mjs";
import { WORKBENCH } from "./families/workbench.mjs";
import { PRODUCT } from "./families/product.mjs";
import { SPECIAL } from "./families/special.mjs";
import { EXTRA } from "./families/extra.mjs";
import { buildPalettes } from "./palettes-gen.mjs";
import { KINDS, KIND_IDS, kindsOfProduct, kindsOfProducts } from "./kinds.mjs";
import { TRAITS } from "./traits.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "..", "..", "assets", "ui", "bank");
const MAX_BYTES = 2200;
const SURFACES = new Set(["web", "tablet", "mobile", "responsive"]);
const MODELS = new Set(["saas", "licensed_tool", "general"]);

const patterns = [...NAV, ...HERO, ...PROOF, ...FEATURES, ...PRICING, ...CLOSING, ...WORKBENCH, ...PRODUCT, ...SPECIAL, ...EXTRA];
const productRows = JSON.parse(fs.readFileSync(path.join(here, "..", "..", "assets", "ui", "products.json"), "utf8")).map((p) => p.id);
const products = new Set(JSON.parse(fs.readFileSync(path.join(here, "..", "..", "assets", "ui", "products.json"), "utf8")).map((p) => p.id));

// What a skeleton may never contain (the runtime loader applies the same rules again).
function sanitize(p) {
  const text = p.html + "\n" + p.css;
  const bad = [];
  if (/<script|<iframe|<object|<embed|<link|<style|<img|<video|<audio|<svg|<form[^>]*action/i.test(p.html)) bad.push("forbidden tag");
  if (/\son[a-z]+\s*=/i.test(p.html)) bad.push("event handler");
  if (/url\(|@import|expression\(|javascript:|https?:|data:|\/\/[a-z]/i.test(text)) bad.push("url or external reference");
  const bytes = Buffer.byteLength(p.html) + Buffer.byteLength(p.css);
  if (bytes > MAX_BYTES) bad.push(`too large (${bytes} > ${MAX_BYTES})`);
  if (!p.html.includes('class="') ) bad.push("no classes");
  return { bad, bytes };
}

const problems = [];
const seen = new Set();
for (const p of patterns) {
  if (seen.has(p.id)) problems.push(`duplicate id ${p.id}`);
  seen.add(p.id);
  if (!/^[a-z0-9-]+$/.test(p.id)) problems.push(`bad id ${p.id}`);
  if (!SURFACES.has(p.surface)) problems.push(`${p.id}: surface ${p.surface}`);
  for (const m of p.models) if (!MODELS.has(m)) problems.push(`${p.id}: model ${m}`);
  for (const x of p.products) if (!products.has(x)) problems.push(`${p.id}: unknown product ${x}`);
  if (p.products.length === 0) problems.push(`${p.id}: no products`);
  if (p.recipe.length < 60 || p.recipe.length > 560) problems.push(`${p.id}: recipe length ${p.recipe.length}`);
  const s = sanitize(p);
  for (const b of s.bad) problems.push(`${p.id}: ${b}`);
  p.bytes = s.bytes;
  p.kinds = kindsOfProducts(p.products);
  if (p.kinds.length === 0) problems.push(`${p.id}: no kind`);
}
// Kinds that the product rows a pattern was authored for do not name, set by hand where a pattern plainly suits them.
const EXTRA_KINDS = {
  institution: ["nav-sticky-hairline", "nav-centered-logo-split", "nav-underline-tabs", "hero-centered-column-shot-below", "hero-headline-and-stat-row", "hero-editorial-type", "proof-stat-strip-hairline", "proof-logo-grid-hairline", "proof-three-quote-cards", "features-2x2-hairline", "features-icon-text-rows", "features-checklist-columns", "features-steps-three", "cta-centered-band", "cta-split-with-form", "faq-accordion-hairline", "faq-two-column-static", "faq-searchable-list", "faq-contact-card-beside", "footer-divided-columns", "footer-sitemap-dense", "footer-brand-left-links-right", "form-contact-split", "form-stepper-multistep", "content-article-reading", "content-comparison-two-product", "content-onboarding-checklist", "table-list-detail", "dashboard-kpi-hairline-tiles", "dashboard-status-board", "overlay-modal-dialog", "drawer-accordion-nav"],
  game: ["dashboard-heat-strip-calendar", "drawer-action-sheet-list", "shell-mobile-large-title-fab", "features-horizontal-scroll-cards", "form-auth-card-centered", "dashboard-leaderboard-list"],
};
for (const [kind, ids] of Object.entries(EXTRA_KINDS)) for (const id of ids) {
  const p = patterns.find((x) => x.id === id);
  if (!p) problems.push(`extra kind ${kind}: no pattern ${id}`);
  else if (!p.kinds.includes(kind)) p.kinds = [...p.kinds, kind];
}
const perKind = Object.fromEntries(KIND_IDS.map((k) => [k, patterns.filter((p) => p.kinds.includes(k)).length]));
for (const [k, n] of Object.entries(perKind)) if (n < 6) problems.push(`kind ${k} has only ${n} patterns`);
for (const row of productRows) if (!kindsOfProduct(row).length) problems.push(`product ${row} has no kind`);
const { palettes, problems: palProblems } = buildPalettes();
problems.push(...palProblems);
// every trait must point at things that exist: kinds, pattern tags and palette mood words
{
  const tagSet = new Set(patterns.flatMap((p) => p.tags));
  const moodSet = new Set(palettes.flatMap((p) => p.mood.toLowerCase().split(/[^a-z]+/).filter(Boolean)));
  for (const t of TRAITS) {
    for (const k of Object.keys(t.kinds)) if (!KIND_IDS.includes(k)) problems.push(`trait ${t.id}: unknown kind ${k}`);
    for (const g of t.tags) if (!tagSet.has(g)) problems.push(`trait ${t.id}: no pattern has the tag ${g}`);
    for (const m of t.moods) for (const w of m.toLowerCase().split(/[^a-z]+/).filter(Boolean)) if (!moodSet.has(w)) problems.push(`trait ${t.id}: no palette has the mood word ${w}`);
    if (t.mode && t.mode !== "dark" && t.mode !== "light") problems.push(`trait ${t.id}: mode ${t.mode}`);
  }
}
for (const k of KIND_IDS) {
  const n = palettes.filter((p) => p.fit.includes(k)).length;
  if (n < 2) problems.push(`kind ${k} has only ${n} palettes that fit it`);
}
if (problems.length) {
  console.error("Not written. Problems:\n" + problems.join("\n"));
  process.exit(1);
}

fs.rmSync(path.join(out, "shells"), { recursive: true, force: true });
fs.mkdirSync(path.join(out, "shells"), { recursive: true });
fs.writeFileSync(path.join(out, "shells", "_kit.css"), KIT_CSS);
for (const p of patterns) {
  fs.writeFileSync(path.join(out, "shells", `${p.id}.html`), p.html + "\n");
  fs.writeFileSync(path.join(out, "shells", `${p.id}.css`), p.css + "\n");
}
const slots = {};
for (const p of patterns) slots[p.slot] = (slots[p.slot] ?? 0) + 1;
fs.writeFileSync(
  path.join(out, "index.json"),
  JSON.stringify({ version: 1, kit: "shells/_kit.css", slots, kinds: perKind, count: patterns.length, patterns: patterns.map(({ html, css, products: _products, ...card }) => card) }, null, 1) + "\n"
);
fs.writeFileSync(
  path.join(out, "kinds.json"),
  JSON.stringify({ version: 1, kinds: KINDS.map((k) => ({ id: k.id, label: k.label, about: k.about, words: k.words.source })), products: Object.fromEntries(productRows.map((id) => [id, kindsOfProduct(id)])) }, null, 1) + "\n"
);
fs.writeFileSync(
  path.join(out, "traits.json"),
  JSON.stringify({ version: 1, traits: TRAITS.map((t) => ({ id: t.id, label: t.label, words: t.words.source, kinds: t.kinds, moods: t.moods, mode: t.mode, tags: t.tags })) }, null, 1) + "\n"
);
fs.writeFileSync(path.join(out, "palettes.json"), JSON.stringify({ version: 1, palettes }, null, 1) + "\n");
console.log(`${patterns.length} patterns, ${palettes.length} palettes written to assets/ui/bank`);
console.log("slots:", JSON.stringify(slots));
console.log("patterns per kind:", JSON.stringify(perKind));
const sizes = patterns.map((p) => p.bytes).sort((a, b) => a - b);
console.log(`skeleton bytes: min ${sizes[0]}, median ${sizes[sizes.length >> 1]}, max ${sizes.at(-1)}; over 1500: ${sizes.filter((x) => x > 1500).length}`);
