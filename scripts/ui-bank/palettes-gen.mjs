// Derives the palette bank. Each palette is described by OKLCH relationships (canvas lightness, surface step, hairline contrast, one accent) taken
// from the common relationships in assets/ui/bank/measurements.json; hues are chosen so that no palette reproduces any product's colours.
import { oklch, contrast } from "./measure-brand.mjs";

export function toHex({ l, c, h }) {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return "#" + lin.map((v) => { const x = Math.min(1, Math.max(0, v)); const g = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055; return Math.round(g * 255).toString(16).padStart(2, "0"); }).join("");
}
const hex = (l, c, h) => toHex({ l, c, h });
const lineAt = (bg, target, c, h, dark) => {
  let best = null;
  const base = oklch(bg).l;
  for (let i = 0; i <= 1000; i++) {
    const l = i / 1000;
    if (dark ? l <= base : l >= base) continue;
    const x = hex(l, c, h), r = contrast(x, bg);
    if (best === null || Math.abs(r - target) < Math.abs(best.r - target)) best = { x, r };
  }
  return best.x;
};
// the accent's lightness is moved, in small steps, until it meets the contrast rules for its use
function tuneAccent(spec, bg, dark) {
  let [l, c, h] = spec;
  for (let i = 0; i < 80; i++) {
    const x = hex(l, c, h);
    const onWhite = contrast(x, "#ffffff"), onBlack = contrast(x, "#0a0a0a");
    const on = onWhite >= 4.5 ? "#ffffff" : onBlack >= 4.5 ? "#0a0a0a" : null;
    const vsBg = contrast(x, bg);
    if (on && (spec.fill || vsBg >= 3)) return { accent: x, onAccent: on };
    l += dark ? 0.01 : -0.01;
    if (l < 0.05 || l > 0.98) break;
  }
  const x = hex(l, c, h);
  return { accent: x, onAccent: contrast(x, "#ffffff") >= contrast(x, "#0a0a0a") ? "#ffffff" : "#0a0a0a" };
}

