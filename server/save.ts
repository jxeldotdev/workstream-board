import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Writes a private file in one step, so a crash or another reader never sees half of it.
export function saveJson(path: string, value: unknown): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const next = `${path}.${process.pid}`;
    writeFileSync(next, JSON.stringify(value), { mode: 0o600 });
    renameSync(next, path);
  } catch {
    console.error(`Workstream board: could not save ${path}`);
  }
}
