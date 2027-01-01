// A copy on this computer of what was read from a store on the network. It makes reading fast and is never the truth:
// every write asks the store itself. Its files can be damaged, so the parts and `sessions` have a checksum, and what is odd is thrown away.
// bin/workstream-board reads `sessions` and `asked` before it starts Node for a hook.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { messageState, newsFor } from "../state.ts";
import type { Store } from "../store.ts";
import type { Event } from "../types.ts";
import { logStore, type Piece } from "./files.ts";

export type Part = Piece & { etag: string };

export interface Copy {
  // null when it is missing or damaged.
  read(n: number): Part | null;
  // Every part from the first to the last. When one is missing or damaged it gives none, and clears the copy.
  all(): Part[];
  // Does nothing when the disk fails, because the store has the same.
  keep(n: number, part: Part): void;
  clear(): void;
  // Call it after the store answered. Writes which sessions have news, when the events changed.
  done(): void;
}

const checksum = (text: string) => createHash("sha256").update(text).digest("hex");
// The number is in it too, so a part under the name of another is damaged.
const sumOf = (n: number, { full, events, etag }: Part) => checksum(JSON.stringify([n, full, events, etag]));

function isPart(x: Partial<Part> | null): x is Part {
  return typeof x?.full === "boolean" && typeof x.etag === "string" && Array.isArray(x.events) && x.events.length > 0 && x.events.every((e) => typeof e?.id === "string");
}

// The launcher makes the same name in bash. It replaces each byte, so this does too.
const folderOf = (address: string, state: string) => join(state, "copies", Buffer.from(address).toString("latin1").replace(/[^A-Za-z0-9.-]/g, "_").slice(0, 200));

export function openCopy(address: string, state: string): Copy {
  const folder = folderOf(address, state);
  const sessions = join(folder, "sessions");
  const file = (n: number) => join(folder, `${String(n).padStart(9, "0")}.json`);

  function write(path: string, text: string): void {
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${path}.${process.pid}`, text, { mode: 0o600 });
      renameSync(`${path}.${process.pid}`, path);
    } catch {}
  }

  function read(n: number): Part | null {
    try {
      const { sum, ...part } = JSON.parse(readFileSync(file(n), "utf8")) as Part & { sum: string };
      return isPart(part) && sum === sumOf(n, part) ? part : null;
    } catch {
      return null;
    }
  }

  function numbers(): number[] {
    try {
      return readdirSync(folder).flatMap((name) => name.match(/^(\d+)\.json$/)?.[1] ?? []).map(Number).sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  function clear(): void {
    try {
      for (const path of [sessions, ...numbers().map(file)]) rmSync(path, { force: true });
    } catch {}
  }

  function all(): Part[] {
    const found = numbers();
    const parts = found.map(read);
    if (parts.every((part, i) => part && found[i] === i + 1 && (part.full || i === parts.length - 1))) return parts as Part[];
    clear();
    return [];
  }

  // The first line says from which events the list was made, and has the checksum of the other lines.
  function isCurrent(end: string): boolean {
    try {
      const [first, ...rest] = readFileSync(sessions, "utf8").split("\n");
      return first === `${end} ${checksum(rest.join("\n"))}`;
    } catch {
      return false;
    }
  }

  return {
    read,
    all,
    keep: (n, part) => write(file(n), JSON.stringify({ ...part, sum: sumOf(n, part) })),
    clear,
    done() {
      const endOf = (n: number, part: Part | null | undefined) => `${n}.${part?.events.length ?? 0} ${part?.etag ?? ""}`;
      const last = numbers().at(-1) ?? 0;
      // Another process can have written this from fewer events, and then the next call puts it right.
      if (!isCurrent(endOf(last, read(last)))) {
        const parts = all();
        // The launcher trusts the list only when it has its last line.
        const list = [...whoHasNews(parts.flatMap((part) => part.events)), "end", ""].join("\n");
        // Without parts nobody knows who has news, and then the last look of an agent asks the store.
        if (parts.length) write(sessions, `${endOf(parts.length, parts.at(-1))} ${checksum(list)}\n${list}`);
        else clear();
      }
      write(join(folder, "asked"), String(Math.floor(Date.now() / 1000)));
    },
  };
}

// One line for each session that ever wrote: "<session> new" or "<session> seen".
function whoHasNews(events: Event[]): string[] {
  const state = messageState(events);
  const writers = new Map(events.flatMap(({ by }) => (by.kind === "agent" && /^\S+$/.test(by.session ?? "") ? [[by.session!, by] as const] : [])));
  return [...writers].map(([session, by]) => `${session} ${newsFor(state, { ...by, name: "Claude" }).length ? "new" : "seen"}`);
}

// Reads only the copy, so it takes no time and can be a little old.
export function openCopyAlone(address: string, state: string): Store {
  const parts = openCopy(address, state).all();
  return logStore({
    read: async (n) => parts[n - 1] ?? null,
    write: async () => {
      throw new Error("a copy of the messages takes no new ones");
    },
  });
}