const T = (w, tr, lh, ratio) => ({ displayWeight: w, displayTracking: tr, displayLineHeight: lh, scaleRatio: ratio });
// id, name, mode, canvas, surface, text, muted, accent (+fill), hairline, fit (product groups), mood, typeKinds, accentUse, type
const SPECS = [
  ["graphite-violet", "Graphite violet", "dark", [0.15, 0.01, 285], [0.19, 0.012, 285], [0.965, 0.004, 285], [0.74, 0.012, 285], [0.66, 0.17, 305], 1.38, ["dev", "saas", "data"], "technical, focused, modern", ["sans", "mono"], "the one chromatic colour: primary action, selected state, focus ring", T(600, "-0.04em", 1.02, 5)],
  ["carbon-signal", "Carbon signal", "dark", [0.13, 0.003, 260], [0.165, 0.004, 260], [0.96, 0.002, 260], [0.72, 0.006, 260], [0.75, 0.17, 55], 1.33, ["dev", "data", "game"], "austere, precise, quick, serious", ["sans", "mono"], "monochrome UI; the orange signal only for status, links and one action per screen", T(600, "-0.03em", 1.05, 4)],
  ["midnight-cyan", "Midnight cyan", "dark", [0.15, 0.025, 255], [0.19, 0.03, 255], [0.96, 0.008, 240], [0.74, 0.03, 245], [0.78, 0.13, 205], 1.4, ["data", "fin", "dev"], "calm, analytical, night-shift", ["sans", "mono"], "data highlights, selected rows, primary action", T(600, "-0.03em", 1.05, 4.5)],
  ["ink-magenta", "Ink magenta", "dark", [0.14, 0.02, 330], [0.18, 0.025, 330], [0.96, 0.006, 330], [0.73, 0.02, 330], [0.68, 0.22, 350], 1.4, ["creative", "game", "social", "media"], "expressive, nocturnal, bold, premium", ["sans"], "the single loud colour: headline marks, buttons, active tab", T(700, "-0.035em", 1.0, 5)],
  ["charcoal-lime", "Charcoal and lime", "dark", [0.17, 0.004, 120], [0.21, 0.006, 120], [0.96, 0.006, 110], [0.74, 0.01, 110], [0.88, 0.2, 125], 1.36, ["game", "creative", "dev"], "sharp, energetic, utilitarian, bold", ["sans", "mono"], "fills with dark text on them (buttons, chips, highlights); never thin text", T(700, "-0.03em", 1.02, 4)],
  ["indigo-night", "Indigo night", "dark", [0.14, 0.03, 272], [0.18, 0.035, 272], [0.96, 0.008, 260], [0.73, 0.03, 265], [0.62, 0.2, 262], 1.38, ["saas", "fin", "learn"], "deep, electric, focused, modern", ["sans"], "controls, links and highlights in one electric blue", T(600, "-0.025em", 1.06, 4)],
  ["ember-red", "Ember red", "dark", [0.145, 0.008, 25], [0.185, 0.01, 25], [0.96, 0.004, 40], [0.73, 0.012, 40], [0.64, 0.2, 25], 1.36, ["media", "game", "commerce"], "urgent, cinematic, warm-dark, bold, premium", ["sans"], "one hot accent for actions and live states", T(700, "-0.03em", 1.02, 4.5)],
  ["cool-azure", "Cool azure", "light", [0.985, 0.006, 250], [1, 0, 0], [0.24, 0.04, 255], [0.5, 0.03, 255], [0.54, 0.17, 235], 1.24, ["saas", "fin", "dev", "learn"], "trustworthy, light, precise, serious, clean, clear", ["sans"], "buttons, links, selected tab underline; text is deep blue-black, never pure black", T(300, "-0.025em", 1.1, 3.7)],
  ["chalk-lime", "Chalk and lime", "light", [0.99, 0.002, 110], [0.965, 0.004, 110], [0.17, 0.01, 100], [0.5, 0.012, 100], Object.assign([0.9, 0.2, 122], { fill: true }), 1.45, ["fin", "saas", "commerce", "creative"], "loud, modern, plain, playful, energetic", ["sans"], "fills only (buttons, highlights, chips) with near-black text on them; never thin text or lines", T(400, "-0.02em", 1.05, 4)],
  ["rose-day", "Rose day", "light", [1, 0, 0], [0.975, 0.004, 15], [0.24, 0.012, 15], [0.52, 0.015, 15], [0.58, 0.215, 8], 1.3, ["life", "social", "commerce", "learn"], "friendly, consumer, rounded, playful, warm, soft, approachable", ["sans"], "primary action and selected state; large rounded media and 16px body text", T(700, "-0.015em", 1.1, 4)],
  ["paper-ultramarine", "Paper and ultramarine", "light", [0.99, 0.002, 270], [0.97, 0.004, 270], [0.2, 0.03, 270], [0.5, 0.02, 270], [0.45, 0.2, 268], 1.3, ["saas", "learn", "media", "fin"], "editorial-tech, confident, ink-like, serious, premium", ["sans", "serif"], "links, primary button, one large coloured heading per page", T(500, "-0.03em", 1.05, 4)],
  ["mono-ink", "Mono ink", "light", [0.99, 0, 0], [0.97, 0, 0], [0.16, 0, 0], [0.5, 0, 0], [0.2, 0.004, 260], 1.28, ["dev", "saas", "creative", "data"], "minimal, severe, print-like, premium, calm, clean", ["sans", "mono"], "the accent is the text colour: filled black buttons, no hue at all", T(600, "-0.04em", 1.02, 3.5)],
  ["sun-and-navy", "Sun and navy", "light", [0.99, 0.003, 90], [0.97, 0.006, 80], [0.2, 0.05, 260], [0.5, 0.035, 260], [0.68, 0.18, 55], 1.32, ["commerce", "learn", "life"], "optimistic, clear, approachable, friendly, trustworthy", ["sans"], "orange for the main action only; navy for everything readable", T(700, "-0.02em", 1.08, 4)],
  ["lilac-mist", "Lilac mist", "light", [0.985, 0.008, 300], [0.965, 0.014, 300], [0.22, 0.04, 295], [0.52, 0.04, 295], [0.52, 0.2, 295], 1.28, ["creative", "social", "life", "saas"], "soft, creative, contemporary, playful, gentle, premium", ["sans"], "controls and highlights; surfaces carry the tint, text stays dark", T(600, "-0.03em", 1.05, 4)],
  ["stone-cyan", "Stone and cyan", "light", [0.97, 0.004, 230], [0.99, 0.002, 230], [0.22, 0.02, 235], [0.5, 0.02, 235], [0.55, 0.12, 205], 1.3, ["data", "fin", "dev", "saas"], "neutral, technical, cool, calm, clean, precise, clear", ["sans", "mono"], "data series, links and the primary action", T(500, "-0.025em", 1.06, 4)],
];

