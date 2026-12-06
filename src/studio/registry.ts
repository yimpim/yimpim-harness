/**
 * Which venture owns which name. All ventures share one set of service accounts, and every resource (the Pages project, Worker, database, Paddle product) is named for the
 * venture, so two ventures with the same name would overwrite each other. A name is claimed by the product folder that planned it first; a different folder asking for it is
 * refused. The record sits in the person's own folder (beside the secrets), never inside a project.
 */
import fs from "node:fs";
import path from "node:path";

export interface RegistryEntry {
  dir: string;
  firstPlanned: string;
}

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export class Registry {
  constructor(readonly file: string) {}

  private read(): Record<string, RegistryEntry> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, RegistryEntry>;
    } catch {
      return {};
    }
  }

  owner(name: string): RegistryEntry | undefined {
    return this.read()[name];
  }

  /** Claims the name for a folder; the same folder may plan it again. Returns a problem when another folder holds it. */
  claim(name: string, dir: string): string | undefined {
    const all = this.read();
    const have = all[name];
    if (have && !same(have.dir, dir)) return `The name ${name} already belongs to the venture in ${have.dir}. Its resources would be overwritten: choose another name in ${path.join(dir, "studio.json")}.`;
    if (!have) {
      all[name] = { dir: path.resolve(dir), firstPlanned: new Date().toISOString() };
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(all, null, 2));
    }
    return undefined;
  }
}
