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
  /** The kinds of product it suits (see kinds.json), the most fitting first. */
  kinds: string[];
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

/** One kind of product: a level above any single business, such as local services, online shops or portfolios. */
export interface KindDef {
  id: string;
  label: string;
  about: string;
  /** The words that point at this kind when they appear in an idea or a request. */
  words: RegExp;
}

/**
 * A trait: one of a small, fixed list of tags that a request is turned into (animal, sales, shipping, shopping, dark, playful ...). What the bank holds is
 * what each trait leans towards, so it never needs to know about a particular niche.
 */
export interface TraitDef {
  id: string;
  label: string;
  words: RegExp;
  /** Kinds it adds weight to. */
  kinds: Record<string, number>;
  /** Palette mood words it prefers. */
  moods: string[];
  /** A palette mode it asks for (a stated dark or light look decides; any other trait only leans). */
  mode: "dark" | "light" | null;
  /** Pattern tags it favours. */
  tags: string[];
}

export interface Bank {
  dir: string;
  patterns: PatternCard[];
  palettes: BankPalette[];
  /** The kinds the bank is organised by, and the one or two kinds of every product row. */
  kinds: KindDef[];
  productKinds: Record<string, string[]>;
  traits: TraitDef[];
  /** Entries that failed their checks and were left out, so a damaged bank is visible, not silent. */
  dropped: string[];
}

export const BANK_DIR = fileURLToPath(new URL("../assets/ui/bank/", import.meta.url));

// ---------------------------------------------------------------------------------------------------------------- checking

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[a-z0-9][a-z0-9-]{1,60}$/;
const KIND_ID = /^[a-z_]{2,30}$/;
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
  const kinds = strs(raw.kinds, 6);
  const evidence = strs(raw.evidence, 6);
  const models = strs(raw.models, 3);
  if (!ID.test(String(raw.id)) || !isStr(raw.slot, 30) || !isStr(raw.name, 160) || !isStr(raw.recipe, 700) || !tags || !kinds || kinds.length === 0 || !kinds.every((k) => KIND_ID.test(k)) || !evidence || !models) return null;
  if (!SURFACES.includes(raw.surface) || !models.every((m) => (MODELS as readonly string[]).includes(m))) return null;
  return { id: raw.id, slot: raw.slot, name: raw.name, recipe: raw.recipe, evidence, tags, kinds, surface: raw.surface, models: models as BankModel[], serif: raw.serif === true, bytes: Number(raw.bytes) || 0 };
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

/** A kind's words, compiled; a pattern that is missing, too long or does not compile means that kind is left out. */
function compileWords(src: unknown): RegExp | null {
  if (typeof src !== "string" || src.length === 0 || src.length > 3000) return null;
  try {
    return new RegExp(src, "i");
  } catch {
    return null;
  }
}

const cache = new Map<string, Bank>();

