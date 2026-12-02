/**
 * Live OpenRouter model catalog.
 *
 * Model names are never hardcoded or validated against a baked-in list. The
 * catalog is fetched with the user's own key, so the choices offered are
 * exactly what that key can actually reach — and a slug can never be "wrong".
 */

import { DEFAULT_TEAM, ROLE_ABOUT } from "./team.js";
import { OPENROUTER_APP_HEADERS } from "./openrouter.js";

export interface CatalogModel {
  id: string;
  name: string;
  contextLength: number;
  /** USD per million prompt tokens; null when the price is variable. */
  promptCost: number | null;
  /** USD per million completion tokens; null when variable. */
  completionCost: number | null;
  supportsTools: boolean;
  supportsVision: boolean;
  /** Draws pictures. */
  paints?: boolean;
}

export type Persona =
  | "discovery"
  | "planner"
  | "editor"
  | "repair"
  | "verifier"
  | "discoveryVision"
  | "editorVision"
  | "repairVision"
  | "verifierVision"
  | "existence"
  | "repairPlanner"
  | "designer"
  | "designerVision"
  | "security"
  | "intake"
  | "advisor"
  | "setup"
  | "judges"
  | "logoImage"
  | "logoTrace"
  | "scout"
  | "inventor";

export interface PersonaNeeds {
  key: Persona;
  label: string;
  blurb: string;
  requiresTools: boolean;
  requiresVision: boolean;
  /** Roughly how much this role consumes, to guide cost choices. */
  volume: "low" | "high";
  /** The dedicated vision roles are opt-in — skippable in setup and in
   *  `/model`, unlike the four base roles every run actually needs. */
  optional?: boolean;
  /**
   * A role that takes a SET of models to rotate through (1 to `max`), not a [primary, backup] chain. Different
   * models propose and draw different logo concepts, because one model alone settles into one style.
   */
  multi?: { min: number; max: number };
  /** Left out of the first-run setup wizard (it is still in /model and on the phone): opt-in specialist roles. */
  advanced?: boolean;
  /** For an optional role that follows another one when unset: said in /model so "(unset)" is not a mystery. */
  fallsBackTo?: Persona;
  /** Its models draw pictures (they are listed apart, and cannot do any other job). */
  paints?: boolean;
  /** Offered only while this skill is switched on (config venture.enabled). It is still a real role everywhere else. */
  skill?: "venture";
}

/** The skills that are switched on. */
export interface SkillsOn {
  venture?: boolean;
}

/** The roles a person is offered: all of them except those that belong to a skill that is off. */
export function activePersonas(skills: SkillsOn = {}): PersonaNeeds[] {
  return PERSONAS.filter((p) => !p.skill || skills[p.skill] === true);
}

/** What /model shows for a role with no models of its own. */
export function unsetLabel(p: Pick<PersonaNeeds, "fallsBackTo">, labelOf: (key: Persona) => string): string {
  return p.fallsBackTo ? `(unset: uses ${labelOf(p.fallsBackTo)})` : "(unset)";
}

/** The wire shape of one role's description, so a phone can build its picker from what the desktop sends. */
export interface RoleInfoWire {
  role: Persona;
  label: string;
  blurb: string;
  /** May be cleared back to unset (set_model with an empty chain). */
  optional: boolean;
  /** A set of models (1 to max) rather than a [primary, backup] chain; null for a chain. */
  multi: { min: number; max: number } | null;
  needsTools: boolean;
  needsVision: boolean;
  volume: "low" | "high";
  /** What it does and when, whether it is part of another role, and the default team's models for it. */
  does?: string;
  when?: string;
  slot?: "main" | "picture" | "paint" | "trace" | "hidden";
  parent?: Persona;
  pictures?: "never" | "sometimes" | "always";
  default?: string[];
}

