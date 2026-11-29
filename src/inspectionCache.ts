/**
 * What the Planner has already inspected in the current task. A corrective or re-planning pass is a fresh model conversation, so
 * it is handed the file contents again; this keeps them for the whole task (every earlier pass, not only the last one) and reads
 * each file range from disk once, reading it again only if the file has changed. A new task starts empty.
 */
import fs from "node:fs";
import path from "node:path";

type Range = { start?: number; end?: number };

const rangeKey = (r: Range): string => `${r.start ?? ""}-${r.end ?? ""}`;
/** At most this many files are carried forward, the most recently inspected ones. */
const MAX_CACHED_FILES = 24;

export class InspectionCache {
  private taskId: string | undefined;
  private files = new Map<string, Map<string, Range>>();
  private texts = new Map<string, { stamp: string; text: string }>();

  /** Starts empty whenever the task changes. */
  forTask(taskId: string): this {
    if (taskId !== this.taskId) {
      this.taskId = taskId;
      this.files.clear();
      this.texts.clear();
    }
    return this;
  }

  record(inspectedFiles: string[], inspectedRanges: Map<string, Range[]>): void {
    for (const file of inspectedFiles) {
      const ranges = this.files.get(file) ?? new Map<string, Range>();
      const seen = inspectedRanges.get(file) ?? [];
      // No recorded range means the whole file was what was looked at (a symbol lookup).
      for (const r of seen.length > 0 ? seen : [{}]) ranges.set(rangeKey(r), r);
      this.files.delete(file);
      this.files.set(file, ranges);
    }
    while (this.files.size > MAX_CACHED_FILES) this.files.delete(this.files.keys().next().value!);
  }

  /** The prompt section holding everything inspected so far in this task; "" when nothing was. */
  async section(repoRoot: string, read: (file: string, start?: number, end?: number) => Promise<string>): Promise<string> {
    const sections: string[] = [];
    for (const [file, ranges] of this.files) {
      let stamp: string;
      try {
        const st = fs.statSync(path.join(repoRoot, file));
        stamp = `${st.mtimeMs}:${st.size}`;
      } catch {
        continue; // gone since it was read
      }
      // A whole-file read already holds every range of it.
      const wanted: Range[] = ranges.has(rangeKey({})) ? [{}] : [...ranges.values()];
      const chunks: string[] = [];
      for (const r of wanted) {
        const key = `${file}#${rangeKey(r)}`;
        let held = this.texts.get(key);
        if (!held || held.stamp !== stamp) {
          try {
            held = { stamp, text: await read(file, r.start, r.end) };
          } catch {
            continue;
          }
          this.texts.set(key, held);
        }
        chunks.push(held.text);
      }
      if (chunks.length > 0) sections.push(`--- ${file} ---\n${chunks.join("\n")}`);
    }
    if (sections.length === 0) return "";
    return (
      `Files you already inspected earlier in this task (current contents below), so do NOT call read_file on these again; ` +
      `only open a file not shown here if you genuinely need one:\n\n${sections.join("\n\n")}\n\n`
    );
  }
}
