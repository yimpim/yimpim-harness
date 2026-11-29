/**
 * A command that only reads text from named files in the project, none of which holds a secret, needs no security vote: there is
 * nothing it can change, and nothing it can show that a model may not see. Deliberately narrow. Anything not recognised here, and
 * any doubt, goes to the judges as before.
 */
import fs from "node:fs";
import path from "node:path";
import { compileBlockedPatterns, isSensitiveName, DEFAULT_BLOCKED_FILE_PATTERNS } from "./sensitivePaths.js";
import { scrubCredentials } from "./redact.js";
import type { ReviewOutcome, ReviewRequest } from "./commandReview.js";

const MAX_BYTES = 1_000_000;
/** Shell syntax and variable expansion: the command runs without a shell, but nothing that looks like either is waved through. */
const SHELL_LIKE = /[|<>&;`$\r\n!^]|%[^%\s]+%/;
const BINARY_EXTENSIONS = ["", ".exe", ".cmd", ".bat", ".com", ".ps1"];

/** Files that commonly hold credentials, besides the project's blocked patterns. */
const SECRET_NAMES =
  /^(\.npmrc|\.netrc|\.pypirc|\.git-credentials|local\.properties|google-services\.json|googleservice-info\.plist|config\.ya?ml|yimpim\.ya?ml|.*secret.*|.*\.tfvars|.*\.tfstate)$/i;
const SECRET_FOLDERS = /(^|\/)(\.git|\.agent|\.yimpim|\.ssh|\.aws|\.gnupg)(\/|$)/i;

/** Credential-shaped text in a file's contents. */
const SECRET_TEXT: RegExp[] = [
  /PRIVATE KEY-----/,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bsk-(or-|ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/,
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]{16,}/,
  /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /(api[_-]?key|secret|passw(or)?d|passwd|token|private[_-]?key|authorization|bearer)["']?\s*[:=]\s*["']?[A-Za-z0-9_\-/+=.]{12,}/i,
  /:\/\/[^\s:/@]+:[^\s@/]+@/,
];

/** The files a recognised read command would read, or undefined when the command is not one of them or uses anything unexpected. */
function filesRead(tool: string, args: string[]): string[] | undefined {
  const rest: string[] = [];
  let patternGiven = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (tool === "findstr") {
      if (!arg.startsWith("/")) rest.push(arg);
      else if (/^\/c:/i.test(arg)) patternGiven = true;
      else if (!/^\/[rnixvlbemop]$/i.test(arg)) return undefined;
    } else if (tool === "grep" || tool === "egrep" || tool === "fgrep") {
      if (!arg.startsWith("-")) rest.push(arg);
      else if (arg === "-e") {
        patternGiven = true;
        i++;
      } else if (/^-[ABC]$/.test(arg) && /^\d+$/.test(args[i + 1] ?? "")) i++;
      else if (!/^-([niEFwcvlohHx]+|[ABC]\d+)$/.test(arg)) return undefined;
    } else if (tool === "head" || tool === "tail") {
      if (!arg.startsWith("-")) rest.push(arg);
      else if (/^-[nc]$/.test(arg) && /^\d+$/.test(args[i + 1] ?? "")) i++;
      else if (!/^-[nc]?\d+$/.test(arg)) return undefined;
    } else if (tool === "wc") {
      if (!arg.startsWith("-")) rest.push(arg);
      else if (!/^-[lwcm]+$/.test(arg)) return undefined;
    } else {
      if (!arg.startsWith("-")) rest.push(arg);
      else if (!(tool === "cat" && arg === "-n")) return undefined;
    }
  }
  const searches = tool === "findstr" || tool === "grep" || tool === "egrep" || tool === "fgrep";
  const files = searches && !patternGiven ? rest.slice(1) : rest;
  return files.length > 0 ? files : undefined;
}

const TOOLS = new Set(["findstr", "grep", "egrep", "fgrep", "head", "tail", "wc", "cat", "type"]);

function holdsNoSecret(full: string, relative: string, blocked: RegExp[]): boolean {
  const name = relative.split("/").pop() ?? relative;
  if (SECRET_FOLDERS.test(relative) || SECRET_NAMES.test(name) || isSensitiveName(relative, blocked) || isSensitiveName(relative)) return false;
  const stat = fs.statSync(full);
  if (!stat.isFile() || stat.size > MAX_BYTES) return false;
  const text = fs.readFileSync(full, "utf8");
  if (text.includes("\0")) return false;
  if (Object.keys(scrubCredentials(text).hits).length > 0) return false;
  return !SECRET_TEXT.some((re) => re.test(text));
}

/** An allowed outcome for a plain read of secret-free project files, else undefined (the judges decide). */
export function plainRead(req: ReviewRequest, blockedPatterns: string[] = DEFAULT_BLOCKED_FILE_PATTERNS): ReviewOutcome | undefined {
  // Anything the command policy flagged, or code the reviewer must be shown, is for the judges.
  if ((req.notes?.length ?? 0) > 0 || (req.show?.length ?? 0) > 0) return undefined;
  const [program, ...args] = req.argv;
  if (!program || /[\\/]/.test(program)) return undefined;
  const tool = program.toLowerCase().replace(/\.exe$/, "");
  if (!TOOLS.has(tool) || req.argv.some((a) => SHELL_LIKE.test(a))) return undefined;
  try {
    // A program of the same name in the project would run instead of the system's.
    for (const dir of [req.cwd, req.repoRoot, path.join(req.repoRoot, "node_modules", ".bin")]) {
      if (BINARY_EXTENSIONS.some((ext) => fs.existsSync(path.join(dir, tool + ext)) && fs.statSync(path.join(dir, tool + ext)).isFile())) return undefined;
    }
    const files = filesRead(tool, args);
    if (!files) return undefined;
    const root = fs.realpathSync(req.repoRoot);
    const blocked = compileBlockedPatterns(blockedPatterns);
    for (const file of files) {
      if (/[*?]/.test(file)) return undefined;
      const full = fs.realpathSync(path.resolve(req.cwd, file));
      const relative = path.relative(root, full).replace(/\\/g, "/");
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !holdsNoSecret(full, relative, blocked)) return undefined;
    }
    return { allow: true, why: `it only reads ${files.join(", ")} in the project, which holds no secrets (no vote needed)` };
  } catch {
    return undefined;
  }
}
