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

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "..", "..", "assets", "ui", "bank");
const MAX_BYTES = 2200;
const SURFACES = new Set(["web", "tablet", "mobile", "responsive"]);
const MODELS = new Set(["saas", "licensed_tool", "general"]);

const patterns = [...NAV, ...HERO, ...PROOF, ...FEATURES, ...PRICING, ...CLOSING, ...WORKBENCH, ...PRODUCT, ...SPECIAL, ...EXTRA];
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
}
const { palettes, problems: palProblems } = buildPalettes();
problems.push(...palProblems);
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
  JSON.stringify({ version: 1, kit: "shells/_kit.css", groups: G, slots, count: patterns.length, patterns: patterns.map(({ html, css, ...card }) => card) }, null, 1) + "\n"
);
fs.writeFileSync(path.join(out, "palettes.json"), JSON.stringify({ version: 1, palettes }, null, 1) + "\n");
console.log(`${patterns.length} patterns, ${palettes.length} palettes written to assets/ui/bank`);
console.log("slots:", JSON.stringify(slots));
const sizes = patterns.map((p) => p.bytes).sort((a, b) => a - b);
console.log(`skeleton bytes: min ${sizes[0]}, median ${sizes[sizes.length >> 1]}, max ${sizes.at(-1)}; over 1500: ${sizes.filter((x) => x > 1500).length}`);