/** Loads the bank, dropping any entry that fails its checks. A missing or damaged bank is an empty one, never an error. */
export function loadBank(dir: string = BANK_DIR): Bank {
  const hit = cache.get(dir);
  if (hit) return hit;
  const bank: Bank = { dir, patterns: [], palettes: [], kinds: [], productKinds: {}, traits: [], dropped: [] };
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
  const td = json("traits.json");
  for (const raw of Array.isArray(td?.traits) ? td.traits : []) {
    const words = compileWords(raw?.words);
    const kinds = raw?.kinds && typeof raw.kinds === "object" ? Object.entries(raw.kinds as Record<string, unknown>) : [];
    const moods = strs(raw?.moods ?? [], 10);
    const tags = strs(raw?.tags ?? [], 14);
    if (KIND_ID.test(String(raw?.id)) && isStr(raw?.label, 80) && words && moods && tags && (raw.mode === null || raw.mode === "dark" || raw.mode === "light") && kinds.every(([k, v]) => KIND_ID.test(k) && typeof v === "number" && v > 0 && v <= 1.5)) {
      bank.traits.push({ id: raw.id, label: raw.label, words, kinds: Object.fromEntries(kinds) as Record<string, number>, moods, mode: raw.mode, tags });
    } else bank.dropped.push(`trait ${String(raw?.id)}`);
  }
  const kd = json("kinds.json");
  for (const raw of Array.isArray(kd?.kinds) ? kd.kinds : []) {
    const words = compileWords(raw?.words);
    if (KIND_ID.test(String(raw?.id)) && isStr(raw?.label, 80) && isStr(raw?.about, 400) && words) bank.kinds.push({ id: raw.id, label: raw.label, about: raw.about, words });
    else bank.dropped.push(`kind ${String(raw?.id)}`);
  }
  for (const [id, ks] of Object.entries(kd?.products ?? {})) {
    const list = strs(ks, 3);
    if (ID.test(id) && list && list.every((k) => KIND_ID.test(k))) bank.productKinds[id] = list;
  }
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
  /** The traits that shaped this look, strongest first. */
  traits?: string[];
  /** Set when this look was picked from three directions: which one, of how many, and why it won. */
  chosen?: { n: number; of: number; role: string; why: string };
  /** The kinds this look was chosen for, most important first. */
  kinds?: string[];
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
  /** Kinds named outright (they win over everything else). */
  kinds?: readonly string[];
  /** Traits named outright (ids from traits.json), for instance by the design step's own reading of the request. Unknown ids are ignored. */
  traits?: readonly string[];
  productId?: string | null;
  surface?: Surface;
  model?: BankModel;
  /** Words about the product: matched to kinds, and used to notice an editorial domain. */
  domain?: string;
  /** Looks chosen lately, newest first. */
  recent?: readonly Look[];
  /** Hard limits for choosing a look that must differ from others (used for the three directions). */
  avoid?: {
    /** Palettes that may not be used. */
    palettes?: readonly string[];
    /** Pattern ids that may not fill a nav, hero or shell slot. */
    structure?: readonly string[];
    /** Heading typefaces that may not be used. */
    headings?: readonly string[];
    /** Accent hues (degrees) the palette should keep well away from. */
    hues?: readonly number[];
    /** Only palettes of this mode. */
    mode?: "dark" | "light";
    /** Patterns used elsewhere: scored down in every slot so the structure differs, not only the hero. */
    patterns?: readonly string[];
  };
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
export const suitsSerif = (productId: string | null | undefined, domain = "", kinds?: ReadonlyMap<string, number>): boolean => (productId != null && EDITORIAL_IDS.has(productId)) || EDITORIAL_WORDS.test(domain) || topKind(kinds) === "media";
const topKind = (w?: ReadonlyMap<string, number>): string | null => {
  let top: string | null = null;
  let best = 0;
  for (const [k, v] of w ?? []) if (v > best) {
    top = k;
    best = v;
  }
  return top;
};

const SURFACE_OK: Record<Surface, Surface[]> = { web: ["web", "responsive"], tablet: ["tablet", "responsive", "web"], mobile: ["mobile", "responsive"], responsive: ["responsive", "web"] };

interface SlotSpec {
  name: string;
  from: string[];
  need?: (c: PatternCard) => boolean;
}

/** The sections a look is asked to supply, in the order they appear, for a surface and a way of earning money. */
export function slotsFor(surface: Surface, model: BankModel, kinds: ReadonlySet<string>): SlotSpec[] {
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
  if (["software", "finance", "portfolio", "commerce", "media", "local_service"].some((k) => kinds.has(k))) out.push(s("proof"));
  out.push(s("features"));
  if (model === "saas") out.push(s("pricing"));
  if (model === "licensed_tool") out.push(s("license", ["form", "pricing"], (c) => c.tags.includes("licence")));
  if (kinds.has("data")) out.push(s("tool", ["table", "dashboard"]));
  if (surface === "responsive") out.push(s("drawer"));
  out.push(s("footer"));
  return out.slice(0, 9);
}

/** The traits as a menu for a model to choose from: ids and what they mean, with the instruction for how to answer. */
export function traitsMenu(bank: Bank): string {
  if (bank.traits.length === 0) return "";
  return (
    "\n\nTraits: in \"traits\" list up to eight of these ids that describe what the product is about, what its page has to do and any look the person asked for. Use only these ids; leave out any that do not apply:\n" +
    bank.traits.map((t) => `${t.id}: ${t.label}`).join("\n")
  );
}

/** The traits a piece of text carries: named outright, or found by their words. Words the bank has never heard of are simply ignored. */
export function traitWeights(bank: Bank, input: { traits?: readonly string[]; domain?: string }): Map<string, number> {
  const w = new Map<string, number>();
  const known = new Map(bank.traits.map((t) => [t.id, t]));
  for (const id of input.traits ?? []) if (known.has(id)) w.set(id, 1);
  if (input.domain) for (const t of bank.traits) if (!w.has(t.id) && new RegExp(t.words.source, "i").test(input.domain)) w.set(t.id, 1);
  return w;
}

/** The kinds a piece of text is about, by the words each kind uses: the best match counts 1, the others in proportion, and any under a third of it are left out. */
export function kindsOfText(bank: Bank, text: string): Map<string, number> {
  const counts = bank.kinds.map((k): [string, number] => [k.id, (text.match(new RegExp(k.words.source, "gi")) ?? []).length]).filter(([, n]) => n > 0);
  const top = Math.max(0, ...counts.map(([, n]) => n));
  return new Map(counts.filter(([, n]) => n / top >= 1 / 3).map(([k, n]): [string, number] => [k, +(n / top).toFixed(2)]));
}

/**
 * How much each kind matters to a look: kinds named outright win; otherwise what the words say; otherwise what the product row says. Software that is
 * sold (a subscription or a licensed tool) is always at least partly software, whatever its customers do for a living.
 */
export function kindWeights(bank: Bank, input: { kinds?: readonly string[]; traits?: readonly string[]; productId?: string | null; domain?: string; model?: BankModel }): Map<string, number> {
  const w = new Map<string, number>();
  const known = new Set(bank.kinds.map((k) => k.id));
  for (const k of input.kinds ?? []) if (known.has(k)) w.set(k, 1);
  if (w.size === 0) {
    if (input.domain) for (const [k, v] of kindsOfText(bank, input.domain)) w.set(k, v);
    for (const [id, tw] of traitWeights(bank, input)) for (const [k, v] of Object.entries(bank.traits.find((t) => t.id === id)?.kinds ?? {})) if (known.has(k)) w.set(k, Math.min(1.5, (w.get(k) ?? 0) + v * tw));
  }
  if (w.size === 0 && input.productId) (bank.productKinds[input.productId] ?? []).forEach((k, i) => w.set(k, i === 0 ? 1 : 0.5));
  if ((input.model === "saas" || input.model === "licensed_tool") && (w.get("software") ?? 0) < 1) w.set("software", 1);
  return w;
}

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
  const W = kindWeights(bank, { ...input, model });
  const kinds = new Set(W.keys());
  const TW = traitWeights(bank, input);
  const traitDefs = [...TW].flatMap(([id, weight]) => bank.traits.filter((t) => t.id === id).map((t) => ({ t, weight })));
  // A stated dark or light look decides the mode; another trait's preference only leans.
  const stated = TW.has("dark") && !TW.has("light") ? "dark" : TW.has("light") && !TW.has("dark") ? "light" : null;
  const lean = (mode: "dark" | "light"): number => traitDefs.reduce((n, { t, weight }) => (t.mode && t.id !== "dark" && t.id !== "light" ? n + (t.mode === mode ? 0.8 : -0.8) * weight : n), 0);
  const tokens = (text: string): string[] => text.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const serifOk = suitsSerif(input.productId, input.domain, W);
  const age = (pred: (l: Look) => boolean): number => {
    const i = recent.findIndex(pred);
    return i < 0 ? 0 : i < 3 ? 2 : 1;
  };

  // palette
  const lastAccents = recent.slice(0, 3).map((l) => bank.palettes.find((p) => p.id === l.palette)?.roles.accent).filter((x): x is string => !!x).map((h) => hexToOklch(h).h);
  const av = input.avoid ?? {};
  // App-store sections (a phone frame with store badges) belong to a mobile product, never to a site that only happens to be responsive.
  const appIntent = surface === "mobile" || TW.has("mobile");
  const palette = best(bank.palettes, (p) => {
    if (av.palettes?.includes(p.id) || (av.mode && p.mode !== av.mode)) return -Infinity;
    const fit = p.fit.reduce((n, k) => n + (W.get(k) ?? 0), 0);
    const hue = hexToOklch(p.roles.accent).h;
    const near = lastAccents.some((h) => Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) < 30);
    const pm = new Set(tokens(p.mood));
    const mood = Math.min(2.5, traitDefs.reduce((n, { t, weight }) => n + 0.4 * weight * t.moods.flatMap(tokens).filter((m) => pm.has(m)).length, 0));
    const mode = (stated ? (p.mode === stated ? 2.2 : -2.5) : 0) + lean(p.mode);
    const affinity = Math.min(2.0, (fit > 0 ? 0.6 + 0.4 * fit : 0) + mood);
    const apart = (av.hues ?? []).reduce((n, h) => n + (Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) < 45 ? 3 : 0), 0);
    return affinity + mode - 2.2 * age((l) => l.palette === p.id) - (near ? 1.2 : 0) - apart + rng() * 2.2;
  });
  if (!palette) return null;

  // type pairing
  const pairings = allPairings();
  const recentHeads = recent.slice(0, 4).map((l) => pairings.find((p) => p.id === l.pairing)?.heading);
  const moodWords = new Set(palette.mood.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3));
  const pairing = best(pairings, (p) => {
    if (av.headings?.includes(p.heading)) return -Infinity;
    const kind = fontKind(p.heading);
    let sc = serifOk ? (kind === "serif" ? 0.35 : kind === "sans" ? 0.2 : -2) : kind === "sans" ? 1 : kind === "serif" ? -3 : (W.get("software") ?? 0) >= 1 || W.has("data") ? 0.5 : -2;
    if (palette.typeKinds.includes(kind) && !(serifOk && kind === "sans")) sc += 1;
    sc += 0.4 * p.mood.toLowerCase().split(/[^a-z]+/).filter((w) => moodWords.has(w)).length;
    sc -= 3 * (recent.slice(0, 8).some((l) => l.pairing === p.id) ? 1 : 0);
    sc -= 2 * (recentHeads.includes(p.heading) ? 1 : 0);
    return sc + rng();
  });
  if (!pairing) return null;

  // sections
  const chosen: PatternCard[] = [];
  for (const slot of slotsFor(surface, model, kinds)) {
    const pick = best(
      bank.patterns.filter((c) => slot.from.includes(c.slot) && (SURFACE_OK[surface].includes(c.surface) || (slot.name === "drawer" && c.surface === "mobile" && surface !== "web")) && (c.models.includes(model) || c.models.includes("general")) && (!slot.need || slot.need(c)) && !chosen.some((x) => x.id === c.id) && !(av.structure?.includes(c.id) && STRUCTURE_SLOTS.includes(c.slot)) && (appIntent || !APP_ONLY.some((t) => c.tags.includes(t)))),
      (c) => {
        let sc = Math.min(3, 1.5 * c.kinds.reduce((n, k) => n + (W.get(k) ?? 0), 0));
        sc += Math.min(1.8, traitDefs.reduce((n, { t, weight }) => n + 0.45 * weight * t.tags.filter((g) => c.tags.includes(g)).length, 0));
        sc = Math.min(2.4, sc);
        if (TW.has("mobile") && APP_ONLY.some((t) => c.tags.includes(t))) sc += 2.2;
        sc -= 3 * age((l) => l.patterns.includes(c.id));
        if (av.patterns?.includes(c.id)) sc -= 2.5;
        if (c.serif && !serifOk) sc -= 3;
        const overlap = Math.max(0, ...chosen.map((x) => x.tags.filter((t) => c.tags.includes(t)).length));
        sc -= overlap > 1 ? overlap - 1 : 0;
        return sc + rng() * 2.2;
      }
    );
    if (pick) chosen.push(pick);
  }
  return { version: 1, traits: [...TW.keys()].slice(0, 6), kinds: [...W.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 3), seed: input.seed, at: new Date().toISOString(), palette: palette.id, pairing: pairing.id, patterns: chosen.map((c) => c.id), surface, model, productId: input.productId ?? null, allowSerif: serifOk };
}

