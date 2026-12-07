/**
 * An idea's name, kept apart from what identifies it. The slug (the folder name, the ledger rows, the floor, the hand-off link) never changes
 * after the idea is created; the name is only a label. Renaming changes the label everywhere it is shown at once and breaks nothing. The name
 * written into the built product (page titles, README, launch kit copy) is changed afterwards by an ordinary task that a person reviews.
 */
import fs from "node:fs";
import path from "node:path";
import { CANDIDATES_FILE, readCandidates } from "./candidates.js";
import type { NameCheck } from "./domains.js";
import { namingProblems, readNaming, type Conventions } from "./naming.js";

export const IDENTITY_FILE = path.join(".venture", "identity.json");

export interface Identity {
  slug: string;
  name: string;
  /** Every earlier name, oldest first. */
  renamedFrom: string[];
  at: string;
  /** Which domains were free when the name was chosen (see domains.ts). They describe the name inside them, which is not the current name after a rename. */
  domains?: NameCheck;
}

const SIMPLE = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** A name tidied for use: spaces collapsed and trimmed. */
export const tidyName = (name: string): string => name.replace(/\s+/g, " ").trim();

export type NameCheckResult = { ok: true; name: string } | { ok: false; reason: string };

/** Whether `name` may become this idea's name. `others` are the other ideas' names and slugs in the same venture. */
export function checkName(name: string, others: readonly string[], conventions?: Conventions): NameCheckResult {
  const clean = tidyName(name);
  if (clean.length < 2 || clean.length > 40) return { ok: false, reason: "A name is 2 to 40 characters." };
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._&'-]*$/.test(clean)) return { ok: false, reason: "Use letters, numbers, spaces and . _ & ' - only, starting with a letter or number." };
  if (!/[A-Za-z0-9]{2,}/.test(clean)) return { ok: false, reason: "A name needs at least two letters or numbers together." };
  const same = others.find((o) => SIMPLE(o) === SIMPLE(clean));
  if (same !== undefined) return { ok: false, reason: `"${same}" is already taken in this venture (names are compared ignoring case and spaces).` };
  const broken = conventions ? namingProblems(clean, conventions) : [];
  if (broken.length) return { ok: false, reason: `"${clean}" breaks the naming rules: ${broken.join("; ")}. (The rules are in ~/.yimpim/naming.json.)` };
  return { ok: true, name: clean };
}

/** Keeps what was looked up for an idea's name in its identity file, making the file if the idea has none yet. */
export function writeNameCheck(ideaDir: string, slug: string, check: NameCheck): void {
  const before = readIdentity(ideaDir);
  const identity: Identity = { slug, name: before?.name ?? check.name, renamedFrom: before?.renamedFrom ?? [], at: before?.at ?? check.checkedAt, domains: check };
  fs.mkdirSync(path.join(ideaDir, ".venture"), { recursive: true });
  fs.writeFileSync(path.join(ideaDir, IDENTITY_FILE), JSON.stringify(identity, null, 2));
}

export function readIdentity(ideaDir: string): Identity | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ideaDir, IDENTITY_FILE), "utf8")) as Identity;
    return raw && typeof raw.slug === "string" && typeof raw.name === "string" ? { ...raw, renamedFrom: Array.isArray(raw.renamedFrom) ? raw.renamedFrom.filter((x) => typeof x === "string") : [] } : null;
  } catch {
    return null;
  }
}

/** The files a rename would touch the text of, counted: every spelling of the old name in the product's own files. */
export function scanNameMentions(ideaDir: string, oldName: string): { files: number; mentions: number } {
  const spellings = [...new Set([oldName, oldName.toLowerCase(), oldName.toUpperCase(), oldName.replace(/\s+/g, ""), oldName.replace(/\s+/g, "-").toLowerCase()])].filter((s) => s.length >= 2);
  const skip = new Set(["node_modules", ".git", ".venture", ".agent", "security", "design-system"]);
  const text = /\.(html?|css|js|jsx|ts|tsx|json|md|txt|svg|csv)$/i;
  let files = 0;
  let mentions = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(p, depth + 1);
      } else if (text.test(e.name) && !/^(QA_REVIEW|PROGRESS|YIMPIM|BRIEF)\.md$/.test(e.name)) {
        try {
          const stat = fs.statSync(p);
          if (stat.size > 2_000_000) continue;
          const body = fs.readFileSync(p, "utf8");
          const n = spellings.reduce((a, s) => a + body.split(s).length - 1, 0);
          if (n > 0) {
            files++;
            mentions += n;
          }
        } catch {
          // an unreadable file is not counted
        }
      }
    }
  };
  walk(ideaDir, 0);
  return { files, mentions };
}

export type RenameResult = { ok: true; slug: string; name: string; previous: string; files: number; mentions: number } | { ok: false; reason: string };

/**
 * Changes an idea's name: in candidates.json (so every later view uses it) and in the idea's own identity file. The slug, the folder and
 * everything keyed by them stay as they are. Never touches a file inside the product; that is a separate, reviewed task.
 */
export function renameIdea(runDir: string, slug: string, newName: string): RenameResult {
  const saved = readCandidates(runDir);
  if (!saved) return { ok: false, reason: "That venture has no saved ideas to rename." };
  const cand = saved.candidates.find((c) => c.slug === slug);
  if (!cand) return { ok: false, reason: `There is no idea "${slug}" in this venture.` };
  const others = saved.candidates.filter((c) => c.slug !== slug).flatMap((c) => [c.name, c.slug]);
  const checked = checkName(newName, others, readNaming().conventions);
  if (!checked.ok) return checked;
  if (checked.name === cand.name) return { ok: false, reason: "That is already its name." };
  const ideaDir = path.join(runDir, slug);
  const previous = cand.name;
  cand.name = checked.name;
  cand.idea = { ...cand.idea, name: checked.name };
  fs.writeFileSync(path.join(runDir, CANDIDATES_FILE), JSON.stringify(saved, null, 2));
  if (fs.existsSync(ideaDir)) {
    const before = readIdentity(ideaDir);
    const identity: Identity = { slug, name: checked.name, renamedFrom: [...(before?.renamedFrom ?? []), previous], at: new Date().toISOString(), ...(before?.domains ? { domains: before.domains } : {}) };
    fs.mkdirSync(path.join(ideaDir, ".venture"), { recursive: true });
    fs.writeFileSync(path.join(ideaDir, IDENTITY_FILE), JSON.stringify(identity, null, 2));
  }
  const found = fs.existsSync(ideaDir) ? scanNameMentions(ideaDir, previous) : { files: 0, mentions: 0 };
  return { ok: true, slug, name: checked.name, previous, ...found };
}

/** The task that carries a rename into the product itself: the person reviews what it changes, as with any task. */
export function copyRenameTask(oldName: string, newName: string): string {
  return [
    `Rename the product from "${oldName}" to "${newName}" everywhere a visitor or a reader would see it: page titles and headings, the README, the landing page copy, any package name, and the launch kit text.`,
    "Keep every spelling consistent (capitalised, lower case and hyphenated forms). Do not change quotes copied from real posts, links to outside sources, or code that belongs to someone else.",
    "Show what you changed. Do not rename any folder or file path.",
  ].join(" ");
}
