// What the sending of pictures remembers, so that no picture is compressed or sent twice, also after a restart.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createPrivate, loadSqlite } from "../messages/store/sqlite.ts";

// seen: a picture on disk by its id, with the hash of its bytes, or why it does not go.
// sent: what this computer has in the bucket. gone: since when the board does not show it.
// lists: the list of each plan as it is in the bucket. An empty body: take it away. told: its ETag in the index.
const TABLES = `
CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, plan TEXT NOT NULL, name TEXT NOT NULL, hash TEXT, why TEXT) STRICT;
CREATE TABLE IF NOT EXISTS sent (hash TEXT PRIMARY KEY, file TEXT NOT NULL, width INTEGER, height INTEGER, gone INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS lists (plan TEXT PRIMARY KEY, etag TEXT, body TEXT NOT NULL, told TEXT) STRICT;`;

export type Sent = { hash: string; file: string; width: number | null; height: number | null; gone: number | null };
export type Listed = { plan: string; etag: string | null; body: string; told: string | null };
export type PictureStatus = { sent: number; unfit: { plan: string; name: string; why: string }[]; error: string | null };

const fileIn = (state: string) => join(state, "pictures.db");
// Null when this computer never sent a picture.
export const lookAtMemory = async (state: string) => (existsSync(fileIn(state)) ? openPictureMemory(state) : null);

export async function openPictureMemory(state: string): Promise<PictureMemory> {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  createPrivate(fileIn(state));
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(fileIn(state), { timeout: 5000 });
  try {
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ${TABLES}`);
    return new PictureMemory(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export class PictureMemory {
  computer: string; // the folder of this computer in the bucket
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.prepare("INSERT OR IGNORE INTO facts VALUES ('computer', ?)").run(randomBytes(6).toString("hex"));
    this.computer = this.#fact("computer")!;
  }

  #fact(name: string): string | null {
    return (this.#db.prepare("SELECT value FROM facts WHERE name = ?").get(name)?.value as string | undefined) ?? null;
  }

  #setFact(name: string, value: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO facts VALUES (?, ?)").run(name, value);
  }

  isOf(index: string): boolean {
    return this.#fact("index") === index;
  }

  // Forgets what it sent, for another bucket than before.
  belongsTo(index: string): void {
    this.#db.exec("DELETE FROM seen; DELETE FROM sent; DELETE FROM lists");
    this.#setFact("index", index);
  }

  isSeen(id: string): boolean {
    return this.#db.prepare("SELECT 1 FROM seen WHERE id = ?").get(id) !== undefined;
  }

  see(id: string, plan: string, name: string, { hash = null, why = null }: { hash?: string | null; why?: string | null }): void {
    this.#db.prepare("INSERT OR REPLACE INTO seen VALUES (?, ?, ?, ?, ?)").run(id, plan, name, hash, why);
  }

  sentAs(id: string): Sent | null {
    return (this.#db.prepare("SELECT sent.* FROM seen JOIN sent USING (hash) WHERE id = ?").get(id) as Sent | undefined) ?? null;
  }

  isSent(hash: string): boolean {
    return this.#db.prepare("SELECT 1 FROM sent WHERE hash = ?").get(hash) !== undefined;
  }

  addSent({ hash, file, width, height }: Omit<Sent, "gone">): void {
    this.#db.prepare("INSERT OR REPLACE INTO sent VALUES (?, ?, ?, ?, NULL)").run(hash, file, width, height);
  }

  dropSent(hash: string): void {
    this.#db.prepare("DELETE FROM sent WHERE hash = ?").run(hash);
  }

  // Takes the ids of all pictures that the board shows now. Returns what it has not shown since `before`.
  tidy(ids: string[], before: number): Sent[] {
    const now = JSON.stringify(ids);
    this.#db.prepare("DELETE FROM seen WHERE id NOT IN (SELECT value FROM json_each(?))").run(now);
    this.#db.exec("UPDATE sent SET gone = NULL WHERE gone IS NOT NULL AND hash IN (SELECT hash FROM seen WHERE hash IS NOT NULL)");
    this.#db.prepare("UPDATE sent SET gone = ? WHERE gone IS NULL AND hash NOT IN (SELECT hash FROM seen WHERE hash IS NOT NULL)").run(Date.now());
    return this.#db.prepare("SELECT * FROM sent WHERE gone <= ?").all(before) as Sent[];
  }

  lists(): Listed[] {
    return this.#db.prepare("SELECT * FROM lists").all() as Listed[];
  }

  listOf(plan: string): Listed | null {
    return (this.#db.prepare("SELECT * FROM lists WHERE plan = ?").get(plan) as Listed | undefined) ?? null;
  }

  saveList({ plan, etag, body, told }: Listed): void {
    this.#db.prepare("INSERT OR REPLACE INTO lists VALUES (?, ?, ?, ?)").run(plan, etag, body, told);
  }

  dropList(plan: string): void {
    this.#db.prepare("DELETE FROM lists WHERE plan = ?").run(plan);
  }

  status(): PictureStatus {
    return {
      sent: this.#db.prepare("SELECT count(*) AS n FROM sent WHERE gone IS NULL").get()!.n as number,
      unfit: this.#db.prepare("SELECT plan, name, why FROM seen WHERE why IS NOT NULL ORDER BY plan, name").all() as PictureStatus["unfit"],
      error: this.#fact("error") || null,
    };
  }

  saveError(error: string | null): void {
    if ((this.#fact("error") || null) !== error) this.#setFact("error", error ?? "");
  }

  close(): void {
    this.#db.close();
  }
}
