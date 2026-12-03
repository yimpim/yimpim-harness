import path from "node:path";
import { allProducts } from "../uiData.js";
import { HISTORY_FILE, briefLines, loadBank, masterSection, pinFiles, pinOf, readRecent, recordLook, selectDirections, selectLook, PIN_FILE, type Bank, type BankDirection, type Look, type Surface } from "../uiBank.js";
import { globalConfigPath } from "../globalConfig.js";
import type { Idea } from "./funnel.js";

/**
 * A venture's look: each idea that is built gets a palette, a type pairing and a set of section patterns from the UI bank, chosen here (by code,
 * seeded) before its build starts, so that ideas built in the same run, and ventures run one after another, do not end up looking alike.
 * The pin is written into the idea's own folder; the builder reads it and the Build Judge holds the build to it.
 */

/** Words an idea might use, and the product row that suits them best. Every id is checked against products.json by a test. */
export const PRODUCT_HINTS: [RegExp, string][] = [
  [/\b(analytics|metrics|dashboard|kpi|reporting|insights?)\b/i, "analytics-dashboard"],
  [/\b(invoice|invoicing|billing|accounting|ledger|bookkeeping|payroll|tax(es)?)\b/i, "financial-dashboard"],
  [/\b(compliance|regulat\w*|permit|filing|manifest|audit|inspection|certificat\w*)\b/i, "b2b-service"],
  [/\b(portfolio|freelance designer|personal site)\b/i, "portfolio-personal"],
  [/\b(game|gaming|esports|player|leaderboard)\b/i, "gaming"],
  [/\b(course|lesson|tutor\w*|learn\w*|curriculum|quiz)\b/i, "online-course-e-learning"],
  [/\b(shop|store|e-?commerce|catalog(ue)?|checkout|merchant)\b/i, "e-commerce"],
  [/\b(restaurant|menu|recipe|kitchen|food|cafe)\b/i, "restaurant-food-service"],
  [/\b(clinic|patient|medical|health|therapy)\b/i, "medical-clinic"],
  [/\b(real estate|property|landlord|tenant|listing)\b/i, "real-estate-property"],
  [/\b(docs?|documentation|knowledge base|wiki|handbook)\b/i, "knowledge-base-documentation"],
  [/\b(ai|chatbot|assistant|copilot|llm)\b/i, "ai-chatbot-platform"],
  [/\b(developer|api|sdk|cli|code|devops)\b/i, "design-system-component-library"],
  [/\b(magazine|newsletter|publication|journal|editorial)\b/i, "magazine-blog"],
  [/\b(photograph\w*|studio|wedding)\b/i, "photography-studio"],
  [/\b(crypto|wallet|defi|fintech|payments?)\b/i, "fintech-crypto"],
  [/\b(marketplace|buy and sell|peer)\b/i, "marketplace-p2p"],
  [/\b(team|collaborat\w*|workspace|project management|task)\b/i, "remote-work-collaboration-tool"],
];

/** The product row an idea is closest to, or the usual one for how it earns money. */
export function matchProduct(idea: Pick<Idea, "name" | "oneLiner" | "audience" | "monetizationModel">): string {
  const ids = new Set(allProducts().map((p) => p.id));
  const text = `${idea.name} ${idea.oneLiner} ${idea.audience}`;
  for (const [re, id] of PRODUCT_HINTS) if (re.test(text) && ids.has(id)) return id;
  return idea.monetizationModel === "licensed_tool" ? "productivity-tool" : "saas-general";
}

export const defaultVentureHistory = (): string => path.join(path.dirname(globalConfigPath()), HISTORY_FILE);

export interface PickedLook {
  look: Look;
  /** Files to write into the idea's design-system folder, relative to it. */
  files: Record<string, string>;
  /** What to add to BRIEF.md (the builder's first read) and to design-system/BRIEF.md (what the design step is told to follow). */
  brief: string;
}

export interface LookService {
  /** The look for one idea. `used` are the looks already given to other ideas in this run, so this one is chosen to differ from them. */
  pick(idea: Idea, run: string, used: readonly Look[]): PickedLook | null;
}

// ------------------------------------------------------------------------------------------------ the design judge

/** What each kind of moat asks of the look's mood: a compliance product wants to read as safe, a workflow tool as precise. */
const MOAT_MOODS: [RegExp, string[]][] = [
  [/\b(compliance|regulat\w*|audit|certif\w*|secur\w*|privacy|legal|trust\w*)\b/i, ["trustworthy", "serious", "calm", "clear"]],
  [/\b(workflow|automat\w*|integrat\w*|api|data|speed|fast|accura\w*|template\w*|calculat\w*)\b/i, ["precise", "technical", "clean", "modern"]],
  [/\b(communit\w*|network|marketplace|members?|social)\b/i, ["friendly", "approachable", "optimistic"]],
  [/\b(brand|design|craft|creative|beautiful|taste)\b/i, ["premium", "expressive", "soft"]],
];
const SAAS_TAGS = ["billing-toggle", "3-tier", "usage-based", "comparison", "social-proof", "logos", "testimonials", "enterprise"];
const LICENSED_TAGS = ["licence", "one-time", "free-preview", "key-entry", "unlock", "gate", "offer"];