export const PERSONAS: PersonaNeeds[] = [
  {
    key: "discovery",
    label: "Discovery",
    blurb: "Explores the repo to build context. Needs tool calling.",
    requiresTools: true,
    requiresVision: false,
    volume: "low",
  },
  {
    key: "discoveryVision",
    label: "Discovery (Vision)",
    blurb:
      "Used instead of Discovery for a WHOLE exploration pass, only on a task with an attached image. " +
      "Optional — unconfigured just means Discovery never looks at the image, no warning.",
    requiresTools: true,
    requiresVision: true,
    volume: "low",
    optional: true,
  },
  {
    key: "planner",
    label: "Planner",
    blurb:
      "Writes the phase plan. No tools, one call per task — pick a vision-capable model (Vision) if you " +
      "plan to attach reference images; a single call is a much smaller cost than a whole Editor/Discovery " +
      "pass, so this role has no separate vision variant.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
  },
  {
    key: "editor",
    label: "Editor",
    blurb: "Writes the actual code. Needs tool calling. HIGHEST token volume.",
    requiresTools: true,
    requiresVision: false,
    volume: "high",
  },
  {
    key: "editorVision",
    label: "Editor (Vision)",
    blurb:
      "Used instead of Editor/Repair for the WHOLE phase, only on a task with an attached image (every " +
      "round of that phase reuses it, so pick this deliberately — it's usually pricier, never silently " +
      "mixed into your normal Editor chain). Unconfigured: the image only reaches the Planner, and you're " +
      "warned in the console rather than silently paying for or missing vision.",
    requiresTools: true,
    requiresVision: true,
    volume: "high",
    optional: true,
  },
  {
    key: "repair",
    label: "Repair",
    blurb:
      "Fixes defects QA found after Editor's diff. Needs tool calling. Diagnosing someone else's failure " +
      "from error text alone is a harder job than executing an already-clear plan, so this is worth a " +
      "stronger model than Editor even while Editor itself stays cheap. Optional — unconfigured just " +
      "reuses models.editor exactly, no warning.",
    requiresTools: true,
    requiresVision: false,
    volume: "high",
    optional: true,
  },
  {
    key: "repairVision",
    label: "Repair (Vision)",
    blurb:
      "Used instead of Repair for the WHOLE phase, only on a task with an attached image. Optional — " +
      "unconfigured just reuses models.editorVision (or models.repair/models.editor) exactly, no warning.",
    requiresTools: true,
    requiresVision: true,
    volume: "high",
    optional: true,
  },
  {
    key: "verifier",
    label: "Verifier",
    blurb: "QA's text-only checks (semantic diff review, etc). No image input needed here.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
  },
  {
    key: "verifierVision",
    label: "Verifier (Vision)",
    blurb:
      "QA's screenshot-driven checks (navigation, visual audit) — used on essentially every UI project's " +
      "normal QA pass, not just when you attach a reference image. Unconfigured: falls back to Verifier, " +
      "which must then support vision itself or these checks silently degrade.",
    requiresTools: false,
    requiresVision: true,
    volume: "low",
    optional: true,
  },
  {
    key: "existence",
    label: "Existence",
    blurb:
      "The first, cheaper look at whether what you asked for is already in the code (the \"what already exists\" check); " +
      "the Planner's model settles whatever it cannot. Optional: unset uses Discovery's models.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    fallsBackTo: "discovery",
  },
  {
    key: "repairPlanner",
    label: "Repair Planner",
    blurb:
      "Diagnoses a failed phase from the evidence before Repair edits anything: a short, bounded triage pass. " +
      "Worth a model that reasons well about failures. Optional: unset uses the Planner's models.",
    requiresTools: true,
    requiresVision: false,
    volume: "low",
    optional: true,
    fallsBackTo: "planner",
  },
  {
    key: "designer",
    label: "Designer",
    blurb:
      "The models that propose and draw logo and brand concepts, rotated so each concept comes from a different one " +
      "(one model alone drifts into one style). Pick 3 from different providers; strong coding and geometry skill " +
      "matters most, since they draw as SVG. Optional: unset uses the Planner's models.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    multi: { min: 1, max: 6 },
    advanced: true,
  },
  {
    key: "designerVision",
    label: "Designer Judge (Vision)",
    blurb:
      "Looks at the rendered concepts (light and dark, small, greyscale) and judges them. Pick at least 2 from " +
      "different providers so the judge is not the model that drew the mark. Optional: unset uses Verifier (Vision).",
    requiresTools: false,
    requiresVision: true,
    volume: "low",
    optional: true,
    multi: { min: 1, max: 4 },
    advanced: true,
  },
  {
    key: "security",
    label: "Security",
    blurb:
      "Threat models for sensitive tasks, the attacker-style review of risky changes, and /pentest. It runs rarely, " +
      "so a frontier model is worth the cost here. Optional: unset uses Verifier, then Planner.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
  },
  {
    key: "intake",
    label: "Intake",
    blurb: "Sorts your request, explains questions in plain words, and takes the first look at what already exists. Cheap and fast is enough. Optional: unset uses Discovery.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    fallsBackTo: "discovery",
  },
  {
    key: "scout",
    label: "Scout",
    blurb: "Venture Studio. Checks each idea's business case against real posts and searches. Optional: unset uses the Planner.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    fallsBackTo: "planner",
    skill: "venture",
  },
  {
    key: "inventor",
    label: "Inventor",
    blurb: "Venture Studio. Finds the small software ideas from real posts. Optional: unset uses the Planner. The build and its reviewers use the Editor, Judges and Verifier.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    fallsBackTo: "planner",
    skill: "venture",
  },
  {
    key: "advisor",
    label: "Advisor",
    blurb: "Answers your questions without changing code. Needs tool calling. Optional: unset uses Discovery.",
    requiresTools: true,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    fallsBackTo: "discovery",
  },
  {
    key: "setup",
    label: "Setup",
    blurb: "Works out why an install failed and how to fix it. Optional: unset uses Repair, then Editor.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    fallsBackTo: "repair",
  },
  {
    key: "judges",
    label: "Security Panel",
    blurb: "2 to 5 models that each judge whether a command is safe; all must agree. Pick different providers. Optional: unset picks from Security, Planner and Repair.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    multi: { min: 2, max: 5 },
  },
  {
    key: "logoImage",
    label: "Logo Artist",
    blurb: "An image model that draws a board of logo ideas and the one you pick. Costs per picture. Optional: unset, the Designer draws marks itself.",
    requiresTools: false,
    requiresVision: false,
    volume: "low",
    optional: true,
    advanced: true,
    paints: true,
  },
  {
    key: "logoTrace",
    label: "Logo Tracer",
    blurb: "Rebuilds the chosen logo picture as SVG. Must see images. Optional: unset uses the Designer Judge.",
    requiresTools: false,
    requiresVision: true,
    volume: "low",
    optional: true,
    advanced: true,
    fallsBackTo: "designerVision",
  },
];

