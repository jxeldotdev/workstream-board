// Keeps the messages in one SQLite file, which several processes can use at once.
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DatabaseSync } from "node:sqlite";
import { closes } from "../state.ts";
import { AlreadyClosed, UnknownCursor, type Store } from "../store.ts";
import type { Event } from "../types.ts";

const WAIT = 30_000; // milliseconds until a call gives up on a busy file
const BUSY = 5; // the SQLite code for a file that another process has locked

// SQLite lets one process write at a time, so `seq` goes up in the order in which events become visible.
const TABLE = `CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  closes TEXT UNIQUE,
  body TEXT NOT NULL
) STRICT`;

export async function openSqlite(address: string): Promise<Store> {
  const path = address.slice("sqlite:".length);
  if (!path) throw new Error("the address of the messages needs a file, such as sqlite:~/messages.db");
  const file = resolve(path.replace(/^~(?=\/)/, homedir()));
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  createPrivate(file);
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(file, { timeout: 20 });
  try {
    await whenFree(() => db.exec(`PRAGMA journal_mode = WAL; ${TABLE}`));
    return await whenFree(() => store(db));
  } catch (error) {
    db.close();
    throw error;
  }
}

// Only a new file is opened here: closing a second handle would drop the locks that SQLite holds on it.
export function createPrivate(file: string): void {
  try {
    closeSync(openSync(file, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

// Node 22 warns that SQLite is experimental, and that would show in the output of every command.
export async function loadSqlite(): Promise<typeof import("node:sqlite")> {
  const warn = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = warn;
  }
}

// SQLite's own wait blocks the whole process and can pass one writer over for seconds. Random pauses are fair.
async function whenFree<T>(work: () => T): Promise<T> {
  for (const end = Date.now() + WAIT; ; await sleep(5 + Math.random() * 45)) {
    try {
      return work();
    } catch (error) {
      const code = (error as { errcode?: number }).errcode ?? 0;
      if ((code & 0xff) !== BUSY || Date.now() > end) throw error;
    }
  }
}

function store(db: DatabaseSync): Store {
  const add = db.prepare("INSERT INTO events (id, closes, body) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
  const byId = db.prepare("SELECT seq, body FROM events WHERE id = ?");
  const after = db.prepare("SELECT id, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?");
  return {
    async append(event: Event) {
      const body = JSON.stringify(event);
      const decision = closes(event);
      if ((await whenFree(() => add.run(event.id, decision, body))).changes) return;
      const old = await whenFree(() => byId.get(event.id));
      if (!old) throw new AlreadyClosed(decision!);
      if (old.body !== body) throw new Error(`the store has another event with the id ${event.id}`);
    },
    async since(cursor, limit) {
      if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new RangeError("limit must be a whole number above 0");
      const from = cursor === null ? { seq: 0 } : await whenFree(() => byId.get(cursor));
      if (!from) throw new UnknownCursor();
      const rows = await whenFree(() => after.all(from.seq!, limit ?? -1));
      return { events: rows.map((r) => JSON.parse(r.body as string) as Event), cursor: (rows.at(-1)?.id as string | undefined) ?? cursor };
    },
    async close() {
      db.close();
    },
  };
}