export interface Fit {
  score: number;
  why: string;
}

/**
 * How well one of the three directions serves what the idea sells: sections made for its model (a licence card and a free-preview split for a
 * licensed tool; tiers, a billing toggle and proof for a subscription), tags that echo its moat, and a mood that suits what the moat is. Plain code,
 * so choosing costs nothing and gives the same answer twice. The first direction (the best fit for the request) wins ties.
 */
export function commercialFit(bank: Bank, idea: Pick<Idea, "monetizationModel" | "valueMoat">, d: BankDirection): Fit {
  const cards = d.look.patterns.flatMap((id) => bank.patterns.filter((c) => c.id === id));
  const model = idea.monetizationModel;
  const wanted = model === "licensed_tool" ? LICENSED_TAGS : SAAS_TAGS;
  const made = cards.filter((c) => c.models.includes(model) && !c.models.includes("general")).length;
  const hits = new Set(cards.flatMap((c) => c.tags.filter((t) => wanted.includes(t))));
  const sells = cards.some((c) => (model === "licensed_tool" ? c.tags.includes("licence") : c.slot === "pricing"));
  const moat = (idea.valueMoat ?? "").toLowerCase();
  const palette = bank.palettes.find((p) => p.id === d.look.palette);
  const mood = new Set((palette?.mood ?? "").toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const wantedMoods = new Set(MOAT_MOODS.filter(([re]) => re.test(moat)).flatMap(([, m]) => m));
  const moodHits = [...wantedMoods].filter((m) => mood.has(m));
  const echo = new Set(cards.flatMap((c) => c.tags).filter((t) => t.length > 3 && moat.includes(t.replace(/-/g, " "))));
  const score =
    Math.min(2, 0.8 * made) + Math.min(2, 0.4 * hits.size) + (sells ? 1 : -1.5) + Math.min(1.5, 0.5 * moodHits.length) + Math.min(0.8, 0.4 * echo.size) + (d.n === 1 ? 0.3 : 0);
  const bits = [
    made > 0 ? `${made} section${made > 1 ? "s" : ""} made for a ${model === "licensed_tool" ? "licensed tool" : "subscription"}` : "",
    sells ? (model === "licensed_tool" ? "a licence block" : "a pricing block") : "no place to sell",
    moodHits.length ? `a ${moodHits.slice(0, 2).join(", ")} mood for its moat` : "",
  ].filter(Boolean);
  return { score: Math.round(score * 100) / 100, why: bits.join("; ") };
}

/** The strongest direction for the idea. Ties go to the earlier (better request fit). */
export function judgeDirections(bank: Bank, idea: Pick<Idea, "monetizationModel" | "valueMoat">, dirs: BankDirection[]): { index: number; fits: Fit[] } {
  const fits = dirs.map((d) => commercialFit(bank, idea, d));
  let index = 0;
  fits.forEach((f, i) => {
    if (f.score > fits[index]!.score + 1e-9) index = i;
  });
  return { index, fits };
}

export function ventureLooks(o: { bank?: Bank; historyFile?: string; surface?: Surface } = {}): LookService {
  return {
    pick(idea, run, used) {
      const bank = o.bank ?? loadBank();
      const file = o.historyFile ?? defaultVentureHistory();
      const input = {
        seed: `${run}|${idea.id}`,
        productId: matchProduct(idea),
        surface: idea.surface ?? o.surface ?? "responsive",
        model: idea.monetizationModel,
        domain: `${idea.name} ${idea.oneLiner} ${idea.audience}`,
        recent: [...used, ...readRecent(file)],
      } as const;
      // Three distinct directions; the design judge takes the one that best serves how this idea earns and what protects it.
      const dirs = selectDirections(bank, input);
      let look: Look | null;
      if (dirs) {
        const { index, fits } = judgeDirections(bank, idea, dirs);
        const w = dirs[index]!;
        const others = dirs.filter((_, i) => i !== index).map((d) => `${d.n}. ${d.card.why}`).join(" ");
        look = { ...w.look, chosen: { n: w.n, of: dirs.length, role: w.role, why: `${w.card.why} Judged best for a ${idea.monetizationModel === "licensed_tool" ? "licensed tool" : "subscription"} (${fits[index]!.score}): ${fits[index]!.why || "closest fit"}. Others: ${others}`.slice(0, 900) } };
      } else look = selectLook(bank, input);
      if (!look) return null;
      const pin = pinOf(bank, look);
      if (!pin) return null;
      recordLook(file, look);
      const files = pinFiles(bank, pin);
      return { look, files, brief: `\n## Look (pinned)\n${briefLines(pin)}\n` };
    },
  };
}

export { PIN_FILE, masterSection };
