// What the board found in the parts of large transcripts that it left out at first, so a restart does not read them again.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { maskDeep } from "./mask.ts";
import { saveJson } from "./save.ts";
import type { Time } from "./tail.ts";
import type { Named } from "./transcript.ts";

const VERSION = 1;
const STEP = 4 * 60_000; // less than the pause that ends a span
const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const MAX_FILES = 2000;
const MAX_ITEMS = 2000; // of one transcript

// The same file only grows, so what is known about the bytes from `from` to `to` stays right.
export type File = { path: string; ino: number; born: number; size: number; mtime: number };
export type Gap = File & { from: number; to: number; times: [at: number, offset: number][]; orders: Named[] };

export class Gaps {
  #file: string;
  #all: Map<string, Gap>;
  #changed = false;

  // plansName: the name of the plans folder, because the orders were found with it.
  constructor(stateDir: string, plansName: string) {
    this.#file = join(stateDir, `transcripts-${plansName.replace(/[^\w-]/g, "-").slice(0, 60)}.json`);
    this.#all = load(this.#file);
  }

  // What is known from `from` on, or null when the file is another one or was written again.
  get(f: File, from: number): Gap | null {
    const g = this.#all.get(f.path);
    const same = g && g.ino === f.ino && g.born === f.born && (g.size === f.size ? g.mtime === f.mtime : g.size < f.size);
    return same && g.from <= from && g.to > from ? g : null;
  }

  // Only names and times are kept. A name that the mask would hide keeps the whole gap out of the file.
  set(gap: Gap): void {
    const names = gap.orders.map((o) => o.named);
    if (gap.orders.some((o) => o.at && !TIME.test(o.at))) return;
    if (gap.times.length > MAX_ITEMS || gap.orders.length > MAX_ITEMS || JSON.stringify(maskDeep(names)) !== JSON.stringify(names)) return;
    this.#all.set(gap.path, gap);
    this.#changed = true;
  }

  // Keeps only the transcripts that are still on the board.
  save(paths: Map<string, unknown>): void {
    if (!this.#changed) return;
    this.#changed = false;
    for (const path of this.#all.keys()) if (!paths.has(path)) this.#all.delete(path);
    saveJson(this.#file, { version: VERSION, gaps: [...this.#all.values()].slice(-MAX_FILES) });
  }
}

// The times that give the same spans: the first and last of each stretch, and one every few minutes.
export function thin(times: Time[]): Time[] {
  const out: Time[] = [];
  for (const [i, t] of times.entries()) {
    const last = out.at(-1);
    if (!last || t.at - last.at > STEP) {
      const before = times[i - 1];
      if (before && before !== last) out.push(before);
      if (!before || t.at - before.at > STEP) out.push(t);
    }
  }
  const end = times.at(-1);
  if (end && out.at(-1) !== end) out.push(end);
  return out;
}

function load(path: string): Map<string, Gap> {
  try {
    const { version, gaps } = JSON.parse(readFileSync(path, "utf8"));
    if (version !== VERSION) return new Map();
    const whole = (g: Gap) => typeof g?.path === "string" && [g.ino, g.born, g.size, g.mtime, g.from, g.to].every(Number.isFinite)
      && g.times.every((t) => t.every(Number.isFinite)) && g.orders.every((o) => Number.isFinite(o.offset) && typeof o.at === "string" && o.named.every((m) => m && [m.slug, m.nn, m.file].every((v) => v === null || typeof v === "string")));
    return new Map((gaps as Gap[]).filter(whole).map((g) => [g.path, g]));
  } catch {
    return new Map();
  }
}
