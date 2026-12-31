// Keeps each message in a JSON file of its own. The files are numbered, and their numbers are the order.
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { closes } from "../state.ts";
import { AlreadyClosed, checkLimit, UnknownCursor, type Store } from "../store.ts";
import type { Event } from "../types.ts";

const WAIT = 30_000; // milliseconds until a writer gives up, when others are always first

// A log is a row of numbered pieces, from 1 and without gaps. A full piece never changes, and only then the next one begins.
export type Piece = { full: boolean; events: Event[] };
export interface Pieces<P extends Piece> {
  read(n: number): Promise<P | null>;
  // Adds the event to piece n, only if that is still as `old`. False: it is not, or nobody knows, so read again.
  write(n: number, event: Event, old: P | null): Promise<boolean>;
}

// A writer adds at the end that it has read, or not at all. So it knows every event before its own, and no reader skips one.
export function logStore<P extends Piece>(pieces: Pieces<P>): Store {
  const bodies = new Map<string, string>(); // of each event up to `end`, by id
  const closed = new Set<string>();
  const end = { n: 1, i: 0 };
  let last: Promise<unknown> = Promise.resolve();

  async function readToEnd(): Promise<P | null> {
    for (;;) {
      const piece = await pieces.read(end.n);
      for (const e of piece?.events.slice(end.i) ?? []) {
        bodies.set(e.id, JSON.stringify(e));
        const decision = closes(e);
        if (decision) closed.add(decision);
        end.i++;
      }
      if (!piece?.full) return piece;
      end.n++;
      end.i = 0;
    }
  }

  async function add(event: Event): Promise<void> {
    const body = JSON.stringify(event);
    const decision = closes(event);
    for (const giveUp = Date.now() + WAIT; Date.now() < giveUp; await sleep(Math.random() * 5)) {
      const piece = await readToEnd();
      const old = bodies.get(event.id);
      if (old === body) return;
      if (old !== undefined) throw new Error(`the store has another event with the id ${event.id}`);
      if (decision && closed.has(decision)) throw new AlreadyClosed(decision);
      if (await pieces.write(end.n, event, piece)) return;
    }
    throw new Error("the store of messages is too busy");
  }

  return {
    append(event) {
      const run = last.then(() => add(event));
      last = run.catch(() => {});
      return run;
    },
    // A cursor is the place of an event and its id: piece.index.id
    async since(cursor, limit = undefined) {
      checkLimit(limit);
      let [n, i] = [1, 0];
      let piece: P | null | undefined;
      if (cursor !== null) {
        const [, number, index, id] = cursor.match(/^(\d{1,15})\.(\d{1,15})\.(.+)$/) ?? [];
        [n, i] = [Number(number), Number(index)];
        if (id) piece = await pieces.read(n);
        if (!id || piece?.events[i]?.id !== id) throw new UnknownCursor();
        i++;
      }
      const events: Event[] = [];
      for (; ; n++, i = 0, piece = undefined) {
        if (piece === undefined) piece = await pieces.read(n);
        for (; piece && i < piece.events.length && events.length < (limit ?? Infinity); i++) {
          events.push(piece.events[i]!);
          cursor = `${n}.${i}.${piece.events[i]!.id}`;
        }
        if (!piece?.full || events.length === limit) return { events, cursor };
      }
    },
    async close() {
      await last;
    },
  };
}

export async function openFiles(address: string): Promise<Store> {
  const path = address.slice("files:".length);
  if (!path) throw new Error("the address of the messages needs a folder, such as files:~/messages");
  const folder = resolve(path.replace(/^~(?=\/|$)/, homedir()));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = (n: number) => join(folder, `${String(n).padStart(9, "0")}.json`);
  return logStore({
    async read(n) {
      try {
        return { full: true, events: [JSON.parse(readFileSync(file(n), "utf8")) as Event] };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    // A link appears at once with the whole text, and fails when another process has the number.
    async write(n, event) {
      const draft = join(folder, `.${randomUUID()}`);
      try {
        writeFileSync(draft, `${JSON.stringify(event)}\n`, { mode: 0o600, flag: "wx", flush: true });
        linkSync(draft, file(n));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (code === "EEXIST") return false;
        if (["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(code)) throw new Error(`the disk of the messages cannot link files (${code}), so use another folder`);
        throw error;
      } finally {
        rmSync(draft, { force: true });
      }
      flush(folder);
      return true;
    },
  });
}

// Without this a power cut can lose the name of a new file.
function flush(folder: string): void {
  const handle = openSync(folder, "r");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}
