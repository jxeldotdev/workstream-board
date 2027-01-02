// What the sync remembers in its state folder. Several processes can open it, and one of them at a time does the sync.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createPrivate, loadSqlite } from "../messages/store/sqlite.ts";
import { DiskError, finishMoves, putBackWanted } from "./disk.ts";
import { Trash, TRASH } from "./trash.ts";
import type { Held, SyncStatus, TrashCopy } from "./types.ts";

// The text and ETag on which this computer and R2 last agreed. A null text: R2 holds the deleted mark.
export type Known = { etag: string; text: string | null };
// When the disk holds the text of this version, then the base is `text`. It makes a merge safe against a crash.
export type Planned = { version: string; etag: string; text: string };

const TABLES = `
CREATE TABLE IF NOT EXISTS known (name TEXT PRIMARY KEY, etag TEXT NOT NULL, text BLOB) STRICT;
CREATE TABLE IF NOT EXISTS planned (name TEXT PRIMARY KEY, version TEXT NOT NULL, etag TEXT NOT NULL, text BLOB NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS released (version TEXT PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS confirmed (name TEXT PRIMARY KEY, version TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS kept (name TEXT PRIMARY KEY, version TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS deleted (name TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS removed (name TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS facts (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;${TRASH}`;
const DAY = 24 * 60 * 60 * 1000;
export const isDeletion = ({ reason }: Pick<Held, "reason">) => reason === "deletion" || reason === "deletion there";
const BUSY = 5; // the SQLite code for a file that another process has locked
const NOTHING: SyncStatus = { state: "starting", lastSync: null, held: [], conflicts: [], lastError: null };

// What a person can ask of the sync, also from another process than the one that does it, and without the bucket.
export interface Controls {
  status(): SyncStatus; // the last that any process told
  isRunning(): boolean; // whether some process does the sync now
  pause(): void;
  resume(): void;
  // Lets this version leave, and no other one. `version` is the one in the status that the person saw. False when it is not held any more.
  release(plan: string, path: string, version: string): boolean;
  // Lets these deletions go to R2, or happen here when they come from there. Give the ones in the status that the person saw. Returns how many of them are still held.
  confirmDeletions(seen: Pick<Held, "plan" | "path" | "version">[]): number;
  // The other answer: these files come back here, or go to R2 again. It takes and returns the same.
  keepDeletions(seen: Pick<Held, "plan" | "path" | "version">[]): number;
  // Asks the process that syncs for a whole turn that begins after this. It is done when `turnsDone` is at least the number.
  askTurn(): number;
  turnsDone(): number;
  isOf(bucket: string, plans: string): boolean; // `bucket` is its id
  // What the sync replaced or removed in the last 30 days, the newest first. Of all plans, of one, or of one file.
  listTrash(plan?: string, path?: string): TrashCopy[];
  // Writes a copy to its place. A text that is there goes to the trash first. Rejects with a DiskError when it cannot.
  // "soon": the sync that runs does it in its next turn, also in a pause. Then a `fault` of the copy tells why not.
  putBack(id: number): Promise<"done" | "soon" | "gone">;
  close(): void;
}

export const openControls = (state: string): Promise<Controls> => openMemory(state);

