import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { saveJson } from "./save.ts";
import type { Change, TaskState } from "./types.ts";

const UNSEEN = 60_000;
const SAME = 15_000;
const KEEP = 90 * 24 * 3_600_000;
const MAX = 50;

type Saved = Record<string, Change[]>;

export const changesFile = (stateDir: string, plansRoot: string) =>
  join(stateDir, `changes-${createHash("sha256").update(plansRoot).digest("hex").slice(0, 12)}.json`);

// The state changes of tasks that this server saw. STATE.md itself holds no times.
export class Changes {
  path: string;
  #seen = new Map<string, TaskState>();
  #lookedAt = 0;
  #saved: Saved;

  constructor(stateDir: string, plansRoot: string) {
    this.path = changesFile(stateDir, plansRoot);
    this.#saved = load(this.path);
  }

  get(taskId: string): Change[] {
    return this.#saved[taskId] ?? [];
  }

  // A change found after a pause, such as a sleep or a restart, has no known time and is left out.
  look(states: Map<string, TaskState>, now: number): void {
    const fresh = now - this.#lookedAt <= UNSEEN;
    this.#lookedAt = now;
    const changed = [...states].filter(([id, state]) => (this.#seen.get(id) ?? state) !== state);
    this.#seen = states;
    if (fresh && changed.length) this.#record(changed, now);
  }

  #record(changed: [string, TaskState][], now: number): void {
    // Another copy of the server can write the same file.
    const all = { ...this.#saved, ...load(this.path) };
    for (const [id, state] of changed) {
      const list = all[id] ?? [];
      const last = list.at(-1);
      if (last?.state === state && now - Date.parse(last.at) < SAME) continue;
      all[id] = [...list, { at: new Date(now).toISOString(), state }].slice(-MAX);
    }
    this.#saved = Object.fromEntries(Object.entries(all).filter(([, list]) => now - Date.parse(list.at(-1)?.at ?? "") < KEEP));
    saveJson(this.path, this.#saved);
  }
}

const STATES = new Set(["main", "stage", "done", "review", "building", "blocked", "ready", "waiting"]);

function load(path: string): Saved {
  try {
    const all = Object.entries(JSON.parse(readFileSync(path, "utf8")) as Saved);
    const good = (c: Change) => STATES.has(c?.state) && Number.isFinite(Date.parse(c.at));
    return Object.fromEntries(all.map(([id, list]) => [id, list.filter(good).map(({ at, state }) => ({ at, state }))]));
  } catch {
    return {};
  }
}
