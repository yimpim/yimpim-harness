/**
 * The business profile: who the person selling a product is, kept in ~/.yimpim/profile.json (mode 0600, outside every repo). It exists for one purpose: `studio plan` writes
 * these values into the product's /terms, /privacy and /refund pages in plain Node code. No file outside src/studio reads it, and nothing here is ever put into a prompt for a model
 * (a test checks that nothing outside src/studio imports this file). Showing the profile never prints a value, only which fields are set.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { insideProject, isLocked, lockdown } from "./secrets.js";

export interface Profile {
  legal_name: string;
  business_type: string;
  mailing_address: string;
  city_region_postal: string;
  country: "CA" | "US";
  governing_law: string;
  support_email: string;
  privacy_email: string;
}

export const PROFILE_FIELDS = ["legal_name", "business_type", "mailing_address", "city_region_postal", "country", "governing_law", "support_email", "privacy_email"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export const COUNTRY_NAME: Record<Profile["country"], string> = { CA: "Canada", US: "the United States" };

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)*[.][A-Za-z]{2,}$/;
// values go into markdown and then HTML: one line, nothing that changes the markup, no template syntax
const PLAIN = /^[^\r\n<>[\]`*{}\\]{2,160}$/;

const QUESTION: Record<ProfileField, string> = {
  legal_name: "Legal name (the person or company that sells)",
  business_type: "Business type (e.g. sole proprietorship, corporation)",
  mailing_address: "Mailing address (street)",
  city_region_postal: "City, region and postal code",
  country: "Country (CA or US)",
  governing_law: "Governing law (e.g. Province of Ontario, Canada)",
  support_email: "Support email",
  privacy_email: "Privacy email",
};

/** Where the profile lives (YIMPIM_HOME replaces the home folder, for tests). */
export function profilePath(home: string = process.env.YIMPIM_HOME || os.homedir()): string {
  return path.join(home, ".yimpim", "profile.json");
}

/** What is wrong with each field, by name; an empty list means the profile is complete. The values themselves are never part of a message. */
export function profileProblems(p: Partial<Record<ProfileField, unknown>>): string[] {
  const bad: string[] = [];
  for (const f of PROFILE_FIELDS) {
    const v = p[f];
    if (v === undefined || v === "") bad.push(`${f} is missing`);
    else if (f === "country") {
      if (v !== "CA" && v !== "US") bad.push("country must be CA or US");
    } else if (f === "support_email" || f === "privacy_email") {
      if (typeof v !== "string" || !EMAIL.test(v)) bad.push(`${f} must be an email address`);
    } else if (typeof v !== "string" || !PLAIN.test(v.trim())) bad.push(`${f} must be 2 to 160 characters on one line, without < > [ ] * { } or backticks`);
  }
  return bad;
}

/** Reads the profile. Null when there is no file; throws with the field names (never the values) when it is incomplete. */
export function readProfile(file: string = profilePath()): Profile | null {
  if (!fs.existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file} is not valid JSON. Run: yimpim studio profile`);
  }
  const bad = profileProblems((raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>);
  if (bad.length) throw new Error(`${file} has problems:\n- ${bad.join("\n- ")}\nRun: yimpim studio profile`);
  const o = raw as Profile;
  return Object.fromEntries(PROFILE_FIELDS.map((f) => [f, typeof o[f] === "string" ? (o[f] as string).trim() : o[f]])) as unknown as Profile;
}

/** Writes the profile for its owner alone. Refuses a place inside a git repo or project, where it could be committed. */
export function writeProfile(p: Profile, file: string = profilePath()): void {
  const bad = profileProblems(p as unknown as Record<string, unknown>);
  if (bad.length) throw new Error(`The profile has problems:\n- ${bad.join("\n- ")}`);
  const inside = insideProject(file);
  if (inside) throw new Error(`${file} is inside a project (${inside}). The profile must live outside every repo.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(PROFILE_FIELDS.map((f) => [f, typeof p[f] === "string" ? p[f].trim() : p[f]])), null, 2) + "\n", { mode: 0o600 });
  lockdown(tmp);
  fs.renameSync(tmp, file);
  lockdown(file);
}

/** Whether the profile is a file only its owner can read. */
export function profileLocked(file: string = profilePath()): boolean {
  return fs.existsSync(file) && isLocked(file);
}

const FLAGS: Record<string, ProfileField> = {
  "--legal-name": "legal_name",
  "--business-type": "business_type",
  "--address": "mailing_address",
  "--city": "city_region_postal",
  "--country": "country",
  "--governing-law": "governing_law",
  "--support-email": "support_email",
  "--privacy-email": "privacy_email",
};

/**
 * `yimpim studio profile [--json] [--legal-name ... --country CA ...]`: with a terminal, asks for each missing or changed field (Enter keeps the current value); without one,
 * or with --json, it is a check that lists which fields are set and exits 1 when something is missing. Fields given as flags are saved without asking.
 */
export async function profileCommand(args: string[], file: string = profilePath()): Promise<number> {
  const json = args.includes("--json");
  const given: Partial<Record<ProfileField, string>> = {};
  for (let i = 0; i < args.length; i++) {
    const f = FLAGS[args[i]!];
    if (f) given[f] = args[++i] ?? "";
  }
  let current: Partial<Profile> = {};
  try {
    current = readProfile(file) ?? {};
  } catch (err) {
    if (!json) console.log(`[warn] ${(err as Error).message.split("\n")[0]}`);
    try {
      current = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      current = {};
    }
  }
  let next: Partial<Record<ProfileField, unknown>> = { ...current, ...given };
  const interactive = !json && Boolean(process.stdin.isTTY && process.stdout.isTTY) && Object.keys(given).length === 0;
  if (interactive) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      for (const f of PROFILE_FIELDS) {
        const have = next[f] ? ` [${String(next[f])}]` : "";
        const a = (await rl.question(`${QUESTION[f]}${have}: `)).trim();
        if (a) next[f] = f === "country" ? a.toUpperCase() : a;
      }
    } finally {
      rl.close();
    }
  } else if (typeof next.country === "string") next = { ...next, country: next.country.toUpperCase() };
  const problems = profileProblems(next);
  const changed = Object.keys(given).length > 0 || interactive;
  if (!problems.length && changed) {
    try {
      writeProfile(next as unknown as Profile, file);
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  const set = PROFILE_FIELDS.filter((f) => next[f] !== undefined && next[f] !== "");
  const stored = fs.existsSync(file);
  const ready = stored && !problems.length;
  if (json) console.log(JSON.stringify({ file, stored, ready, locked: profileLocked(file), set, problems }, null, 2));
  else {
    console.log(`Profile: ${file}`);
    console.log(ready ? `[ok]   complete (${set.length} fields). Values stay on this machine and are never sent to a model.` : `[FAIL] ${problems.join("; ") || "no profile yet"}`);
    if (!ready && !interactive) console.log("Run `yimpim studio profile` in a terminal, or pass --legal-name, --business-type, --address, --city, --country, --governing-law, --support-email, --privacy-email.");
  }
  return ready ? 0 : 1;
}
