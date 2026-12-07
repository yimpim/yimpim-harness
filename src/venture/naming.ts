/**
 * Naming conventions: the rules a venture's name must follow, kept in ~/.yimpim/naming.json (every field optional; what is left out takes the default). They are written into the
 * Inventor's prompt, checked again in code (`checkName` in identity.ts uses the same check, so a rename follows them too), and decide which domains are looked up.
 * Picking among the Inventor's candidates is code, not a model: of the names that follow the rules, the one whose primary domain (the first tld) is free comes first.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type NameStyle = "compound" | "single-word" | "any";

export interface Conventions {
  maxWords: number;
  maxLength: number;
  bannedTerms: string[];
  style: NameStyle;
  /** The domains to look up for each name, the first being the one that matters most. */
  tlds: string[];
}

export const DEFAULT_CONVENTIONS: Conventions = { maxWords: 2, maxLength: 18, bannedTerms: ["ai", "gpt", "buddy", "ninja", "hub"], style: "compound", tlds: [".com", ".app"] };

export function namingPath(home: string = process.env.YIMPIM_HOME || os.homedir()): string {
  return path.join(home, ".yimpim", "naming.json");
}

/** What is wrong with a conventions file, by field. */
export function conventionProblems(c: Partial<Record<keyof Conventions, unknown>>): string[] {
  const bad: string[] = [];
  const int = (v: unknown, lo: number, hi: number): boolean => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  if (c.maxWords !== undefined && !int(c.maxWords, 1, 5)) bad.push("maxWords must be a whole number from 1 to 5");
  if (c.maxLength !== undefined && !int(c.maxLength, 4, 40)) bad.push("maxLength must be a whole number from 4 to 40");
  if (c.bannedTerms !== undefined && (!Array.isArray(c.bannedTerms) || c.bannedTerms.some((t) => typeof t !== "string" || !/^[a-z0-9]{1,20}$/i.test(t)))) bad.push("bannedTerms must be a list of plain words");
  if (c.style !== undefined && c.style !== "compound" && c.style !== "single-word" && c.style !== "any") bad.push('style must be "compound", "single-word" or "any"');
  if (c.tlds !== undefined && (!Array.isArray(c.tlds) || c.tlds.length === 0 || c.tlds.length > 6 || c.tlds.some((t) => typeof t !== "string" || !/^[.][a-z]{2,24}$/.test(t)))) bad.push('tlds must be 1 to 6 endings like ".com"');
  return bad;
}

/** The conventions in force: the file's fields over the defaults. A missing file is the defaults; a broken one is the defaults and says why. */
export function readNaming(file: string = namingPath()): { conventions: Conventions; problems: string[] } {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
  } catch (err) {
    return { conventions: { ...DEFAULT_CONVENTIONS }, problems: fs.existsSync(file) ? [`${file} could not be read (${(err as Error).message}); the defaults are used.`] : [] };
  }
  const problems = conventionProblems(raw);
  if (problems.length) return { conventions: { ...DEFAULT_CONVENTIONS }, problems: [`${file}: ${problems.join("; ")}. The defaults are used.`] };
  return {
    conventions: {
      maxWords: (raw.maxWords as number | undefined) ?? DEFAULT_CONVENTIONS.maxWords,
      maxLength: (raw.maxLength as number | undefined) ?? DEFAULT_CONVENTIONS.maxLength,
      bannedTerms: ((raw.bannedTerms as string[] | undefined) ?? DEFAULT_CONVENTIONS.bannedTerms).map((t) => t.toLowerCase()),
      style: (raw.style as NameStyle | undefined) ?? DEFAULT_CONVENTIONS.style,
      tlds: (raw.tlds as string[] | undefined) ?? DEFAULT_CONVENTIONS.tlds,
    },
    problems: [],
  };
}

/** The words of a name: split at spaces, dashes and inside CamelCase. */
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
/** The spaced or dashed parts of a name, which is what `maxWords` counts (a CamelCase blend is one word). */
const partsOf = (name: string): string[] => name.split(/[\s-]+/).filter(Boolean);
const humps = (s: string): number => (s.replace(/[^A-Za-z]/g, "").match(/[A-Z]/g) ?? []).length;

/** Where a name breaks the rules, in words a person can read; an empty list means it follows them. */
export function namingProblems(name: string, c: Conventions): string[] {
  const bad: string[] = [];
  const clean = name.replace(/\s+/g, " ").trim();
  const parts = partsOf(clean);
  if (parts.length > c.maxWords) bad.push(`it has ${parts.length} words and the limit is ${c.maxWords}`);
  if (clean.length > c.maxLength) bad.push(`it is ${clean.length} characters and the limit is ${c.maxLength}`);
  const words = wordsOf(clean);
  const squashed = words.join("");
  for (const t of c.bannedTerms) {
    const term = t.toLowerCase();
    // a short term only counts as a word of its own (so "ai" does not ban "Mainframe"); a longer one counts anywhere
    if (term.length >= 5 ? squashed.includes(term) : words.includes(term)) bad.push(`it uses the banned term "${t}"`);
  }
  const blended = parts.length === 1 && humps(parts[0]!) >= 2;
  if (c.style === "single-word" && (parts.length !== 1 || blended)) bad.push("it must be a single word");
  if (c.style === "compound" && parts.length < 2 && !blended) bad.push("it must be a compound of two words (like ScrapFiler or Scrap Filer)");
  return bad;
}

/** The domain label a name would use: letters and digits only, lower case. */
export const domainLabel = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The rules, as the paragraph added to the Inventor's prompt. */
export function namingPrompt(c: Conventions): string {
  return (
    `NAMING RULES (a program checks every name): at most ${c.maxWords} word${c.maxWords === 1 ? "" : "s"} and ${c.maxLength} characters; ` +
    (c.style === "compound" ? "a compound of two words, written like ScrapFiler or Scrap Filer; " : c.style === "single-word" ? "a single invented or real word; " : "") +
    `never use these words: ${c.bannedTerms.join(", ") || "(none)"}. ` +
    `The name's domain matters: a name whose ${c.tlds[0]} address is already registered is much less useful, so prefer names that are unlikely to be taken, and give "nameAlternatives" for every idea: two other names that follow the same rules, in case the first one's domain is taken.`
  );
}