export function roleInfoWire(skills: SkillsOn = {}): RoleInfoWire[] {
  return activePersonas(skills).map((p) => ({ role: p.key, label: p.label, blurb: p.blurb, optional: Boolean(p.optional), multi: p.multi ?? null, needsTools: p.requiresTools, needsVision: p.requiresVision, volume: p.volume, ...ROLE_ABOUT[p.key], default: DEFAULT_TEAM[p.key] ?? [] }));
}

/**
 * Why a chain is not acceptable for a role, or null. A normal role is a primary and an optional backup; a "multi"
 * role is a set of 1 to max different models. Empty is the "clear" request and is judged by the caller.
 */
export function chainProblem(persona: PersonaNeeds, chain: string[]): string | null {
  if (chain.some((id) => typeof id !== "string" || !id.trim())) return "A model id is empty.";
  if (new Set(chain).size !== chain.length) return "The same model is listed twice.";
  if (persona.multi) {
    if (chain.length > persona.multi.max) return `${persona.label} takes at most ${persona.multi.max} models.`;
    return null;
  }
  return chain.length > 2 ? `${persona.label} takes a primary and at most one backup.` : null;
}

/**
 * OpenRouter reports a negative price for router/auto models, meaning "varies by
 * whichever model gets picked". Treating that as a number makes them sort as the
 * cheapest thing available, which is badly misleading — so they are flagged as
 * variable-cost instead.
 */
