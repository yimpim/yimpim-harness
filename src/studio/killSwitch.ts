/**
 * The kill switch: one file whose presence stops every call to every service at once, checked before each call. A phone sets it (and can clear it); revoking also removes the
 * stored tokens from this computer.
 */
import fs from "node:fs";
import path from "node:path";

export class KillSwitch {
  constructor(private readonly file: string) {}

  engage(reason = "stopped by the person"): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), reason }));
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
  }

  /** Why calls are stopped, or nothing when they are not. */
  engaged(): string | undefined {
    try {
      const r = JSON.parse(fs.readFileSync(this.file, "utf8")) as { reason?: string };
      return r.reason ?? "stopped";
    } catch {
      return fs.existsSync(this.file) ? "stopped" : undefined;
    }
  }
}
