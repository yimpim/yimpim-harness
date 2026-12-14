/** Tokens and cost per model, for one worker. Model names are whatever the calls used; nothing here assumes any. */
export interface ModelSpend {
  model: string;
  tokens: number;
  costUsd?: number;
}

/** Add one list into another, matching by model. */
export function mergeModelSpend(into: ModelSpend[], add: readonly ModelSpend[] = []): ModelSpend[] {
  for (const entry of add) {
    const found = into.find((m) => m.model === entry.model);
    if (!found) {
      into.push({ ...entry });
      continue;
    }
    found.tokens += entry.tokens;
    if (entry.costUsd !== undefined) found.costUsd = (found.costUsd ?? 0) + entry.costUsd;
  }
  return into;
}

/** What a worker used itself: everything recorded while it ran, less what the workers nested inside it used. */
export function ownModelSpend(
  ran: Record<string, { total: number; cost: number; costKnown: boolean }>,
  nested: readonly ModelSpend[] = []
): ModelSpend[] {
  const out: ModelSpend[] = [];
  for (const [model, bucket] of Object.entries(ran)) {
    const child = nested.find((m) => m.model === model);
    const tokens = Math.max(0, bucket.total - (child?.tokens ?? 0));
    const cost = Math.max(0, bucket.cost - (child?.costUsd ?? 0));
    if (tokens === 0 && cost === 0) continue;
    out.push({ model, tokens, ...(bucket.costKnown ? { costUsd: cost } : {}) });
  }
  return out.sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.tokens - a.tokens);
}
