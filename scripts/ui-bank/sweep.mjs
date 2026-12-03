#!/usr/bin/env node
// Dev-time measurement sweep for the UI bank. Reads public source files as TEXT into memory (two hosts only, size-capped), measures structure with
// code, and writes only numbers: scripts/ui-bank/data/brands.json (an internal reference, not shipped) and assets/ui/bank/measurements.json
// (aggregate counts that explain the ranges the pattern families use). Nothing from the sources is executed or saved.
//   node scripts/ui-bank/sweep.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { get, raw, tree } from "./lib.mjs";
import { measure } from "./measure-brand.mjs";
import { measureCode } from "./measure-code.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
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
const sha = async (o, r) => { const head = await get(`https://api.github.com/repos/${o}/${r}/commits/HEAD`, { max: 4000, accept: "application/vnd.github.sha", bytes: [0, 3999] }); const m = /(?:"sha"s*:s*")?([0-9a-f]{40})/.exec(head); if (!m) throw new Error("no sha for " + o + "/" + r); return m[1]; };
const hist = (xs, step) => {
  const m = {};
  for (const x of xs) if (Number.isFinite(x)) { const k = (Math.round(x / step) * step).toFixed(2); m[k] = (m[k] ?? 0) + 1; }
  return m;
};
const median = (xs) => { const a = xs.filter(Number.isFinite).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };

// ---- 1. flagship design specs
const specs = (await tree("VoltAgent", "awesome-design-md")).entries.filter((e) => /^design-md\/[^/]+\/DESIGN\.md$/.test(e.path));
const brands = (await pool(specs, 6, async (e) => measure(e.path.split("/")[1], await raw("VoltAgent", "awesome-design-md", "HEAD", e.path, { max: 140000 })))).filter((b) => b && !b.error && b.canvas && b.accent);
fs.writeFileSync(path.join(here, "data", "brands.json"), JSON.stringify(brands, null, 1));
const dark = brands.filter((b) => b.mode === "dark"), light = brands.filter((b) => b.mode === "light");
const pick = (xs, f) => xs.map(f).filter((v) => v != null);

// ---- 2. component source (Tailwind and CSS-in-JS), as text
const sources = [
  ["magicuidesign", "magicui", (p) => /^apps\/www\/(registry\/(magicui|example)|components)\/.*\.tsx$/.test(p), 90],
  ["twentyhq", "twenty", (p) => /^src\/sections\/.*\.tsx$/.test(p), 90, "packages/twenty-website"],
  ["dubinc", "dub", (p) => /^(apps\/web\/ui\/(layout|shared|analytics|links|customers|logs)|packages\/ui\/src)\/.*\.tsx$/.test(p) && !/icons?\//.test(p), 70],
];
const shas = { "VoltAgent/awesome-design-md": await sha("VoltAgent", "awesome-design-md") };
const tokens = { radius: {}, blur: {}, hairline: {}, gridCols: {}, breakpoints: {}, text: {}, widths: {} };
const bump = (m, k) => (m[k] = (m[k] ?? 0) + 1);
let files = 0;
for (const [o, r, keep, cap, sub] of sources) {
  shas[`${o}/${r}`] = await sha(o, r);
  let entries;
  if (sub) {
    const j = JSON.parse(await get(`https://api.github.com/repos/${o}/${r}/git/trees/HEAD:${sub}?recursive=1`, { max: 20_000_000 }));
    entries = j.tree.filter((e) => e.type === "blob" && keep(e.path));
  } else entries = (await tree(o, r)).entries.filter((e) => keep(e.path));
  entries = entries.filter((e) => e.size > 600 && e.size < 30000).slice(0, cap);
  const base = sub ? sub + "/" : "";
  const res = await pool(entries, 6, async (e) => measureCode(await raw(o, r, "HEAD", base + e.path, { max: 40000 })));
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
  note: "Numbers only. Counts and medians measured from public source text read in memory; nothing from the sources is stored.",
  sources: shas,
  specs: {
    measured: brands.length,
    dark: dark.length,
    light: light.length,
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
