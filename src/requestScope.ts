/**
 * Two things a request must not be taken to mean. The documents this program writes about a project describe what it decided
 * before: they are not the person's specification unless the person names the file. And a request for a new look asks for
 * something the code does not have, so there is nothing to look for in it.
 */
import { isGeneratedDocPath } from "./staticQa.js";

export function isOwnDocument(rel: string): boolean {
  const p = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  return isGeneratedDocPath(p) || p === "PROGRESS.md" || p.startsWith("security/");
}

const NEW_LOOK =
  /\bre-?design\w*|\bre-?styl\w*|\bre-?skin\w*|\bmoderni[sz]e\b|\bnew\s+(?:look|design|style)\b|\b(?:change|refresh|update|improve)\s+(?:the|its|this|our|my)\s+(?:look|design|styling)\b/i;

export function asksForNewLook(request: string): boolean {
  return NEW_LOOK.test(request);
}
