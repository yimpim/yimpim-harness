import { raw } from "./lib.mjs";

// ---- tiny front-matter reader: indentation maps, "key: value", quoted strings. Nothing is executed or evaluated.
export function frontMatter(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const root = {};
  const stack = [{ indent: -1, obj: root }];
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    const kv = /^\s*([A-Za-z0-9_.\-/]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].obj;
    const val = kv[2].trim();
    if (val === "") {
      const child = {};
      parent[kv[1]] = child;
      stack.push({ indent, obj: child });
    } else parent[kv[1]] = val.replace(/^["']|["']$/g, "");
  }
  return root;
}

// ---- hex -> OKLCH (Björn Ottosson's matrices)
export function oklch(hex) {
  const h = String(hex).trim();
  if (!/^#[0-9a-f]{6}$/i.test(h)) return null;
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * c[0] + 0.5363325363 * c[1] + 0.0514459929 * c[2]);
  const m = Math.cbrt(0.2119034982 * c[0] + 0.6806995451 * c[1] + 0.1073969566 * c[2]);
  const s = Math.cbrt(0.0883024619 * c[0] + 0.2817188376 * c[1] + 0.6299787005 * c[2]);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const px = (v) => (v == null ? null : Number.parseFloat(String(v)));
const first = (o, keys) => keys.map((k) => o[k]).find((v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v));
const SERIF = /(serif|georgia|times|garamond|playfair|fraunces|lora|caslon|baskerville|newsreader|tiempos|canela|gt sectra|source serif)/i;
const MONO = /(mono|code|courier|consolas|jetbrains|fira code|berkeley)/i;
const famKind = (f) => (MONO.test(f) ? "mono" : SERIF.test(f) && !/sans/i.test(f) ? "serif" : "sans");

export function measure(brand, md) {
  const fm = frontMatter(md);
  const colors = fm.colors ?? {};
  const keys = Object.keys(colors);
  const canvas = first(colors, ["canvas", "background", "bg", "page", "surface-0", "base"]) ?? first(colors, keys.filter((k) => /canvas|background/.test(k)));
  const surfaces = keys.filter((k) => /^surface(-\d+)?$|^surface-|^card|^panel|^elevated/.test(k) && /^#/.test(colors[k])).map((k) => colors[k]);
  const hair = first(colors, keys.filter((k) => /hairline|border|divider|stroke|line/.test(k)));
  const ink = first(colors, ["ink", "text", "foreground", "on-canvas", "text-primary"]) ?? first(colors, keys.filter((k) => /^ink|^text/.test(k)));
  const muted = first(colors, keys.filter((k) => /muted|secondary|subtle/.test(k) && /ink|text|fg/.test(k)));
  const accent = first(colors, ["primary", "brand", "accent", "brand-primary"]) ?? first(colors, keys.filter((k) => /primary|brand|accent/.test(k)));
  const cl = canvas && oklch(canvas);
  const steps = cl ? surfaces.map((s) => oklch(s)).filter(Boolean).map((o) => +(o.l - cl.l).toFixed(3)) : [];
  const typ = fm.typography ?? {};
  const levels = Object.entries(typ).filter(([, v]) => v && typeof v === "object");
  const sizes = levels.map(([k, v]) => ({ k, size: px(v.fontSize), ls: px(v.letterSpacing), w: px(v.fontWeight), lh: px(v.lineHeight), fam: v.fontFamily })).filter((x) => x.size);
  const display = sizes.filter((x) => /display|hero|h1/.test(x.k)).sort((a, b) => b.size - a.size)[0] ?? sizes.sort((a, b) => b.size - a.size)[0];
  const body = sizes.find((x) => /^body(-md)?$|^body$/.test(x.k)) ?? sizes.find((x) => /body/.test(x.k));
  const fams = [...new Set(sizes.map((s) => s.fam).filter(Boolean))];
  const al = accent && oklch(accent);
  return {
    brand, mode: cl ? (cl.l < 0.45 ? "dark" : "light") : "?", canvas, canvasL: cl && +cl.l.toFixed(3), canvasChroma: cl && +cl.c.toFixed(3), canvasHue: cl && Math.round(cl.h),
    surfaceSteps: steps, hairline: hair, hairlineContrast: hair && canvas ? +contrast(hair, canvas).toFixed(2) : null,
    ink, inkContrast: ink && canvas ? +contrast(ink, canvas).toFixed(1) : null, muted, accent, accentL: al && +al.l.toFixed(2), accentC: al && +al.c.toFixed(3), accentH: al && Math.round(al.h),
    colorKeys: keys.length, displaySize: display?.size, displayLetterSpacing: display?.ls, displayWeight: display?.w, bodySize: body?.size,
    scaleRatio: display && body ? +(display.size / body.size).toFixed(1) : null, families: fams.slice(0, 3), displayKind: display?.fam ? famKind(display.fam) : null, bodyKind: body?.fam ? famKind(body.fam) : null,
  };
}

const brands = ["linear.app", "stripe", "vercel", "raycast", "ramp", "supabase", "airbnb", "spotify", "uber"];
if (process.argv[1]?.endsWith("measure-brand.mjs")) {
  const out = [];
  for (const b of brands) {
    try {
      const md = await raw("VoltAgent", "awesome-design-md", "HEAD", `design-md/${b}/DESIGN.md`, { max: 120000 });
      out.push(measure(b, md));
    } catch (e) {
      out.push({ brand: b, error: e.message });
    }
  }
  console.log(JSON.stringify(out, null, 1));
}
