/**
 * Static checks of a built project against the look that was pinned for it (design-system/bank-pin.json). They read the files, so they need no
 * browser and cost nothing: was the pinned palette actually applied, are its tokens used, did the page add colours of its own, did it fall back
 * on the cream, forest green and serif defaults, was the pinned type used, and were the section patterns used.
 *
 * They read plain HTML and CSS, component files (tsx, jsx, vue, svelte, astro, mdx) and a Tailwind config, so a framework project is held to its
 * pin as fairly as a static page. Where the general code review runs them, a failure is a warning; `recordPinChecks` keeps a small local log of
 * which checks fired, so that a later decision to make some of them hard failures rests on how often they were right.
 */
import fs from "node:fs";
import path from "node:path";
import { deltaE2000, hexToOklch } from "./colorlib.js";
import { globalConfigPath } from "./globalConfig.js";
import { fontKind, PIN_FILE, readPin, type Pin } from "./uiBank.js";

export interface PinCheck {
  id: string;
  label: string;
  ok: boolean;
  issue?: string;
}

const SKIP = new Set(["node_modules", ".git", ".venture", "dist", "build", "design-system", ".next", ".nuxt", ".svelte-kit", ".turbo", ".vercel", "out", "coverage", "__tests__", "test", "tests", "e2e", "stories", "storybook-static"]);
const MAX_FILES = 400;
const HEXC = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const norm = (h: string): string => (h.length === 4 ? "#" + [...h.slice(1)].map((c) => c + c).join("") : h).toLowerCase();

function walk(dir: string, exts: RegExp, depth = 0, out: string[] = []): string[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= MAX_FILES) break;
    if (e.isDirectory()) {
      if (!SKIP.has(e.name) && depth < 4) walk(path.join(dir, e.name), exts, depth + 1, out);
    } else if (exts.test(e.name)) out.push(path.join(dir, e.name));
  }
  return out;
}
const read = (f: string): string => {
  try {
    return fs.readFileSync(f, "utf8").slice(0, 400_000);
  } catch {
    return "";
  }
};

