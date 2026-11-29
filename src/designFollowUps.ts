/**
 * When the design system has just been made inside a roadmap, the work it leaves (the icon set, the empty, loading and error
 * states, the app icon and logo) becomes a checklist inside the design unit, not units that inflate the roadmap.
 */
import { addDeliverables, designUnitOf, loadRoadmap, progress, saveRoadmap, type UnitDraft } from "./roadmap.js";

export const DESIGN_AREA = "Design";

/** The follow-up units for a design system that was just made: what it names, plus the two every app needs. */
export function designFollowUps(made: { summary: string; files: string[] }): UnitDraft[] {
  const mentionsIcons = /icon/i.test(made.summary) || made.files.some((f) => /icon/i.test(f));
  const drafts: UnitDraft[] = [];
  if (mentionsIcons) {
    drafts.push({
      title: "Icon set",
      area: DESIGN_AREA,
      summary: "Add the icon set the design system names and use it for every icon in the app, so icons look like one family.",
      buildsUi: false,
      acceptance: ["The icon set named in design-system/ is installed or added", "Every icon in the app comes from it"],
    });
  }
  drafts.push(
    {
      title: "Empty, loading and error states",
      area: DESIGN_AREA,
      summary: "Design and build what a person sees when there is nothing yet, while something loads, and when something goes wrong, following the design system.",
      buildsUi: true,
      acceptance: ["Every list or screen that can be empty has a designed empty state", "Loading and error states look like the rest of the app"],
    },
    {
      title: "App icon and logo",
      area: DESIGN_AREA,
      summary: "Make the app icon and logo (the design route), from design-system/BRIEF.md and the design system, unless the person already gave one.",
      buildsUi: false,
      acceptance: ["An app icon exists in every size the platforms need", "The logo matches the design system's colours"],
    }
  );
  return drafts;
}

/**
 * Attaches them as deliverables of the design unit (the one being built), never as units of their own, so the roadmap counts
 * only real work. Returns how many were added: 0 with no roadmap, a finished one, or when they are already listed.
 */
export function addDesignFollowUps(repoRoot: string, made: { summary: string; files: string[] }): number {
  const rm = loadRoadmap(repoRoot);
  if (!rm) return 0;
  const p = progress(rm);
  if (p.total > 0 && p.done === p.total) return 0;
  const unit = designUnitOf(rm);
  if (!unit) return 0;
  const added = addDeliverables(unit, designFollowUps(made).map((d) => ({ title: d.title, summary: d.summary ?? "" })));
  if (added > 0) saveRoadmap(repoRoot, rm);
  return added;
}
