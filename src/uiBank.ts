/**
 * The UI bank: section patterns and palettes that a build is given so that what it makes does not fall back on the same look every time.
 *
 * The data lives in assets/ui/bank (original recipes and skeletons, derived palettes; see NOTICE.md there). This module loads it with every
 * entry checked, picks a LOOK for a build with a seeded selector that rotates away from what was chosen recently, and writes that look into the
 * project as a pin (design-system/bank-pin.json) with reference files the builder can read. A model never chooses from the bank: code does, so the
 * same input gives the same look and consecutive builds differ. Nothing here makes a network call.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allPairings } from "./uiData.js";
import { hexToOklch } from "./colorlib.js";

export type Surface = "web" | "tablet" | "mobile" | "responsive";
export type BankModel = "saas" | "licensed_tool" | "general";
export const SURFACES: readonly Surface[] = ["web", "tablet", "mobile", "responsive"];
export const MODELS: readonly BankModel[] = ["saas", "licensed_tool", "general"];

export interface PatternCard {
  id: string;
  slot: string;
  name: string;
  recipe: string;
  evidence: string[];
  tags: string[];
  products: string[];
  surface: Surface;
  models: BankModel[];
  /** Uses an editorial serif, so it is only offered where the product's domain suits that. */
  serif: boolean;
  bytes: number;
}

export interface BankPalette {
  id: string;
  name: string;
  mode: "dark" | "light";
  roles: { bg: string; surface: string; text: string; muted: string; accent: string; border: string; onAccent: string };
  fit: string[];
  mood: string;
  typeKinds: string[];
  accentUse: string;
  fillOnlyAccent: boolean;
  type: { displayWeight: number; displayTracking: string; displayLineHeight: number; scaleRatio: number };
}

export interface Bank {
  dir: string;
  patterns: PatternCard[];
  palettes: BankPalette[];
  /** Product groups (saas, data, dev, ...) to the product ids in each, from the index. */
  groups: Record<string, string[]>;
  /** Entries that failed their checks and were left out, so a damaged bank is visible, not silent. */
  dropped: string[];
}

export const BANK_DIR = fileURLToPath(new URL("../assets/ui/bank/", import.meta.url));

// ---------------------------------------------------------------------------------------------------------------- checking

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[a-z0-9][a-z0-9-]{1,60}$/;
const isStr = (v: unknown, max = 600): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const strs = (v: unknown, max = 12): string[] | null => (Array.isArray(v) && v.length <= max && v.every((x) => isStr(x, 400)) ? (v as string[]) : null);
export const MAX_SKELETON_BYTES = 2200;