function perMillion(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return n * 1_000_000;
}

/** The models that draw pictures, which the ordinary list leaves out. */
export async function fetchImageCatalog(apiKey: string): Promise<CatalogModel[]> {
  return (await fetchCatalog(apiKey, "?output_modalities=image")).map((m) => ({ ...m, paints: true }));
}

/** The list a role is picked from. */
export function catalogFor(apiKey: string, persona: Pick<PersonaNeeds, "paints">): Promise<CatalogModel[]> {
  return persona.paints ? fetchImageCatalog(apiKey) : fetchCatalog(apiKey);
}

export async function fetchCatalog(apiKey: string, query = ""): Promise<CatalogModel[]> {
  const res = await fetch(`https://openrouter.ai/api/v1/models${query}`, {
    headers: { authorization: `Bearer ${apiKey}`, ...OPENROUTER_APP_HEADERS },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`OpenRouter returned HTTP ${res.status}. Check your API key.`);
  }

  const body: any = await res.json();
  const rows: any[] = Array.isArray(body?.data) ? body.data : [];

  return rows
    .map((m): CatalogModel => {
      const params: string[] = Array.isArray(m?.supported_parameters) ? m.supported_parameters : [];
      const inputs: string[] =
        m?.architecture?.input_modalities ??
        (typeof m?.architecture?.modality === "string" ? m.architecture.modality.split("->")[0].split("+") : []);

      return {
        id: String(m?.id ?? ""),
        name: String(m?.name ?? m?.id ?? ""),
        contextLength: Number(m?.context_length ?? 0),
        promptCost: perMillion(m?.pricing?.prompt),
        completionCost: perMillion(m?.pricing?.completion),
        supportsTools: params.includes("tools") || params.includes("tool_choice"),
        supportsVision: inputs.some((i) => String(i).trim() === "image"),
      };
    })
    .filter((m) => m.id.length > 0)
    // `:batch` variants are queued through OpenRouter's separate batch API and
    // reject a normal synchronous chat completion outright (HTTP 404). YIMPIM
    // never does batch work — discovery, planning, editing and verification
    // all need an answer in the same call — so a batch endpoint can never
    // actually serve any role here and is excluded before a user ever sees it.
    .filter((m) => !m.id.endsWith(":batch"));
}

/** Models valid for a persona, cheapest first — the ordering that matters for tiering. */
export function candidatesFor(catalog: CatalogModel[], persona: PersonaNeeds): CatalogModel[] {
  // Variable-price router models sort last: their cost is unknowable up front,
  // so they must never appear as the "cheapest" recommendation.
  const rank = (m: CatalogModel): number =>
    m.promptCost === null || m.completionCost === null
      ? Number.POSITIVE_INFINITY
      : m.promptCost + m.completionCost;

  return catalog
    .filter((m) => Boolean(m.paints) === Boolean(persona.paints) && (!persona.requiresTools || m.supportsTools) && (!persona.requiresVision || m.supportsVision))
    .sort((a, b) => rank(a) - rank(b));
}

export function formatModel(m: CatalogModel): string {
  const cost =
    m.promptCost === null || m.completionCost === null
      ? "variable price"
      : m.promptCost === 0 && m.completionCost === 0
        ? "free"
        : `$${m.promptCost.toFixed(2)}/$${m.completionCost.toFixed(2)} per M in/out`;
  const ctx = m.contextLength >= 1000 ? `${Math.round(m.contextLength / 1000)}k ctx` : `${m.contextLength} ctx`;
  return `${m.id}  —  ${cost}, ${ctx}`;
}
