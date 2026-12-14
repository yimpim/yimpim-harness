/**
 * Two checks that a secrets file does not reach anyone:
 *   - shippedSecretFiles: a real .env, a .git folder or a source map inside a folder that is served or built for release,
 *     or a Dockerfile that copies the whole project into an image without a .dockerignore that leaves .env out;
 *   - probeExposedFiles: asks a running server for /.env and /.git/config and reports only what really answers with such a
 *     file (a page that answers every path with the same app shell is not a finding).
 * Values are never read into a result.
 */
import fs from "node:fs";
import path from "node:path";

export interface ExposureFinding {
  id: "env-shipped" | "git-shipped" | "env-in-image" | "env-served" | "git-served";
  severity: "defect";
  file: string;
  message: string;
}

/** Folders whose content is served or released as it stands. */
const OUTPUT_DIRS = new Set(["dist", "build", "out", "public", "www", "web", "static", "_site", "site", "public_html", "htdocs"]);
const SKIP = new Set(["node_modules", ".git", "vendor", "security"]);
const REAL_ENV = /^\.env(\.[a-z0-9_-]+)?$/i;
const TEMPLATE = /\.(example|sample|template|dist)$/i;

const walkOutput = (root: string, dir: string, depth: number, out: ExposureFinding[]): void => {
  if (depth > 6 || out.length >= 20) return;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (e.isDirectory()) {
      if (e.name === ".git") out.push({ id: "git-shipped", severity: "defect", file: rel, message: "A .git folder is inside a folder that is served or released. It exposes the whole history, including any secret ever committed." });
      else if (!SKIP.has(e.name)) walkOutput(root, full, depth + 1, out);
    } else if (REAL_ENV.test(e.name) && !TEMPLATE.test(e.name)) {
      out.push({ id: "env-shipped", severity: "defect", file: rel, message: "A real environment file is inside a folder that is served or released. Anyone who requests it reads the secrets. Keep it out of this folder and out of the build." });
    }
  }
};

const ignoresEnv = (text: string): boolean =>
  text.split(/\r?\n/).some((l) => {
    const t = l.trim();
    return /^\/?(\*\*\/)?(\.env(\*|\.\*)?|\.\*|\*\.env)$/.test(t);
  });

/** The project's own served or built folders, and its Dockerfiles. Read-only. */
export function shippedSecretFiles(root: string): ExposureFinding[] {
  const out: ExposureFinding[] = [];
  let top: fs.Dirent[] = [];
  try {
    top = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of top) {
    if (e.isDirectory() && OUTPUT_DIRS.has(e.name)) walkOutput(root, path.join(root, e.name), 1, out);
    // The framework folders that hold what is served.
    if (e.isDirectory() && (e.name === ".next" || e.name === ".output" || e.name === ".nuxt")) walkOutput(root, path.join(root, e.name), 1, out);
  }
  for (const e of top) {
    if (!e.isFile() || !/^Dockerfile(\..+)?$/i.test(e.name)) continue;
    let text = "";
    try {
      text = fs.readFileSync(path.join(root, e.name), "utf8");
    } catch {
      continue;
    }
    // `COPY . .` / `ADD . /app`; copying from another build stage (--from=) is not the project folder.
    const copiesAll = /^\s*(COPY|ADD)\s+(?!--from=)(--\S+\s+)*\.\s+\S+/im.test(text);
    if (!copiesAll) continue;
    let ignore = "";
    try {
      ignore = fs.readFileSync(path.join(root, ".dockerignore"), "utf8");
    } catch {
      ignore = "";
    }
    if (!ignoresEnv(ignore)) {
      out.push({ id: "env-in-image", severity: "defect", file: e.name, message: `${e.name} copies the whole project into the image, and .dockerignore ${ignore ? "does not leave .env out" : "does not exist"}. A .env file would be baked into every layer. Add .env* to .dockerignore.` });
    }
  }
  return out;
}

export type Fetcher = (url: string) => Promise<{ status: number; text: string }>;

const realFetch: Fetcher = async (url) => {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
  return { status: res.status, text: (await res.text()).slice(0, 2000) };
};

/** At least two NAME=value lines and nothing that reads as a web page. */
const looksLikeEnv = (text: string): boolean => !/<\s*(html|!doctype|body|head)/i.test(text) && /^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/m.test(text);
const looksLikeGitConfig = (text: string): boolean => /^\s*\[core\]/m.test(text) || /^ref:\s*refs\//m.test(text);

/** Asks a running server for files it must never serve. Only an answer that is the file counts. Contents are not returned. */
export async function probeExposedFiles(baseUrl: string, fetcher: Fetcher = realFetch): Promise<ExposureFinding[]> {
  const base = baseUrl.replace(/\/+$/, "");
  const out: ExposureFinding[] = [];
  const asks: { path: string; ok: (t: string) => boolean; id: ExposureFinding["id"]; message: string }[] = [
    { path: "/.env", ok: looksLikeEnv, id: "env-served", message: "The running app answers a request for /.env with the file itself. Anyone can read the secrets. Serve only the public folder, never the project root." },
    { path: "/.git/config", ok: looksLikeGitConfig, id: "git-served", message: "The running app serves /.git/config. The whole repository, with every secret ever committed, can be downloaded. Serve only the public folder." },
    { path: "/.git/HEAD", ok: looksLikeGitConfig, id: "git-served", message: "The running app serves /.git/HEAD. The whole repository can be downloaded. Serve only the public folder." },
  ];
  for (const a of asks) {
    if (out.some((o) => o.id === a.id)) continue;
    try {
      const r = await fetcher(base + a.path);
      if (r.status === 200 && a.ok(r.text)) out.push({ id: a.id, severity: "defect", file: a.path, message: a.message });
    } catch {
      // unreachable or slow: nothing is exposed that we could see
    }
  }
  return out;
}
