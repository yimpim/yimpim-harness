#!/usr/bin/env node
// Dev-time measurement sweep for the UI bank. It reads text files into memory (two hosts only, size-capped), measures structure with code, and writes
// only numbers: scripts/ui-bank/data/brands.json (an internal, untracked reference) and assets/ui/bank/measurements.json (aggregate counts that explain
// the ranges the pattern families use). Nothing it reads is executed or saved.
//
// What to read is listed in scripts/ui-bank/sources.local.json, which is not tracked:
//   { "specs": { "owner": "o", "repo": "r", "pathPattern": "^dir/[^/]+/FILE\\.md$", "nameSegment": 1 },
//     "components": [ { "owner": "o", "repo": "r", "pattern": "regex on the path", "cap": 90, "subtree": "optional/sub/path" } ] }
//   node scripts/ui-bank/sweep.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { get, raw, tree } from "./lib.mjs";
import { measure } from "./measure-brand.mjs";
import { measureCode } from "./measure-code.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const configFile = path.join(here, "sources.local.json");
if (!fs.existsSync(configFile)) {
  console.error("Nothing to measure: create scripts/ui-bank/sources.local.json (see the top of this file). It is not tracked.");
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configFile, "utf8"));

const pool = async (items, n, fn) => {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    for (;;) {
      const k = i++;
      if (k >= items.length) return;
      try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: String(e.message ?? e) }; }
    }
  }));
  return out;
};
const hist = (xs, step) => {
  const m = {};
  for (const x of xs) if (Number.isFinite(x)) { const k = (Math.round(x / step) * step).toFixed(2); m[k] = (m[k] ?? 0) + 1; }
  return m;
};
const median = (xs) => { const a = xs.filter(Number.isFinite).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
const pick = (xs, f) => xs.map(f).filter((v) => v != null);

// ---- 1. design specifications
const sp = config.specs;
const found = (await tree(sp.owner, sp.repo)).entries.filter((e) => new RegExp(sp.pathPattern).test(e.path));
const brands = (await pool(found, 6, async (e) => measure(e.path.split("/")[sp.nameSegment ?? 1], await raw(sp.owner, sp.repo, "HEAD", e.path, { max: 140000 })))).filter((b) => b && !b.error && b.canvas && b.accent);
fs.mkdirSync(path.join(here, "data"), { recursive: true });
fs.writeFileSync(path.join(here, "data", "brands.json"), JSON.stringify(brands, null, 1));
const dark = brands.filter((b) => b.mode === "dark");

// ---- 2. component source, as text
const tokens = { radius: {}, blur: {}, hairline: {}, gridCols: {}, breakpoints: {}, text: {}, widths: {} };
const bump = (m, k) => (m[k] = (m[k] ?? 0) + 1);
let files = 0;
for (const c of config.components ?? []) {
  let entries;
  if (c.subtree) {
    const j = JSON.parse(await get(`https://api.github.com/repos/${c.owner}/${c.repo}/git/trees/HEAD:${c.subtree}?recursive=1`, { max: 20_000_000 }));
    entries = j.tree.filter((e) => e.type === "blob" && new RegExp(c.pattern).test(e.path));
  } else entries = (await tree(c.owner, c.repo)).entries.filter((e) => new RegExp(c.pattern).test(e.path));
  entries = entries.filter((e) => e.size > 600 && e.size < 30000).slice(0, c.cap ?? 80);
  const base = c.subtree ? c.subtree + "/" : "";
  const res = await pool(entries, 6, async (e) => measureCode(await raw(c.owner, c.repo, "HEAD", base + e.path, { max: 40000 })));
  for (const m of res) {
    if (!m || m.error) continue;
    files++;
    for (const t of m.radius) bump(tokens.radius, t.replace(/ ×\d+$/, ""));
    for (const t of m.glass) bump(tokens.blur, t.replace(/ ×\d+$/, ""));
    for (const t of m.borders) bump(tokens.hairline, t.replace(/ ×\d+$/, ""));
    for (const t of m.grid) bump(tokens.gridCols, t.replace(/ ×\d+$/, ""));
    for (const t of m.breakpoints) bump(tokens.breakpoints, t);
    for (const t of m.typography) bump(tokens.text, t.replace(/ ×\d+$/, ""));
    for (const t of m.widths) bump(tokens.widths, t.replace(/ ×\d+$/, ""));
  }
}
const top = (m, n = 14) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));

const out = {
  version: 1,
  measuredAt: new Date().toISOString().slice(0, 10),
  note: "Aggregate numbers: counts and medians describing common layout and colour relationships.",
  specs: {
    measured: brands.length,
    dark: dark.length,
    light: brands.length - dark.length,
    hairlineContrastMedian: median(pick(brands, (b) => b.hairlineContrast)),
    inkContrastMedian: median(pick(brands, (b) => b.inkContrast)),
    darkCanvasLightness: hist(pick(dark, (b) => b.canvasL), 0.02),
    accentChromaMedian: median(pick(brands, (b) => b.accentC)),
    accentHueHistogram: hist(pick(brands, (b) => b.accentH), 30),
    displayTrackingPx: hist(pick(brands, (b) => b.displayLetterSpacing), 0.5),
    displayWeightHistogram: hist(pick(brands, (b) => b.displayWeight), 100),
    displayToBodyRatioMedian: median(pick(brands, (b) => b.scaleRatio)),
    displayFaceKinds: Object.fromEntries(["sans", "serif", "mono"].map((k) => [k, brands.filter((b) => b.displayKind === k).length])),
  },
  components: { files, radius: top(tokens.radius), glass: top(tokens.blur, 8), hairline: top(tokens.hairline), gridColumns: top(tokens.gridCols), breakpoints: top(tokens.breakpoints, 8), type: top(tokens.text), widths: top(tokens.widths) },
};
fs.mkdirSync(path.join(here, "..", "..", "assets", "ui", "bank"), { recursive: true });
fs.writeFileSync(path.join(here, "..", "..", "assets", "ui", "bank", "measurements.json"), JSON.stringify(out, null, 1) + "\n");
console.log(JSON.stringify({ specs: out.specs, componentFiles: files }, null, 1));