/** What a skeleton may never contain. Applied when the bank is built and again each time a skeleton is read. */
export function skeletonProblems(html: string, css: string): string[] {
  const bad: string[] = [];
  if (/<script|<iframe|<object|<embed|<link|<style|<img|<video|<audio|<svg|<form[^>]*action/i.test(html)) bad.push("forbidden tag");
  if (/\son[a-z]+\s*=/i.test(html)) bad.push("event handler");
  if (/url\(|@import|expression\(|javascript:|https?:|data:|\/\/[a-z]/i.test(html + "\n" + css)) bad.push("url or external reference");
  if (Buffer.byteLength(html) + Buffer.byteLength(css) > MAX_SKELETON_BYTES) bad.push("too large");
  return bad;
}

function readCard(raw: any): PatternCard | null {
  if (!raw || typeof raw !== "object") return null;
  const tags = strs(raw.tags, 12);
  const products = strs(raw.products, 40);
  const evidence = strs(raw.evidence, 6);
  const models = strs(raw.models, 3);
  if (!ID.test(String(raw.id)) || !isStr(raw.slot, 30) || !isStr(raw.name, 160) || !isStr(raw.recipe, 700) || !tags || !products || !evidence || !models) return null;
  if (!SURFACES.includes(raw.surface) || !models.every((m) => (MODELS as readonly string[]).includes(m))) return null;
  return { id: raw.id, slot: raw.slot, name: raw.name, recipe: raw.recipe, evidence, tags, products, surface: raw.surface, models: models as BankModel[], serif: raw.serif === true, bytes: Number(raw.bytes) || 0 };
}

function readPalette(raw: any): BankPalette | null {
  if (!raw || typeof raw !== "object" || !ID.test(String(raw.id)) || !isStr(raw.name, 60) || (raw.mode !== "dark" && raw.mode !== "light")) return null;
  const r = raw.roles;
  if (!r || !["bg", "surface", "text", "muted", "accent", "border", "onAccent"].every((k) => HEX.test(String(r[k])))) return null;
  const fit = strs(raw.fit, 12);
  const kinds = strs(raw.typeKinds, 4);
  const t = raw.type;
  if (!fit || !kinds || !isStr(raw.mood, 100) || !isStr(raw.accentUse, 300) || !t || !Number.isFinite(t.displayWeight) || !isStr(t.displayTracking, 12)) return null;
  return { id: raw.id, name: raw.name, mode: raw.mode, roles: { bg: r.bg, surface: r.surface, text: r.text, muted: r.muted, accent: r.accent, border: r.border, onAccent: r.onAccent }, fit, mood: raw.mood, typeKinds: kinds, accentUse: raw.accentUse, fillOnlyAccent: raw.fillOnlyAccent === true, type: { displayWeight: t.displayWeight, displayTracking: t.displayTracking, displayLineHeight: Number(t.displayLineHeight) || 1.05, scaleRatio: Number(t.scaleRatio) || 4 } };
}

const cache = new Map<string, Bank>();

/** Loads the bank, dropping any entry that fails its checks. A missing or damaged bank is an empty one, never an error. */
export function loadBank(dir: string = BANK_DIR): Bank {
  const hit = cache.get(dir);
  if (hit) return hit;
  const bank: Bank = { dir, patterns: [], palettes: [], groups: {}, dropped: [] };
  const json = (file: string): any => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    } catch {
      return null;
    }
  };
  const index = json("index.json");
  const pals = json("palettes.json");
  const seen = new Set<string>();
  for (const raw of Array.isArray(index?.patterns) ? index.patterns : []) {
    const card = readCard(raw);
    if (!card || seen.has(card.id)) {
      bank.dropped.push(`pattern ${String(raw?.id)}`);
      continue;
    }
    const files = readSkeleton(dir, card.id);
    if (!files || skeletonProblems(files.html, files.css).length > 0) {
      bank.dropped.push(`pattern ${card.id} (skeleton)`);
      continue;
    }
    seen.add(card.id);
    bank.patterns.push(card);
  }
  for (const raw of Array.isArray(pals?.palettes) ? pals.palettes : []) {
    const p = readPalette(raw);
    if (p) bank.palettes.push(p);
    else bank.dropped.push(`palette ${String(raw?.id)}`);
  }
  for (const [g, ids] of Object.entries(index?.groups ?? {})) if (/^[a-z]+$/.test(g)) bank.groups[g] = (strs(ids, 80) ?? []);
  cache.set(dir, bank);
  return bank;
}

function readSkeleton(dir: string, id: string): { html: string; css: string } | null {
  if (!ID.test(id)) return null;
  try {
    return { html: fs.readFileSync(path.join(dir, "shells", `${id}.html`), "utf8").trim(), css: fs.readFileSync(path.join(dir, "shells", `${id}.css`), "utf8").trim() };
  } catch {
    return null;
  }
}

export const patternFiles = (bank: Bank, id: string): { html: string; css: string } | null => (bank.patterns.some((p) => p.id === id) ? readSkeleton(bank.dir, id) : null);
export const kitCss = (bank: Bank): string => {
  try {
    return fs.readFileSync(path.join(bank.dir, "shells", "_kit.css"), "utf8");
  } catch {
    return "";
  }
};

// ---------------------------------------------------------------------------------------------------------------- the look

export interface Look {
  version: 1;
  seed: string;
  at: string;
  palette: string;
  pairing: string;
  patterns: string[];
  surface: Surface;
  model: BankModel;
  productId: string | null;
  /** Whether a serif face was allowed for this look (the product's domain suits editorial craft). */
  allowSerif: boolean;
}

