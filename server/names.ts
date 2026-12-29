// Keeps the short name of each agent, so it stays the same when other agents come and go.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstFree, roleNames } from "./role.ts";
import { saveJson } from "./save.ts";
import type { Agent } from "./types.ts";

const KEEP = 5000;

// told: the small model had its say, so the name is final.
type Given = { short: string; told: boolean };

export class Names {
  #file: string;
  #given: Map<string, Given>;
  #changed = false;

  constructor(stateDir: string) {
    this.#file = join(stateDir, "names.json");
    this.#given = load(this.#file);
  }

  // Names the agents of one workstream, oldest first. `wish` is what the small model proposes; it counts once.
  assign(own: Agent[], leads: (a: Agent) => boolean, wish: (a: Agent) => string | undefined): void {
    const taken = new Set<string>();
    const left: Agent[] = [];
    for (const a of own) {
      const short = this.#given.get(a.id)?.short;
      if (!short || taken.has(short.toLowerCase())) left.push(a);
      else taken.add((a.short = short).toLowerCase());
    }
    for (const a of left) {
      a.short = firstFree(roleNames(a, leads(a)), taken);
      taken.add(a.short.toLowerCase());
      this.#set(a.id, { short: a.short, told: this.#given.get(a.id)?.told ?? false });
    }
    for (const a of own) {
      const role = wish(a);
      if (!role || leads(a) || this.#given.get(a.id)?.told) continue;
      if (!taken.has(role.toLowerCase())) {
        taken.delete(a.short.toLowerCase());
        taken.add((a.short = role).toLowerCase());
      }
      this.#set(a.id, { short: a.short, told: true });
    }
  }

  #set(id: string, given: Given): void {
    this.#given.set(id, given);
    this.#changed = true;
  }

  // Another copy of the board can write the same file, so its names for other agents stay.
  save(): void {
    if (!this.#changed) return;
    this.#changed = false;
    for (const [id, g] of load(this.#file)) if (!this.#given.has(id)) this.#given.set(id, g);
    this.#given = new Map([...this.#given].slice(-KEEP));
    saveJson(this.#file, Object.fromEntries(this.#given));
  }
}

function load(path: string): Map<string, Given> {
  try {
    const all = Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, Given>);
    return new Map(all.filter(([, g]) => typeof g?.short === "string" && g.short && g.short.length <= 60).map(([id, g]) => [id, { short: g.short, told: g.told === true }]));
  } catch {
    return new Map();
  }
}
