// In-memory GitHub reader for the spike. Only two hosts, text only, size-capped, nothing written to disk.
const HOSTS = new Set(["api.github.com", "raw.githubusercontent.com"]);
const TEXT = /\.(md|json|jsonl|css|html|tsx|ts|jsx|mdx)$/i;

export async function get(url, { max = 400_000, accept, bytes } = {}) {
  const u = new URL(url);
  if (!HOSTS.has(u.hostname)) throw new Error("host not allowed: " + u.hostname);
  let res = await fetch(url, { redirect: "manual", headers: { "user-agent": "design-pattern-spike", ...(accept ? { accept } : {}), ...(bytes ? { range: `bytes=${bytes[0]}-${bytes[1]}` } : {}) } });
  for (let hop = 0; res.status >= 300 && res.status < 400 && hop < 2; hop++) {
    const to = new URL(res.headers.get("location") ?? "", url);
    if (!HOSTS.has(to.hostname)) throw new Error("redirect to a host that is not allowed: " + to.hostname);
    res = await fetch(to, { redirect: "manual", headers: { "user-agent": "design-pattern-spike" } });
  }
  if (res.status >= 300 && res.status < 400) throw new Error("too many redirects");
  if (!res.ok) throw new Error(url + " -> " + res.status);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (!bytes && len > max * 4) throw new Error("too large: " + len);
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function tree(owner, repo, ref = "HEAD") {
  const j = JSON.parse(await get(`https://api.github.com/repos/${owner}/${repo}/git/trees/${ref}?recursive=1`, { max: 60_000_000 }));
  return { truncated: !!j.truncated, entries: (j.tree ?? []).filter((e) => e.type === "blob").map((e) => ({ path: e.path, size: e.size })) };
}

export const raw = (owner, repo, ref, p, o) => get(`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${p.split("/").map(encodeURIComponent).join("/")}`, o);
export const isText = (p) => TEXT.test(p);

export async function contents(owner, repo, dir) {
  const j = JSON.parse(await get(`https://api.github.com/repos/${owner}/${repo}/contents/${dir}`, { max: 2_000_000 }));
  return j.map((e) => ({ name: e.name, size: e.size, type: e.type }));
}