export interface LookInput {
  seed: string;
  productId?: string | null;
  surface?: Surface;
  model?: BankModel;
  /** Words about the product, used only to notice an editorial domain. */
  domain?: string;
  /** Looks chosen lately, newest first. */
  recent?: readonly Look[];
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
const prng = (seed: string) => {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const SERIF = /(serif|georgia|times|garamond|playfair|fraunces|lora|caslon|baskerville|newsreader|tiempos|canela|bodoni|didot|cormorant|merriweather|spectral|crimson|libre (bodoni|caslon)|dm serif|abril|prata|gloock|young serif)/i;
const MONO = /(mono|code|courier|consolas|jetbrains|fira code|space mono|ibm plex mono)/i;
export const fontKind = (family: string): "serif" | "mono" | "sans" => (MONO.test(family) ? "mono" : SERIF.test(family) && !/sans/i.test(family) ? "serif" : "sans");

const EDITORIAL_IDS = new Set(["magazine-blog", "news-media-platform", "luxury-premium-brand", "e-commerce-luxury", "photography-studio", "wedding-event-planning", "podcast-platform"]);
const EDITORIAL_WORDS = /\b(magazine|editorial|publication|journal|newsletter|essay|literary|book|poetry|gallery|atelier|heritage|artisan)\b/i;
export const suitsSerif = (productId: string | null | undefined, domain = ""): boolean => (productId != null && EDITORIAL_IDS.has(productId)) || EDITORIAL_WORDS.test(domain);

const SURFACE_OK: Record<Surface, Surface[]> = { web: ["web", "responsive"], tablet: ["tablet", "responsive", "web"], mobile: ["mobile", "responsive"], responsive: ["responsive", "web"] };

interface SlotSpec {
  name: string;
  from: string[];
  need?: (c: PatternCard) => boolean;
}

/** The sections a look is asked to supply, in the order they appear, for a surface and a way of earning money. */
export function slotsFor(surface: Surface, model: BankModel, groups: ReadonlySet<string>): SlotSpec[] {
  const s = (name: string, from: string[] = [name], need?: (c: PatternCard) => boolean): SlotSpec => ({ name, from, ...(need ? { need } : {}) });
  const out: SlotSpec[] = [];
  if (surface === "mobile") {
    out.push(s("shell"), s("nav"), s("drawer"));
    if (model === "saas") out.push(s("pricing"));
    if (model === "licensed_tool") out.push(s("license", ["form", "pricing"], (c) => c.tags.includes("licence")));
    return out.slice(0, 7);
  }
  if (surface === "tablet") {
    out.push(s("shell"), s("nav"), s("tool", ["table", "dashboard"]), s("drawer"));
    if (model === "licensed_tool") out.push(s("license", ["form", "pricing"], (c) => c.tags.includes("licence")));
    return out.slice(0, 7);
  }
  out.push(s("nav"), s("hero"));
  if (["saas", "fin", "dev", "creative", "commerce", "media"].some((g) => groups.has(g))) out.push(s("proof"));
  out.push(s("features"));
  if (model === "saas") out.push(s("pricing"));
  if (model === "licensed_tool") out.push(s("license", ["form", "pricing"], (c) => c.tags.includes("licence")));
  if (groups.has("data") || (groups.has("dev") && model === "saas")) out.push(s("tool", ["table", "dashboard"]));
  if (surface === "responsive") out.push(s("drawer"));
  out.push(s("footer"));
  return out.slice(0, 9);
}

const groupsOf = (bank: Bank, productId: string | null | undefined): Set<string> => new Set(Object.entries(bank.groups).filter(([, ids]) => productId != null && ids.includes(productId)).map(([g]) => g));

/**
 * Chooses a palette, a type pairing and one pattern for each section. Seeded: the same seed and history give the same look. Anything chosen in the
 * recent looks is scored down, so consecutive builds differ in palette, type and section combinations. Serif faces and serif-led patterns are only
 * offered where the product's domain suits editorial craft; elsewhere they are scored down, not banned.
 */
export function selectLook(bank: Bank, input: LookInput): Look | null {
  if (bank.palettes.length === 0 || bank.patterns.length === 0) return null;
  const rng = prng(input.seed);
  const surface = input.surface ?? "responsive";
  const model = input.model ?? "general";
  const recent = [...(input.recent ?? [])].slice(0, 12);
  const groups = groupsOf(bank, input.productId);
  const serifOk = suitsSerif(input.productId, input.domain);
  const age = (pred: (l: Look) => boolean): number => {
    const i = recent.findIndex(pred);
    return i < 0 ? 0 : i < 3 ? 2 : 1;
  };

  // palette
  const lastAccents = recent.slice(0, 3).map((l) => bank.palettes.find((p) => p.id === l.palette)?.roles.accent).filter((x): x is string => !!x).map((h) => hexToOklch(h).h);
  const palette = best(bank.palettes, (p) => {
    const fit = p.fit.filter((g) => groups.has(g)).length;
    const hue = hexToOklch(p.roles.accent).h;
    const near = lastAccents.some((h) => Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) < 30);
    return (fit > 0 ? 1.5 + 0.5 * fit : 0) - 2.2 * age((l) => l.palette === p.id) - (near ? 1.2 : 0) + rng() * 1.4;
  })!;

  // type pairing
  const pairings = allPairings();
  const recentHeads = recent.slice(0, 4).map((l) => pairings.find((p) => p.id === l.pairing)?.heading);
  const moodWords = new Set(palette.mood.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3));
  const pairing = best(pairings, (p) => {
    const kind = fontKind(p.heading);
    let sc = serifOk ? (kind === "serif" ? 0.45 : kind === "sans" ? 0.2 : -2) : kind === "sans" ? 1 : kind === "serif" ? -3 : groups.has("dev") ? 0.5 : -2;
    if (palette.typeKinds.includes(kind) && !(serifOk && kind === "sans")) sc += 1;
    sc += 0.4 * p.mood.toLowerCase().split(/[^a-z]+/).filter((w) => moodWords.has(w)).length;
    sc -= 3 * (recent.slice(0, 8).some((l) => l.pairing === p.id) ? 1 : 0);
    sc -= 2 * (recentHeads.includes(p.heading) ? 1 : 0);
    return sc + rng();
  });
  if (!pairing) return null;