const APP_ONLY = ["mobile-app", "store-buttons", "phone-frame"];
const STRUCTURE_SLOTS = ["nav", "hero", "shell"];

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

// ---------------------------------------------------------------------------------------------------------------- three directions

export type DirectionRole = "primary" | "contrast" | "wildcard";

export interface BankDirection {
  n: number;
  role: DirectionRole;
  look: Look;
  card: DirectionCard;
}

/** What the person (or an automated judge) sees for one direction: concise, and says why it fits. */
export interface DirectionCard {
  n: number;
  role: DirectionRole;
  title: string;
  mode: "dark" | "light";
  swatches: { bg: string; surface: string; text: string; accent: string };
  fonts: { heading: string; body: string };
  /** One line per nav, hero and shell section chosen: the geometry of the page. */
  recipe: string[];
  why: string;
}

const ROLE_TITLE: Record<DirectionRole, string> = { primary: "Best fit", contrast: "Different structure and mood", wildcard: "Bold alternative" };

const structureOf = (bank: Bank, l: Look): PatternCard[] => l.patterns.flatMap((id) => bank.patterns.filter((c) => c.id === id && STRUCTURE_SLOTS.includes(c.slot)));
const accentHue = (bank: Bank, l: Look): number => hexToOklch(bank.palettes.find((p) => p.id === l.palette)!.roles.accent).h;
const modeOfLook = (bank: Bank, l: Look): "dark" | "light" => bank.palettes.find((p) => p.id === l.palette)!.mode;