/** Custom properties declared in :root blocks (any attribute selector) and in Tailwind v4 @theme blocks, later declarations winning. */
function rootVars(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of css.matchAll(/(?::root|@theme)[^{]*\{([^}]*)\}/g)) for (const d of block[1]!.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);?/g)) out.set(d[1]!, d[2]!.replace(/\/\*[\s\S]*?\*\//g, "").trim());
  return out;
}
function resolve(vars: Map<string, string>, name: string, depth = 0): string | null {
  const v = vars.get(name);
  if (!v) return null;
  const hex = /^#(?:[0-9a-f]{6}|[0-9a-f]{3})$/i.exec(v.trim());
  if (hex) return norm(hex[0]);
  const ref = /^var\(\s*(--[A-Za-z0-9_-]+)/.exec(v.trim());
  return ref && depth < 5 ? resolve(vars, ref[1]!, depth + 1) : null;
}
const effective = (vars: Map<string, string>, names: string[]): string | null => {
  for (const n of names) {
    const r = resolve(vars, n);
    if (r) return r;
  }
  return null;
};

const NAMES = {
  bg: ["--bg", "--color-background", "--background", "--page"],
  surface: ["--surface", "--color-surface", "--card", "--panel"],
  text: ["--text", "--color-text", "--fg", "--foreground", "--ink"],
  muted: ["--muted", "--color-text-muted", "--text-muted"],
  accent: ["--accent", "--color-accent", "--primary", "--color-primary"],
  border: ["--border", "--color-border", "--line", "--hairline"],
} as const;
type Role = keyof typeof NAMES;

const ROLE_TEXT: Record<Role, string> = { bg: "background", surface: "surface", text: "text", muted: "muted text", accent: "accent", border: "border" };

/** Checks the project at `root` against its pin. Null when it has none (nothing to hold it to). */
export function checkPin(root: string, designDir = "design-system"): PinCheck[] | null {
  const pin = readPin(path.join(root, designDir));
  if (!pin) return null;
  return runChecks(root, pin, designDir);
}

const STYLE_BLOCKS = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
/** Colours written inside class attributes (Tailwind arbitrary values such as bg-[#0b0b0f]); icons and chart data elsewhere in a component are not counted. */
const CLASS_ATTRS = /class(?:Name)?\s*=\s*(?:"[^"]*"|'[^']*'|\{`[^`]*`\}|\{"[^"]*"\}|\{'[^']*'\})/g;

export function runChecks(root: string, pin: Pin, designDir = "design-system"): PinCheck[] {
  const html = walk(root, /\.html?$/i).map(read).join("\n");
  const components = walk(root, /\.(tsx|jsx|vue|svelte|astro|mdx)$/i).map(read).join("\n");
  const tailwind = walk(root, /^tailwind\.config\.(js|cjs|mjs|ts)$/i, 3).map(read).join("\n");
  const styleBlocks = [...(html + "\n" + components).matchAll(STYLE_BLOCKS)].map((m) => m[1]!).join("\n");
  const siteCss = walk(root, /\.css$/i).map(read).join("\n") + "\n" + styleBlocks;
  const tokens = read(path.join(root, designDir, "tokens.css"));
  const vars = rootVars(tokens + "\n" + siteCss);
  const noStyle = (t: string): string => t.replace(STYLE_BLOCKS, "");
  // Everything that can say how the page is coloured or set in type; and, for stray colours, only the places where a colour is a choice.
  const siteText = siteCss + "\n" + noStyle(html) + "\n" + noStyle(components) + "\n" + tailwind;
  const markup = html + "\n" + components;
  const choices = siteCss + "\n" + noStyle(html) + "\n" + tailwind + "\n" + (components.match(CLASS_ATTRS) ?? []).join("\n");
  const checks: PinCheck[] = [];
  const mk = (id: string, label: string, issue: string | null): void => void checks.push(issue ? { id, label, ok: false, issue } : { id, label, ok: true });

  // 1. the pinned palette is what the page resolves to
  const want: Record<Role, string> = { bg: pin.palette.bg, surface: pin.palette.surface, text: pin.palette.text, muted: pin.palette.muted, accent: pin.palette.accent, border: pin.palette.border };
  const off: string[] = [];
  const literal = (hex: string): number => (siteText.match(new RegExp(hex, "gi")) ?? []).length;
  for (const role of ["bg", "text", "accent"] as Role[]) {
    const got = effective(vars, [...NAMES[role]]);
    if (got) {
      if (deltaE2000(got, want[role]) > 3) off.push(`${ROLE_TEXT[role]} is ${got} but the pinned ${ROLE_TEXT[role]} is ${want[role]}`);
    } else if (literal(want[role]) === 0) off.push(`the pinned ${ROLE_TEXT[role]} ${want[role]} is not used anywhere`);
  }
  mk("palette_applied", "Pinned palette applied", off.length ? `Use the pinned palette: ${off.join("; ")}. Set it in the :root variables and use them.` : null);

  // 2. the tokens are used, not only declared (a CSS variable, or the pinned value written into a class, a style or the Tailwind config)
  const uses = (siteText.match(/var\(\s*--(?:bg|surface|text|muted|accent|border|on-accent|color-[a-z-]+)\b/g) ?? []).length;
  const lits = Object.values(want).reduce((n, h) => n + literal(h), 0);
  mk("tokens_used", "Pinned tokens used", uses >= 6 || lits >= 4 ? null : `The page barely uses the pinned colours (${uses} uses of the variables, ${lits} literal values). Style the page with var(--bg), var(--surface), var(--text), var(--muted), var(--accent) and var(--border).`);

  // 3. no colours of its own beyond the pinned ones and plain greys
  const outsideRoot = choices.replace(/(?::root|@theme)[^{]*\{[^}]*\}/g, "");
  const stray = new Set<string>();
  for (const m of outsideRoot.matchAll(HEXC)) {
    const h = norm(m[0]);
    const ok = hexToOklch(h).c < 0.02 || Object.values(want).concat(pin.palette.onAccent).some((w) => deltaE2000(h, w) < 6);
    if (!ok) stray.add(h);
  }
  mk("no_stray_colours", "No stray colours", stray.size > 6 ? `${stray.size} colours that are not in the pinned palette are written into the page (for example ${[...stray].slice(0, 3).join(", ")}). Use the pinned tokens, or tints made from them with color-mix().` : null);

  // 4. not the default look: cream ground, forest-green accent, serif headings (unless the product suits editorial type)
  const bg = effective(vars, [...NAMES.bg]) ?? want.bg;
  const ac = effective(vars, [...NAMES.accent]) ?? want.accent;
  const cv = hexToOklch(bg), av = hexToOklch(ac);
  const defaults: string[] = [];
  if (cv.l > 0.9 && cv.c > 0.012 && cv.h >= 60 && cv.h <= 105) defaults.push("a cream or parchment background");
  if (av.h >= 125 && av.h <= 175 && av.l < 0.6 && av.c > 0.05) defaults.push("a forest-green accent");
  // The families the headings are really given: every h1/h2/hero rule's own declaration (a variable is looked up), else the heading variable,
  // and, in components, a heading carrying Tailwind's font-serif.
  const asFamily = (v: string): string => {
    const r = /^var\(\s*(--[A-Za-z0-9_-]+)/.exec(v.trim());
    return r ? vars.get(r[1]!) ?? "" : v;
  };
  const ruled = [...siteCss.matchAll(/(?:^|[}\s,])(?:h1|h2|\.hero|\.display)[^{]*\{[^}]*font-family\s*:\s*([^;}]+)/gi)].map((m) => asFamily(m[1]!));
  const headFonts = ruled.length ? ruled : [vars.get("--font-heading") ?? vars.get("--font-display") ?? ""];
  const isSerif = (f: string): boolean => f.length > 0 && (fontKind(f) === "serif" || /(^|[\s,'"])serif\b/i.test(f.replace(/sans-serif/gi, "")));
  const serifClass = /<h[12]\b[^>]*class(?:Name)?\s*=\s*["'{`][^"'`]*\bfont-serif\b/i.test(markup);
  if (!pin.look.allowSerif && (headFonts.some(isSerif) || serifClass)) defaults.push("serif headings");
  mk("default_look", "Not the default look", defaults.length ? `The page falls back on ${defaults.join(" and ")}, which this project's look replaces. Use the pinned palette and ${pin.pairing.heading} for headings.` : null);

  // 5. the pinned type
  const typeText = (tokens + "\n" + siteText).toLowerCase();
  const typeOk = typeText.includes(pin.pairing.heading.toLowerCase()) || typeText.includes(pin.pairing.body.toLowerCase()) || /var\(\s*--font-(heading|body)/.test(typeText);
  mk("type_applied", "Pinned type applied", typeOk ? null : `Neither ${pin.pairing.heading} nor ${pin.pairing.body} is used. Set font-family from var(--font-heading) and var(--font-body) (see design-system/tokens.css).`);

  // 6. the section patterns were used (marked on the sections built from them)
  const used = pin.patterns.filter((p) => new RegExp(`data-pattern\\s*=\\s*["'{]+${p.id}["'}]`).test(markup));
  const need = Math.min(2, pin.patterns.length);
  mk("recipe_used", "Section patterns used", used.length >= need ? null : `Only ${used.length} of the ${pin.patterns.length} pinned section patterns are marked with data-pattern. Adapt at least ${need} (${pin.patterns.map((p) => p.id).join(", ")}) and put data-pattern="<id>" on each section built from one.`);
  return checks;
}

// ---------------------------------------------------------------------------------------------------------------- the local log

/** Where the general review keeps its tally of which checks fired. Next to the global config; YIMPIM_UI_PIN_LOG moves it. */
export const pinLogFile = (): string => process.env.YIMPIM_UI_PIN_LOG || path.join(path.dirname(globalConfigPath()), "ui-pin-checks.jsonl");
const LOG_KEEP = 500;

/**
 * Notes the outcome of one review: when, which palette, and each check passed or failed. No project name, path or file content is kept, so the
 * log says how the checks behave, not what anyone built. Best-effort: a log that cannot be written never stops a review.
 */
export function recordPinChecks(root: string, checks: readonly PinCheck[], file: string = pinLogFile(), designDir = "design-system"): void {
  try {
    const pin = readPin(path.join(root, designDir));
    if (!pin || checks.length === 0) return;
    const line = JSON.stringify({ at: new Date().toISOString(), palette: pin.palette.id, results: Object.fromEntries(checks.map((c) => [c.id, c.ok])) });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    lines.push(line);
    fs.writeFileSync(file, lines.slice(-LOG_KEEP).join("\n") + "\n", { mode: 0o600 });
  } catch {
    // nor may this
  }
}

export interface PinCheckReport {
  reviews: number;
  /** For each check: how many of the reviews it failed in, and the share. */
  checks: Record<string, { failed: number; rate: number }>;
}

/** How often each check failed over the logged reviews: the evidence for deciding which, if any, should become a hard failure. */
export function pinCheckReport(file: string = pinLogFile()): PinCheckReport {
  const rows: Record<string, boolean>[] = [];
  try {
    for (const l of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      try {
        const j = JSON.parse(l);
        if (j && typeof j.results === "object" && j.results) rows.push(j.results as Record<string, boolean>);
      } catch {
        // a damaged line is skipped
      }
    }
  } catch {
    // no log yet
  }
  const ids = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return { reviews: rows.length, checks: Object.fromEntries(ids.map((id) => { const failed = rows.filter((r) => r[id] === false).length; return [id, { failed, rate: rows.length ? +(failed / rows.length).toFixed(3) : 0 }]; })) };
}

export { PIN_FILE };