  // sections
  const chosen: PatternCard[] = [];
  for (const slot of slotsFor(surface, model, groups)) {
    const pick = best(
      bank.patterns.filter((c) => slot.from.includes(c.slot) && (SURFACE_OK[surface].includes(c.surface) || (slot.name === "drawer" && c.surface === "mobile" && surface !== "web")) && (c.models.includes(model) || c.models.includes("general")) && (!slot.need || slot.need(c)) && !chosen.some((x) => x.id === c.id)),
      (c) => {
        let sc = (input.productId && c.products.includes(input.productId) ? 2 : 0) + (c.products.some((id) => groupsHas(groups, bank, id)) ? 1 : 0);
        sc -= 3 * age((l) => l.patterns.includes(c.id));
        if (c.serif && !serifOk) sc -= 3;
        const overlap = Math.max(0, ...chosen.map((x) => x.tags.filter((t) => c.tags.includes(t)).length));
        sc -= overlap > 1 ? overlap - 1 : 0;
        return sc + rng() * 1.3;
      }
    );
    if (pick) chosen.push(pick);
  }
  return { version: 1, seed: input.seed, at: new Date().toISOString(), palette: palette.id, pairing: pairing.id, patterns: chosen.map((c) => c.id), surface, model, productId: input.productId ?? null, allowSerif: serifOk };
}

const groupsHas = (groups: ReadonlySet<string>, bank: Bank, productId: string): boolean => [...groups].some((g) => bank.groups[g]?.includes(productId));