/**
 * Three looks for one request that differ in substance. The first is the best fit. The second takes a different palette family (accent hue well
 * apart, another heading face) and different nav, hero and shell sections, so the page is built differently. The third is the bold one: the opposite
 * mode when the person has not fixed one, otherwise the next kind the request matches, with yet another structure and typeface. No two share a
 * palette, a heading face or a nav, hero or shell section. Deterministic for a seed; null if the bank is too small to offer three.
 */
export function selectDirections(bank: Bank, input: LookInput): BankDirection[] | null {
  const first = selectLook(bank, input);
  if (!first) return null;
  const TW = traitWeights(bank, input);
  const stated = TW.has("dark") && !TW.has("light") ? "dark" : TW.has("light") && !TW.has("dark") ? "light" : null;
  const headingOf = (l: Look): string => allPairings().find((p) => p.id === l.pairing)?.heading ?? "";
  const picked: Look[] = [first];
  const against = (): NonNullable<LookInput["avoid"]> => ({
    palettes: picked.map((l) => l.palette),
    structure: picked.flatMap((l) => structureOf(bank, l).map((c) => c.id)),
    headings: picked.map(headingOf).filter(Boolean),
    hues: picked.map((l) => accentHue(bank, l)),
    patterns: picked.flatMap((l) => l.patterns),
  });
  const recentWith = (): Look[] => [...picked, ...(input.recent ?? [])];

  // 2: a different family and structure, in the mode the request allows
  const second = selectLook(bank, { ...input, seed: input.seed + "|contrast", recent: recentWith(), avoid: { ...against(), ...(stated ? { mode: stated } : {}) } });
  if (!second) return null;
  picked.push(second);

  // 3: the wildcard. Opposite mode when it is free; otherwise the next kind the request matches
  const W = kindWeights(bank, { ...input, model: input.model ?? "general" });
  const ranked = [...W.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const nextKind = ranked[1] ?? bank.kinds.map((k) => k.id).find((k) => k !== ranked[0]);
  const flip = stated ? undefined : modeOfLook(bank, first) === "dark" ? "light" : "dark";
  const base: LookInput = { ...input, seed: input.seed + "|wildcard", recent: recentWith() };
  const freeOpposite = !!flip && bank.palettes.some((p) => p.mode === flip && !picked.some((l) => l.palette === p.id));
  const mode = freeOpposite ? flip : stated ?? undefined;
  const kinds = stated && nextKind ? [nextKind, ...(ranked[0] ? [ranked[0]] : [])] : undefined;
  const third =
    selectLook(bank, { ...base, ...(kinds ? { kinds } : {}), avoid: { ...against(), ...(mode ? { mode } : {}) } }) ?? selectLook(bank, { ...base, avoid: against() });
  if (!third) return null;
  picked.push(third);

  // The diversity check: nothing shared, or no directions
  const structures = picked.map((l) => structureOf(bank, l).map((c) => c.id));
  const distinct = (xs: string[]): boolean => new Set(xs).size === xs.length;
  if (!distinct(picked.map((l) => l.palette)) || !distinct(picked.map(headingOf)) || !distinct(structures.flat())) return null;

  const roles: DirectionRole[] = ["primary", "contrast", "wildcard"];
  return picked.map((look, i) => ({ n: i + 1, role: roles[i]!, look, card: directionCard(bank, look, roles[i]!, i + 1, input, i === 2 && freeOpposite ? "the opposite mode" : i === 2 ? `the ${nextKind ?? "next"} reading of the request` : "") }));
}

/** The card for one look: swatches, fonts, the page's geometry and the reason, from the traits that were found. */
export function directionCard(bank: Bank, look: Look, role: DirectionRole, n: number, input: { traits?: readonly string[]; domain?: string }, twist = ""): DirectionCard {
  const p = bank.palettes.find((x) => x.id === look.palette)!;
  const pair = allPairings().find((x) => x.id === look.pairing);
  const tw = [...traitWeights(bank, input).keys()].map((id) => bank.traits.find((t) => t.id === id)).filter((t): t is TraitDef => !!t);
  const pm = new Set(p.mood.toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const moods = [...new Set(tw.flatMap((t) => t.moods).filter((m) => m.split(/[^a-z]+/).every((w) => pm.has(w))))].slice(0, 3);
  const about = tw.filter((t) => t.id !== "dark" && t.id !== "light").slice(0, 3).map((t) => t.label.toLowerCase());
  const why =
    ROLE_TITLE[role] + ": " + p.name + " (" + p.mode + "), " + p.mood.split(",").slice(0, 3).join(",").trim() + "." +
    (about.length ? ` Fits a request about ${about.join(", ")}` + (moods.length ? `, and reads ${moods.join(", ")}.` : ".") : "") +
    (twist ? ` Chosen for ${twist}.` : "");
  return {
    n,
    role,
    title: ROLE_TITLE[role],
    mode: p.mode,
    swatches: { bg: p.roles.bg, surface: p.roles.surface, text: p.roles.text, accent: p.roles.accent },
    fonts: { heading: pair?.heading ?? "", body: pair?.body ?? "" },
    recipe: structureOf(bank, look).map((c) => `${c.slot}: ${c.name}`.slice(0, 120)),
    why,
  };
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
