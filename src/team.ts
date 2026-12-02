/**
 * The default team (one line-up of models, role by role), what each role does in plain words, and the rule for pictures:
 * they use the role's everyday models when those can see, and borrow the Verifier's only for one that cannot.
 * The defaults are written by setup when a person chooses them; they never change a config on their own.
 */
import type { Persona } from "./models.js";

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const GEMINI = "google/gemini-3.8-flash";
const MINI = "openai/gpt-5.4-mini";
const LUNA = "openai/gpt-6-luna-pro";

export const DEFAULT_TEAM: Partial<Record<Persona, string[]>> = {
  discovery: [FLASH, GEMINI],
  planner: [GEMINI, MINI],
  editor: [FLASH, "particle-ai/particle-1"],
  repair: [FLASH, GEMINI],
  verifier: [FLASH, GEMINI],
  repairPlanner: [GEMINI, LUNA],
  intake: [FLASH, GEMINI],
  advisor: [FLASH, GEMINI],
  setup: [FLASH, GEMINI],
  designer: [FLASH, MINI, "z-ai/glm-5.3-flash", "openai/gpt-5.6-luna", GEMINI, "qwen/qwen3-coder"],
  designerVision: [FLASH, GEMINI, "qwen/qwen3.7-plus", LUNA],
  security: ["google/gemini-4-hydrogen", LUNA],
  logoImage: ["openai/gpt-image-2.6-sunburst"],
  logoTrace: ["openai/gpt-6.2-sol"],
};

/** How a role is shown: what it does, when it runs, and whether it is a part of another role. */
export interface RoleAbout {
  does: string;
  when: string;
  /** "main" is a role of its own; the others are one part of `parent`. */
  slot: "main" | "picture" | "paint" | "trace" | "hidden";
  parent?: Persona;
  /** Whether pictures reach this role. */
  pictures: "never" | "sometimes" | "always";
}

const main = (does: string, when: string, pictures: RoleAbout["pictures"]): RoleAbout => ({ does, when, slot: "main", pictures });
const part = (parent: Persona, slot: RoleAbout["slot"], does: string): RoleAbout => ({ does, when: "", slot, parent, pictures: "never" });

export const ROLE_ABOUT: Record<Persona, RoleAbout> = {
  intake: main("Sorts your request and explains questions in plain words.", "Runs on everything you type. Its double-check of what already exists uses the Planner's model.", "never"),
  discovery: main("Reads your code to find what matters.", "Runs before a plan is made.", "sometimes"),
  advisor: main("Answers your questions without changing code.", "Runs when you ask a question.", "sometimes"),
  planner: main("Writes the plan and the roadmap.", "Runs once or twice per task.", "sometimes"),
  repairPlanner: main("Works out why a fix is stuck.", "Runs only when work stalls.", "never"),
  editor: main("Writes the code.", "Does most of the work, so most of the cost.", "sometimes"),
  setup: main("Installs and sets up the project.", "Runs when something is missing.", "never"),
  repair: main("Fixes what failed.", "Runs when a build or a check fails.", "sometimes"),
  verifier: main("Checks the result and looks at screenshots.", "Runs after each phase.", "always"),
  designerVision: main("Looks at screens and designs and says what is wrong.", "Runs after design work.", "always"),
  designer: main("Chooses the look and draws logo ideas.", "Runs for design and logo requests.", "never"),
  security: main("Reviews risky changes and commands.", "Runs for sensitive work.", "never"),
  judges: main("Several models vote on whether a command is safe; all must agree.", "Left empty, they are picked from your Security, Planner and Repair models.", "never"),
  discoveryVision: part("discovery", "picture", "Used when the task has a picture."),
  editorVision: part("editor", "picture", "Used when the task has a picture."),
  repairVision: part("repair", "picture", "Used when the task has a picture."),
  verifierVision: part("verifier", "picture", "Used for screenshots."),
  existence: part("intake", "hidden", "First look at what already exists, unless Intake has its own model."),
  logoImage: part("designer", "paint", "Draws the logo board and the large redraw. Without one, logos are drawn the simple way."),
  logoTrace: part("designer", "trace", "Rebuilds the chosen logo as SVG."),
  scout: part("planner", "hidden", "Venture Studio: checks each idea's business case against real posts and searches."),
  inventor: part("planner", "hidden", "Venture Studio: finds the small software ideas from real posts."),
};

const PICTURE_PAIRS: [Persona, Persona][] = [
  ["discoveryVision", "discovery"],
  ["editorVision", "editor"],
  ["repairVision", "repair"],
  ["verifierVision", "verifier"],
];

type Chains = Partial<Record<Persona, string[] | undefined>>;

/**
 * The picture chain for each role that has none of its own: its everyday models, with a model that cannot see swapped for
 * one of the Verifier's that can. `sees` answers undefined when it is not known, and then nothing is filled for that role.
 */
export function picturePairs(models: Chains, sees: (id: string) => boolean | undefined): Chains {
  const out: Chains = {};
  for (const [vision, base] of PICTURE_PAIRS) {
    if (models[vision]?.length) continue;
    const everyday = models[base]?.length ? models[base]! : base === "repair" ? models.editor : undefined;
    if (!everyday?.length || everyday.some((id) => sees(id) === undefined)) continue;
    const standIns = (models.verifier ?? []).filter((id) => sees(id) === true);
    const chain = everyday.map((id) => (sees(id) ? id : standIns[0])).filter((id): id is string => Boolean(id));
    if (chain.length > 0) out[vision] = [...new Set(chain)];
  }
  return out;
}

// What was filled in memory: it is never written to a config, and a client is told these are unset.
const filled = new Set<Persona>();
export const isFilled = (role: Persona): boolean => filled.has(role);

/** Fill the unset picture chains in the running config, replacing any filled before (the everyday models may have changed). */
export function applyPicturePairs(models: Chains, sees: (id: string) => boolean | undefined): void {
  for (const role of filled) models[role] = undefined;
  filled.clear();
  for (const [role, chain] of Object.entries(picturePairs(models, sees)) as [Persona, string[]][]) {
    models[role] = chain;
    filled.add(role);
  }
}

/** A person set this role themselves, so it is theirs from now on. */
export const keepRole = (role: Persona): void => void filled.delete(role);

/** A rough cost mark from the price of a million tokens out. */
export function costMark(completionPerM: number | null): string {
  if (completionPerM === null) return "?";
  return completionPerM <= 1.5 ? "$" : completionPerM <= 5 ? "$$" : "$$$";
}
