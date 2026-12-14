/**
 * The paths in `git status --porcelain=v1` output. The two status columns are read by pattern, not by position: output that has been
 * trimmed loses the leading space of an unstaged first line, and cutting three characters then took the first letter of its path.
 */
export function dirtyPathsOf(porcelain: string): string[] {
  const paths: string[] = [];
  for (const line of porcelain.split(/\r?\n/)) {
    const entry = /^\s*[MTADRCU?!]{1,2}\s+(.+?)\s*$/.exec(line)?.[1];
    if (!entry) continue;
    // A rename or copy reads "old -> new": both names belong to the change.
    for (const part of entry.split(" -> ")) paths.push(part.replace(/^"|"$/g, ""));
  }
  return paths;
}