export async function openMemory(state: string): Promise<Memory> {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const files = ["sync.db", "lock.db"].map((name) => join(state, name));
  files.forEach(createPrivate);
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(files[0]!, { timeout: 5000 });
  try {
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ${TABLES}`);
    return new Memory(db, () => new DatabaseSync(files[1]!, { timeout: 0 }));
  } catch (error) {
    db.close();
    throw error;
  }
}

const bytes = (text: string) => Buffer.from(text); // as TEXT, SQLite could cut it at a zero byte
const textOf = (value: unknown) => (value === null ? null : Buffer.from(value as Uint8Array).toString());

export class Memory implements Controls {
  trash: Trash;
  #db: DatabaseSync;
  #openLock: () => DatabaseSync;
  #lock: DatabaseSync | null = null;
  #etags: Map<string, { etag: string; isLive: boolean }> | null = null; // of `known`, which only the holder of the lock changes

  constructor(db: DatabaseSync, openLock: () => DatabaseSync) {
    this.#db = db;
    this.#openLock = openLock;
    this.trash = new Trash(db);
  }

  // True when this process does the sync from now on. The system frees the lock when the process ends, in any way.
  lock(): boolean {
    return (this.#lock ??= this.#tryLock()) !== null;
  }

  // Null when it is taken, also by another part of this process.
  #tryLock(): DatabaseSync | null {
    const lock = this.#openLock();
    try {
      lock.exec("BEGIN EXCLUSIVE");
      return lock;
    } catch (error) {
      lock.close();
      if ((((error as { errcode?: number }).errcode ?? 0) & 0xff) === BUSY) return null;
      throw error;
    }
  }

  get hasLock(): boolean {
    return this.#lock !== null;
  }

  unlock(): void {
    this.#lock?.close();
    this.#lock = this.#etags = null;
  }

  isRunning(): boolean {
    const lock = this.#tryLock();
    lock?.close();
    return !lock;
  }

  close(): void {
    this.unlock();
    this.#db.close();
  }

  #fact(name: string): string | null {
    return (this.#db.prepare("SELECT value FROM facts WHERE name = ?").get(name)?.value as string | undefined) ?? null;
  }

  #setFact(name: string, value: string | null): void {
    if (value === null) this.#db.prepare("DELETE FROM facts WHERE name = ?").run(name);
    else this.#db.prepare("INSERT INTO facts VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(name, value);
  }

  // `bucket` is its id. The place is where the bases are from.
  isOf(bucket: string, plans: string): boolean {
    return this.#fact("place") === `${bucket}\n${plans}`;
  }

  // Forgets every base, for another bucket or plans folder than before.
  belongsTo(bucket: string, plans: string): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.exec("DELETE FROM known; DELETE FROM planned; DELETE FROM confirmed; DELETE FROM kept");
      this.#setFact("place", `${bucket}\n${plans}`);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    this.#etags = null;
  }

  known(): ReadonlyMap<string, { etag: string; isLive: boolean }> {
    return (this.#etags ??= new Map(this.#db.prepare("SELECT name, etag, text IS NOT NULL AS live FROM known").all().map((r) => [r.name as string, { etag: r.etag as string, isLive: r.live === 1 }])));
  }

  base(name: string): Known | null {
    const row = this.#db.prepare("SELECT etag, text FROM known WHERE name = ?").get(name);
    return row ? { etag: row.etag as string, text: textOf(row.text) } : null;
  }

  // Null forgets it.
  setBase(name: string, base: Known | null): void {
    const known = this.known() as Map<string, { etag: string; isLive: boolean }>;
    if (!base) {
      this.#db.prepare("DELETE FROM known WHERE name = ?").run(name);
      known.delete(name);
      return;
    }
    this.#db.prepare("INSERT INTO known VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET etag = excluded.etag, text = excluded.text").run(name, base.etag, base.text === null ? null : bytes(base.text));
    known.set(name, { etag: base.etag, isLive: base.text !== null });
  }

  plan(name: string, { version, etag, text }: Planned): void {
    this.#db.prepare("INSERT OR REPLACE INTO planned VALUES (?, ?, ?, ?)").run(name, version, etag, bytes(text));
  }

  planned(name: string): Planned | null {
    const row = this.#db.prepare("SELECT version, etag, text FROM planned WHERE name = ?").get(name);
    return row ? { version: row.version as string, etag: row.etag as string, text: textOf(row.text)! } : null;
  }

  dropPlanned(name: string): void {
    this.#db.prepare("DELETE FROM planned WHERE name = ?").run(name);
  }

  // Set before something is written to R2, until the other computers are told.
  get isUntold(): boolean {
    return this.#fact("untold") !== null;
  }
  set isUntold(value: boolean) {
    if (value !== this.isUntold) this.#setFact("untold", value ? "yes" : null);
  }

  get isPaused(): boolean {
    return this.#fact("paused") !== null;
  }
  pause(): void {
    this.#setFact("paused", "yes");
  }
  resume(): void {
    this.#setFact("paused", null);
  }

  isReleased(version: string): boolean {
    return this.#db.prepare("SELECT 1 FROM released WHERE version = ?").get(version) !== undefined;
  }

  release(plan: string, path: string, version: string): boolean {
    if (!this.held().some((h) => h.reason === "secret" && h.plan === plan && h.path === path && h.version === version)) return false;
    this.#db.prepare("INSERT OR IGNORE INTO released VALUES (?)").run(version);
    return true;
  }

  // The names of the deletions, each with its version.
  confirmed(): Map<string, string> {
    return new Map(this.#db.prepare("SELECT name, version FROM confirmed").all().map((r) => [r.name as string, r.version as string]));
  }

  unconfirm(name: string): void {
    this.#db.prepare("DELETE FROM confirmed WHERE name = ?").run(name);
  }

  // The names of the deletions that a person does not want, each with its version.
  kept(): Map<string, string> {
    return new Map(this.#db.prepare("SELECT name, version FROM kept").all().map((r) => [r.name as string, r.version as string]));
  }

  unkeep(name: string): void {
    this.#db.prepare("DELETE FROM kept WHERE name = ?").run(name);
  }

  // The last answer of the person counts.
  #answer(table: "confirmed" | "kept", seen: Pick<Held, "plan" | "path" | "version">[]): Held[] {
    const held = this.held().filter((h) => isDeletion(h) && seen.some((s) => s.plan === h.plan && s.path === h.path && s.version === h.version));
    const add = this.#db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?, ?)`);
    const drop = this.#db.prepare(`DELETE FROM ${table === "kept" ? "confirmed" : "kept"} WHERE name = ?`);
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const { plan, path, version } of held) {
        drop.run(`${plan}/${path}`);
        add.run(`${plan}/${path}`, version);
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return held;
  }

  keepDeletions(seen: Pick<Held, "plan" | "path" | "version">[]): number {
    return this.#answer("kept", seen).length;
  }

  askTurn(): number {
    return Number(this.#db.prepare("INSERT INTO facts VALUES ('asked', '1') ON CONFLICT DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value").get()!.value);
  }

  turnsAsked(): number {
    return Number(this.#fact("asked") ?? 0);
  }

  turnsDone(): number {
    return Number(this.#fact("answered") ?? 0);
  }

  endTurn(asked: number): void {
    this.#setFact("answered", String(asked));
  }

  confirmDeletions(seen: Pick<Held, "plan" | "path" | "version">[]): number {
    const held = this.#answer("confirmed", seen);
    // A person looked, so the count starts again.
    if (held.some((h) => h.reason === "deletion")) this.#db.exec("DELETE FROM deleted");
    if (held.some((h) => h.reason === "deletion there")) this.#db.exec("DELETE FROM removed");
    return held.length;
  }

  // The files that were deleted in the last day without a person: "deleted" in R2, "removed" here.
  today(table: "deleted" | "removed"): string[] {
    return this.#db.prepare(`SELECT name FROM ${table} WHERE at > ?`).all(Date.now() - DAY).map((r) => r.name as string);
  }

  count(table: "deleted" | "removed", name: string): void {
    this.#db.prepare(`DELETE FROM ${table} WHERE at <= ?`).run(Date.now() - DAY);
    this.#db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?, ?)`).run(name, Date.now());
  }

  listTrash(plan?: string, path?: string): TrashCopy[] {
    return this.trash.list(plan, path);
  }

  async putBack(id: number): Promise<"done" | "soon" | "gone"> {
    if (!this.trash.want(id)) return "gone";
    const plans = this.#fact("place")?.split("\n")[1], lock = plans && this.#tryLock();
    if (!plans || !lock) return "soon";
    try {
      finishMoves(plans);
      await putBackWanted(plans, this.trash);
    } finally {
      lock.close();
    }
    const fault = this.trash.list().find((c) => c.id === id)?.fault;
    if (fault) throw new DiskError(fault);
    return this.trash.wanted().includes(id) ? "soon" : "done";
  }

  held(): Held[] {
    return this.#saved().held;
  }

  #saved(): SyncStatus {
    return JSON.parse(this.#fact("status") ?? "null") ?? NOTHING;
  }

  saveStatus(status: SyncStatus): void {
    this.#setFact("status", JSON.stringify(status));
  }

  status(): SyncStatus {
    const saved = this.#saved();
    return { ...saved, state: this.isPaused ? "paused" : saved.state === "paused" ? "starting" : saved.state };
  }
}
