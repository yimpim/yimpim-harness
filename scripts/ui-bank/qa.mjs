#!/usr/bin/env node
// Renders every shipped pattern in a real browser and reports layout failures, so a pattern that breaks at a size is found before it is used.
//   node scripts/ui-bank/qa.mjs [--sheets <dir>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const bank = path.join(here, "..", "..", "assets", "ui", "bank");
const index = JSON.parse(fs.readFileSync(path.join(bank, "index.json"), "utf8"));
const { palettes } = JSON.parse(fs.readFileSync(path.join(bank, "palettes.json"), "utf8"));
const kit = fs.readFileSync(path.join(bank, "shells", "_kit.css"), "utf8");
const read = (id, ext) => fs.readFileSync(path.join(bank, "shells", `${id}.${ext}`), "utf8");
const pal = (id) => palettes.find((p) => p.id === id);
const tokens = (p) => `:root{--bg:${p.roles.bg};--surface:${p.roles.surface};--text:${p.roles.text};--muted:${p.roles.muted};--accent:${p.roles.accent};--border:${p.roles.border};--on-accent:${p.roles.onAccent}}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui}a{text-decoration:none;color:inherit}`;
const doc = (id, p) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><style>${tokens(p)}${kit}${read(id, "css")}</style>${read(id, "html")}`;
const widthsFor = (s) => (s === "mobile" ? [390, 360] : s === "tablet" ? [820, 1024] : [1280, 390]);

const arg = process.argv.indexOf("--sheets");
const sheetDir = arg > 0 ? process.argv[arg + 1] : null;
const browser = await chromium.launch();
const fails = [];
let checked = 0;
for (const card of index.patterns) {
  for (const p of [pal("cool-azure"), pal("graphite-violet")]) {
    for (const w of widthsFor(card.surface)) {
      const page = await browser.newPage({ viewport: { width: w, height: 800 } });
      const errors = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.setContent(doc(card.id, p), { waitUntil: "load" });
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, h: document.body.scrollHeight, text: document.body.innerText.trim().length, lines: [...document.querySelectorAll('.k-h1')].map((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))) }));
      checked++;
      if (m.sw > m.iw + 1) fails.push(`${card.id} @${w} ${p.id}: page is ${m.sw}px wide in a ${m.iw}px window`);
      if (card.id === "hero-left-oversized-split" && w >= 1200 && m.lines[0] > 2) fails.push(`${card.id} @${w}: the headline wraps onto ${m.lines[0]} lines (it must stay on two)`);
      if (m.h < 24 && !read(card.id, "css").includes("position:fixed")) fails.push(`${card.id} @${w}: renders ${m.h}px tall`);
      if (card.slot !== "proof" && m.text === 0 && !/marquee/.test(card.id)) fails.push(`${card.id} @${w}: no visible text`);
      if (errors.length) fails.push(`${card.id} @${w}: console ${errors[0].slice(0, 100)}`);
      await page.close();
    }
  }
}
if (sheetDir) {
  fs.mkdirSync(sheetDir, { recursive: true });
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const groups = [...new Set(index.patterns.map((c) => c.slot))];
  const per = 12;
  const list = index.patterns;
  for (let i = 0; i < list.length; i += per) {
    const part = list.slice(i, i + per);
    const cells = part.map((c, k) => {
      const p = pal(k % 2 ? "graphite-violet" : "cool-azure");
      const w = c.surface === "mobile" ? 390 : 1100;
      const h = c.surface === "mobile" ? 520 : 420;
      const s = c.surface === "mobile" ? 0.7 : 0.42;
      return `<figure style="margin:0"><figcaption style="font:600 11px system-ui;color:#444;margin-bottom:3px">${c.id}</figcaption><div style="width:${w * s}px;height:${h * s}px;overflow:hidden;border:1px solid #bbb;border-radius:5px"><iframe style="width:${w}px;height:${h}px;border:0;transform:scale(${s});transform-origin:0 0" srcdoc="${esc(doc(c.id, p))}"></iframe></div></figure>`;
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.setContent(`<body style="margin:0;padding:12px;background:#e8e8ec"><div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start">${cells.join("")}</div>`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(sheetDir, `sheet-${String(i / per + 1).padStart(2, "0")}.png`), fullPage: true });
    await page.close();
  }
  void groups;
}
await browser.close();
console.log(`${checked} renders (${index.patterns.length} patterns x 2 palettes x 2 sizes)`);
console.log(fails.length ? `FAILURES (${fails.length}):\n` + fails.join("\n") : "no layout failures");
process.exit(fails.length ? 1 : 0);
