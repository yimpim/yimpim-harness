/**
 * The audit log: one line for every call the studio makes to a service, or is refused. Append-only, kept next to the secrets in the person's home folder, with every stored
 * secret masked before a line is written. Arguments that point at a secret are logged as the pointer, never the value.
 */
import fs from "node:fs";
import path from "node:path";
import { mask } from "./secrets.js";

export interface AuditEntry {
  at: string;
  provider: string;
  op: string;
  /** "ok" ran; "planned" a dry run, nothing changed; "denied" refused, with why. */
  outcome: "ok" | "planned" | "denied" | "failed";
  reason?: string;
  args?: unknown;
  costUsd?: number;
}

export class AuditLog {
  constructor(readonly file: string, private readonly secrets: () => readonly string[] = () => []) {}

  record(e: Omit<AuditEntry, "at"> & { at?: string }): void {
    const line = mask(JSON.stringify({ ...e, at: e.at ?? new Date().toISOString() }), this.secrets());
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, line + "\n");
  }

  entries(): AuditEntry[] {
    try {
      return fs.readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditEntry);
    } catch {
      return [];
    }
  }
}