function best<T>(items: readonly T[], score: (t: T) => number): T | undefined {
  let top: T | undefined;
  let topScore = -Infinity;
  for (const it of items) {
    const s = score(it);
    if (s > topScore) {
      top = it;
      topScore = s;
    }
  }
  return top;
}

// ---------------------------------------------------------------------------------------------------------------- history

/** Where recent looks are kept: one line each, newest last. Owner-only, small, and safe to lose. */
export const HISTORY_FILE = "ui-look-history.jsonl";
const HISTORY_KEEP = 60;

export function readRecent(file: string, n = 12): Look[] {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l) as Look;
        } catch {
          return null;
        }
      })
      .filter((l): l is Look => !!l && l.version === 1 && typeof l.palette === "string" && Array.isArray(l.patterns))
      .slice(-n)
      .reverse();
  } catch {
    return [];
  }
}

export function recordLook(file: string, look: Look): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    lines.push(JSON.stringify(look));
    fs.writeFileSync(file, lines.slice(-HISTORY_KEEP).join("\n") + "\n", { mode: 0o600 });
  } catch {
    // history is a convenience: a look that cannot be remembered is still used
  }
}

/** The look already chosen for this seed, so running the same project again keeps its look instead of rotating away from itself. */
export const lookForSeed = (file: string, seed: string): Look | null => readRecent(file, HISTORY_KEEP).find((l) => l.seed === seed) ?? null;

// ---------------------------------------------------------------------------------------------------------------- the pin

export const PIN_FILE = "bank-pin.json";

export interface Pin {
  version: 1;
  look: Look;
  palette: BankPalette["roles"] & { id: string; name: string; mode: "dark" | "light" };
  pairing: { id: string; heading: string; body: string };
  patterns: { id: string; slot: string; name: string }[];
}

export function pinOf(bank: Bank, look: Look): Pin | null {
  const palette = bank.palettes.find((p) => p.id === look.palette);
  const pairing = allPairings().find((p) => p.id === look.pairing);
  if (!palette || !pairing) return null;
  return {
    version: 1,
    look,
    palette: { id: palette.id, name: palette.name, mode: palette.mode, ...palette.roles },
    pairing: { id: pairing.id, heading: pairing.heading, body: pairing.body },
    patterns: look.patterns.flatMap((id) => bank.patterns.filter((c) => c.id === id).map((c) => ({ id: c.id, slot: c.slot, name: c.name }))),
  };
}

/** A pin read back from disk, checked field by field (a person or a model may have edited the file). */
export function readPin(dir: string): Pin | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, PIN_FILE), "utf8"));
    const p = j?.palette;
    if (j?.version !== 1 || !p || !["bg", "surface", "text", "muted", "accent", "border", "onAccent"].every((k) => HEX.test(String(p[k]))) || (p.mode !== "dark" && p.mode !== "light")) return null;
    if (!isStr(j.pairing?.heading, 80) || !isStr(j.pairing?.body, 80) || !Array.isArray(j.patterns) || !j.look || typeof j.look.palette !== "string") return null;
    const patterns = (j.patterns as any[]).filter((x) => ID.test(String(x?.id))).map((x) => ({ id: String(x.id), slot: String(x.slot ?? "").slice(0, 30), name: String(x.name ?? "").slice(0, 160) }));
    return { version: 1, look: j.look as Look, palette: { id: String(p.id), name: String(p.name ?? p.id).slice(0, 60), mode: p.mode, bg: p.bg, surface: p.surface, text: p.text, muted: p.muted, accent: p.accent, border: p.border, onAccent: p.onAccent }, pairing: { id: String(j.pairing.id ?? ""), heading: j.pairing.heading, body: j.pairing.body }, patterns };
  } catch {
    return null;
  }
}

