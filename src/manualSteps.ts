/** The project's list of things the person still has to do, and taking one off it or putting it back. */
interface Step {
  step: string;
}

/** A client may only have the first 2,000 characters of a step's text. */
const same = (a: string, b: string): boolean => a.slice(0, 2_000) === b.slice(0, 2_000);

/** True when the list changed. A removed step is kept in `removed` so it can be put back. */
export function markStep<S extends Step>(memory: { pendingManualSteps: S[]; liveRules: string[] }, removed: Map<string, S>, text: string, done: boolean): boolean {
  const note = (step: string) => `${step} — already done, confirmed by the user. Do not re-flag.`;
  if (done) {
    const found = memory.pendingManualSteps.find((s) => same(s.step, text));
    if (!found) return false;
    memory.pendingManualSteps = memory.pendingManualSteps.filter((s) => s !== found);
    removed.set(text.slice(0, 2_000), found);
    // A thing to look at is not a fact about the project; only real steps are remembered as done.
    if (!found.step.startsWith("Check yourself:")) memory.liveRules = [...memory.liveRules, note(found.step)];
    return true;
  }
  const was = removed.get(text.slice(0, 2_000));
  if (!was) return false;
  removed.delete(text.slice(0, 2_000));
  memory.pendingManualSteps = [...memory.pendingManualSteps, was];
  memory.liveRules = memory.liveRules.filter((rule) => rule !== note(was.step));
  return true;
}
