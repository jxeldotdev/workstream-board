// Keeps each text that the sync replaces or removes for 30 days, in the SQLite file of the sync.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { DiskError } from "./disk.ts";
import type { TrashCopy } from "./types.ts";

const DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
const SMALL = 16; // a difference is kept when it is this many times smaller than the whole text

// `base` is the copy that holds the whole text, when `data` has only the difference to it.
// `wish`: "" when a person wants it back, or the reason why it cannot be put back.
export const TRASH = `
CREATE TABLE IF NOT EXISTS trash (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, at INTEGER NOT NULL, why TEXT NOT NULL,
  hash TEXT NOT NULL, size INTEGER NOT NULL, mode INTEGER, base INTEGER, data BLOB NOT NULL, wish TEXT) STRICT;
CREATE INDEX IF NOT EXISTS trash_by_name ON trash (name, id);
CREATE INDEX IF NOT EXISTS trash_by_time ON trash (at);`;

// mode: the permissions of the file, or null when only the bucket had it.
export type Removed = { name: string; bytes: Buffer; why: string; mode: number | null };
type Row = { id: number; name: string; at: number; why: string; size: number; wish: string | null };

export class Trash {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  // Call it before the text is replaced or removed. When it returns, the copies are safe, also from a power cut.
  keep(all: Removed[]): void {
    if (!all.length) return;
    this.#db.exec("PRAGMA synchronous = FULL");
    try {
      this.#db.exec("BEGIN IMMEDIATE");
      try {
        for (const one of all) this.#add(one);
        this.#db.exec("COMMIT");
      } catch (error) {
        this.#db.exec("ROLLBACK");
        throw error;
      }
    } finally {
      this.#db.exec("PRAGMA synchronous = NORMAL");
    }
  }

  #add({ name, bytes, why, mode }: Removed): void {
    const hash = hashOf(bytes), at = Date.now();
    // A second try after a crash or a lost race makes no second copy.
    const last = this.#db.prepare("SELECT id, hash, why FROM trash WHERE name = ? ORDER BY id DESC LIMIT 1").get(name);
    if (last?.hash === hash && last.why === why && this.#textOf(last.id as number)) {
      this.#db.prepare("UPDATE trash SET at = ?, mode = ? WHERE id = ?").run(at, mode, last.id!);
      return;
    }
    const whole = this.#db.prepare("SELECT id, length(data) AS size FROM trash WHERE name = ? AND base IS NULL ORDER BY id DESC LIMIT 1").get(name) as { id: number; size: number } | undefined;
    const text = whole && this.#textOf(whole.id);
    const change = text && deflateRawSync(JSON.stringify(difference(text.toString("latin1"), bytes.toString("latin1"))));
    const isSmall = change !== undefined && change !== null && change.length * SMALL < whole!.size;
    this.#db.prepare("INSERT INTO trash (name, at, why, hash, size, mode, base, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(name, at, why, hash, bytes.length, mode, isSmall ? whole!.id : null, isSmall ? change : deflateRawSync(bytes));
  }

  // Null when the copy is damaged. Then it says so in the list, with the copies that need it.
  #textOf(id: number): Buffer | null {
    try {
      return this.read(id)!.bytes;
    } catch (error) {
      if (!(error instanceof DiskError)) throw error;
      this.#db.prepare("UPDATE trash SET wish = :fault WHERE id = :id OR base = :id").run({ fault: error.message, id });
      return null;
    }
  }

  // The newest first.
  list(plan?: string, path?: string): TrashCopy[] {
    const rows = this.#db.prepare(`SELECT id, name, at, why, size, wish FROM trash
      WHERE at >= :from AND (:plan IS NULL OR substr(name, 1, length(:plan) + 1) = :plan || '/') AND (:path IS NULL OR substr(name, instr(name, '/') + 1) = :path)
      ORDER BY at DESC, id DESC`).all({ from: oldest(), plan: plan ?? null, path: path ?? null }) as unknown as Row[];
    return rows.map(({ name, at, wish, ...row }) => {
      const slash = name.indexOf("/");
      return { ...row, plan: name.slice(0, slash), path: name.slice(slash + 1), at: new Date(at).toISOString(), fault: wish || null };
    });
  }

  // Throws a DiskError when the copy is damaged.
  read(id: number): { name: string; bytes: Buffer; mode: number | null } | null {
    const row = this.#db.prepare("SELECT t.name, t.mode, t.hash, t.data, b.data AS whole FROM trash t LEFT JOIN trash b ON b.id = t.base WHERE t.id = ?").get(id) as { name: string; mode: number | null; hash: string; data: Uint8Array; whole: Uint8Array | null } | undefined;
    if (!row) return null;
    const { name, mode, hash, data, whole } = row;
    let bytes: Buffer | null = null;
    try {
      bytes = inflateRawSync(data);
      if (whole) bytes = Buffer.from(applied(inflateRawSync(whole).toString("latin1"), JSON.parse(bytes.toString())), "latin1");
    } catch {
      // The hash of nothing is another one too.
    }
    if (!bytes || hashOf(bytes) !== hash) throw new DiskError("This copy is damaged, so its text cannot be read");
    return { name, bytes, mode };
  }

  // False when there is no such copy.
  want(id: number): boolean {
    return this.#db.prepare("UPDATE trash SET wish = '' WHERE id = ? AND at >= ?").run(id, oldest()).changes > 0;
  }

  wanted(): number[] {
    return this.#db.prepare("SELECT id FROM trash WHERE wish = ''").all().map((r) => r.id as number);
  }

  // Null: it is put back.
  answer(id: number, fault: string | null): void {
    this.#db.prepare("UPDATE trash SET wish = ? WHERE id = ?").run(fault, id);
  }

  // The limit moves at most a day each time, so a clock that is wrong once does not empty the trash.
  tidy(): void {
    const last = this.#db.prepare("SELECT coalesce((SELECT CAST(value AS INTEGER) FROM facts WHERE name = 'trash'), (SELECT min(at) FROM trash) - ?) AS at").get(DAYS * DAY)!.at as number | null;
    const from = Math.min(oldest(), (last ?? Infinity) + DAY);
    this.#db.prepare("INSERT INTO facts VALUES ('trash', ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(String(from));
    this.#db.prepare("DELETE FROM trash WHERE at < :from AND id NOT IN (SELECT base FROM trash WHERE base IS NOT NULL AND at >= :from)").run({ from });
  }
}

const oldest = () => Date.now() - DAYS * DAY;
const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

// A text as lines of another one, [first, how many], and lines of its own. Both are latin1, so every byte stays as it is.
type Difference = (string | [number, number])[];

function difference(from: string, to: string): Difference {
  const old = from.split("\n"), places = new Map(old.map((line, i) => [line, i]));
  const parts: Difference = [];
  for (const line of to.split("\n")) {
    const last = parts.at(-1);
    if (Array.isArray(last) && old[last[0] + last[1]] === line) last[1]++;
    else parts.push(places.has(line) ? [places.get(line)!, 1] : line);
  }
  return parts;
}

function applied(from: string, parts: Difference): string {
  const old = from.split("\n");
  return parts.flatMap((part) => (Array.isArray(part) ? old.slice(part[0], part[0] + part[1]) : [part])).join("\n");
}