/** Files that put a look into a project's design-system folder: the pin, the shared kit, and each pattern's skeleton. Paths are relative to that folder. */
export function pinFiles(bank: Bank, pin: Pin): Record<string, string> {
  const out: Record<string, string> = { [PIN_FILE]: JSON.stringify(pin, null, 1) + "\n" };
  const kit = kitCss(bank);
  if (kit) out["reference/_kit.css"] = kit;
  const index: string[] = [];
  for (const p of pin.patterns) {
    const f = patternFiles(bank, p.id);
    if (!f) continue;
    out[`reference/${p.id}.html`] = f.html + "\n";
    out[`reference/${p.id}.css`] = f.css + "\n";
    const card = bank.patterns.find((c) => c.id === p.id)!;
    index.push(`- **${p.slot}: ${card.name}** (\`${p.id}\`)\n  ${card.recipe}`);
  }
  out["reference/PATTERNS.md"] =
    `# Section patterns for this look\n\nThese are structural starting points, not templates. Read the HTML and CSS for the ones you use, then **adapt** them: change proportions, ` +
    `rewrite every word, and use this project's own tokens. Put \`data-pattern="<id>"\` on each section you build from one. \`_kit.css\` holds the small shared helpers they use ` +
    `(copy what you need into your own CSS; do not link to this folder from the site).\n\n` +
    `Drawers, sheets, dialogs, menus and toasts are overlays: they start closed and open from a control (a button, a link to a :target, or a checkbox). ` +
    `Never leave one visible on the page, and keep it reachable by keyboard and closable with Escape.\n\n${index.join("\n")}\n`;
  return out;
}

const eh = (n: number): string => n.toFixed(2);
/** The part of the design brief that fixes the look: short enough to sit in the request the design step reads. */
export function briefLines(pin: Pin): string {
  const c = pin.palette;
  return (
    `THE LOOK IS PINNED (design-system/bank-pin.json), do not choose another: palette "${c.name}" (${c.mode}): background ${c.bg}, surface ${c.surface}, text ${c.text}, muted ${c.muted}, accent ${c.accent}, border ${c.border}, text on accent ${c.onAccent}. ` +
    `Type: ${pin.pairing.heading} for headings, ${pin.pairing.body} for text. ` +
    `Sections to adapt (read design-system/reference/): ${pin.patterns.map((p) => `${p.slot}=${p.id}`).join(", ")}.`
  );
}

/** The MASTER.md section for a pin: binding wording, the palette as a table, the type, and the sections with what each one is. */
export function masterSection(bank: Bank, pin: Pin): string {
  const c = pin.palette;
  const pal = bank.palettes.find((p) => p.id === c.id);
  const rows = (["bg", "surface", "text", "muted", "accent", "border", "onAccent"] as const).map((k) => `| ${k} | ${c[k]} |`).join("\n");
  const patterns = pin.patterns
    .map((p) => {
      const card = bank.patterns.find((x) => x.id === p.id);
      return `- **${p.slot}** · ${p.name} (\`${p.id}\`): ${(card?.recipe ?? "").slice(0, 190)}`;
    })
    .join("\n");
  return (
    `## Pinned look (binding)\n` +
    `This project's look was chosen from a bank so that it does not default to the usual cream, forest green and serif. Do not swap the palette or the type. ` +
    `${pal ? `${c.name}: ${pal.mood}. Accent use: ${pal.accentUse}.` : ""}\n\n` +
    `| role | value |\n|---|---|\n${rows}\n\n` +
    `Type: **${pin.pairing.heading}** for headings, **${pin.pairing.body}** for text${pal ? `; display weight ${pal.type.displayWeight}, tracking ${pal.type.displayTracking}, line height ${pal.type.displayLineHeight}` : ""}.\n\n` +
    `Sections: adapt these structures (files in \`design-system/reference/\`, index in \`reference/PATTERNS.md\`); do not copy them, change the proportions and rewrite every word. ` +
    `Mark each section built from one with \`data-pattern="<id>"\`. Drawers, sheets, dialogs and menus start closed and open from a control; never leave one open on the page.\n${patterns}\n\n`
  );
}

/** Mixes two colours in sRGB, for the one derived role (an alternate surface). */
export function mixHex(a: string, b: string, t: number): string {
  const ch = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  return "#" + [0, 1, 2].map((i) => Math.round(ch(a, i) * (1 - t) + ch(b, i) * t).toString(16).padStart(2, "0")).join("");
}
