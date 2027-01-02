// Keeps each message in a JSON file of its own. The files are numbered, and their numbers are the order.
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { closes } from "../state.ts";
import { AlreadyClosed, checkLimit, MaybeStored, UnknownCursor, type Store } from "../store.ts";
import type { Event } from "../types.ts";

const WAIT = 30_000; // milliseconds until a writer gives up, when others are always first

// A log is a row of numbered pieces, from 1 and without gaps. A full piece never changes, and only then the next one begins.
export type Piece = { full: boolean; events: Event[] };
export interface Pieces<P extends Piece> {
  // Rejects with Replaced when a piece that was read before is gone or is another one.
  read(n: number): Promise<P | null>;
  // Adds the first events to piece n, only if that is still as `old`, and gives how many.
  // 0: it is not, or nobody knows, so read again.
  write(n: number, events: Event[], old: P | null): Promise<number>;
}

// Somebody deleted the store and began a new one, so nothing that was read before counts.
export class Replaced extends Error {}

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

  function isMissing(event: Event): boolean {
    const old = bodies.get(event.id);
    if (old === JSON.stringify(event)) return false;
    if (old !== undefined) throw new Error(`the store has another event with the id ${event.id}`);
    const decision = closes(event);
    if (decision && closed.has(decision)) throw new AlreadyClosed(decision);
    return true;
  }

  async function add(events: Event[]): Promise<void> {
    let left = events;
    let tried = false; // a write may have arrived
    for (let giveUp = Date.now() + WAIT; Date.now() < giveUp; await sleep(Math.random() * 5)) {
      let piece: P | null;
      try {
        piece = await readToEnd();
      } catch (error) {
        if (!(error instanceof Replaced)) throw tried ? new MaybeStored(error) : error;
        bodies.clear();
        closed.clear();
        Object.assign(end, { n: 1, i: 0 });
        continue;
      }
      left = left.filter(isMissing);
      if (!left.length) return;
      const stored = await pieces.write(end.n, left, piece);
      if (stored === left.length) return;
      if (stored) {
        left = left.slice(stored);
        giveUp = Date.now() + WAIT;
      } else tried = true;
    }
    throw new MaybeStored("the store of messages is too busy");
  }

  function inTurn(events: Event[]): Promise<void> {
    const run = last.then(() => add(events));
    last = run.catch(() => {});
    return run;
  }

  // Without a limit it reads to the end, and there a store that was replaced shows.
  async function readFrom(cursor: string | null, limit: number | undefined): Promise<{ events: Event[]; cursor: string | null }> {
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
  }

  return {
    append: (event) => inTurn([event]),
    appendMany: inTurn,
    // A cursor is the place of an event and its id: piece.index.id
    async since(cursor, limit = undefined) {
      checkLimit(limit);
      try {
        return await readFrom(cursor, limit);
      } catch (error) {
        if (!(error instanceof Replaced)) throw error;
        if (cursor !== null) throw new UnknownCursor();
        return await readFrom(null, limit);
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
    async write(n, [event]) {
      const draft = join(folder, `.${randomUUID()}`);
      try {
        writeFileSync(draft, `${JSON.stringify(event)}\n`, { mode: 0o600, flag: "wx", flush: true });
        linkSync(draft, file(n));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (code === "EEXIST") return 0;
        if (["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(code)) throw new Error(`the disk of the messages cannot link files (${code}), so use another folder`);
        throw error;
      } finally {
        rmSync(draft, { force: true });
      }
      flush(folder);
      return 1;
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