const KIND_OF_GROUP = { saas: "software", dev: "software", data: "data", creative: "portfolio", commerce: "commerce", fin: "finance", game: "game", media: "media", learn: "learning", life: "local_service", social: "community" };
const fitKinds = (fit, id) => [...new Set([...fit.map((g) => KIND_OF_GROUP[g] ?? g), ...(EXTRA_FIT[id] ?? [])])];
// kinds the older groups did not name
const EXTRA_FIT = { "cool-azure": ["institution", "learning"], "paper-ultramarine": ["institution", "media"], "stone-cyan": ["institution", "data"], "mono-ink": ["portfolio"], "sun-and-navy": ["local_service", "commerce"], "rose-day": ["local_service"], "lilac-mist": ["local_service", "community"], "indigo-night": ["data"], "midnight-cyan": ["data"] };

export function buildPalettes() {
  const out = SPECS.map(([id, name, mode, canvas, surface, text, muted, accentSpec, hairline, fit, mood, typeKinds, accentUse, type]) => {
    const dark = mode === "dark";
    const bg = hex(...canvas);
    const sf = hex(...surface);
    const tx = hex(...text);
    const mu = hex(...muted);
    const border = lineAt(bg, hairline, canvas[1], canvas[2], dark);
    const { accent, onAccent } = tuneAccent(accentSpec, bg, dark);
    const cv = oklch(bg), av = oklch(accent);
    const checks = {
      inkOnCanvas: +contrast(tx, bg).toFixed(1),
      mutedOnCanvas: +contrast(mu, bg).toFixed(1),
      hairline: +contrast(border, bg).toFixed(2),
      accentOnCanvas: +contrast(accent, bg).toFixed(1),
      onAccentText: +contrast(onAccent, accent).toFixed(1),
    };
    const defaults = {
      creamGround: cv.l > 0.9 && cv.c > 0.012 && cv.h >= 60 && cv.h <= 105,
      forestGreen: av.h >= 125 && av.h <= 175 && av.l < 0.6 && av.c > 0.05,
    };
    return { id, name, mode, roles: { bg, surface: sf, text: tx, muted: mu, accent, border, onAccent }, fit: fitKinds(fit, id), mood, typeKinds, accentUse: accentSpec.fill ? accentUse : accentUse, fillOnlyAccent: !!accentSpec.fill, type, checks, defaults };
  });
  // every palette must be usable, and no two may be near-duplicates
  const problems = [];
  for (const p of out) {
    const c = p.checks;
    if (c.inkOnCanvas < 12) problems.push(`${p.id}: ink ${c.inkOnCanvas}:1`);
    if (c.mutedOnCanvas < 4.5) problems.push(`${p.id}: muted ${c.mutedOnCanvas}:1`);
    if (c.hairline < 1.2 || c.hairline > 1.55) problems.push(`${p.id}: hairline ${c.hairline}:1`);
    if (!p.fillOnlyAccent && c.accentOnCanvas < 3) problems.push(`${p.id}: accent on canvas ${c.accentOnCanvas}:1`);
    if (c.onAccentText < 4.5) problems.push(`${p.id}: text on accent ${c.onAccentText}:1`);
    if (p.defaults.creamGround || p.defaults.forestGreen) problems.push(`${p.id}: matches a default look ${JSON.stringify(p.defaults)}`);
  }
  const lab = (h) => { const o = oklch(h); return [o.l, o.c * Math.cos((o.h * Math.PI) / 180), o.c * Math.sin((o.h * Math.PI) / 180)]; };
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const a = out[i], b = out[j];
    const d = (x, y) => Math.hypot(...lab(x).map((v, k) => v - lab(y)[k]));
    if (a.mode === b.mode && d(a.roles.accent, b.roles.accent) < 0.08 && d(a.roles.bg, b.roles.bg) < 0.06) problems.push(`${a.id} and ${b.id} are near-duplicates`);
  }
  return { palettes: out, problems };
}

if (process.argv[1]?.endsWith("palettes-gen.mjs")) {
  const { palettes, problems } = buildPalettes();
  for (const p of palettes) console.log(`${p.id.padEnd(18)} ${p.mode.padEnd(5)} bg ${p.roles.bg} surf ${p.roles.surface} text ${p.roles.text} accent ${p.roles.accent} border ${p.roles.border} | ${JSON.stringify(p.checks)}`);
  console.log(problems.length ? "PROBLEMS:\n" + problems.join("\n") : `${palettes.length} palettes, no problems`);
}
