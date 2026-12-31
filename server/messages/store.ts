// Where the messages are kept. Every kind of store can only add an event and give the events after a cursor.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Event } from "./types.ts";

export interface Store {
  // Adding the same event again does nothing, so a writer can try again when it got no reply.
  // Rejects with AlreadyClosed when another event closed the decision first, in any process.
  append(event: Event): Promise<void>;
  // The events after a cursor, or from the start for null, in the order in which the store took them.
  // An event never appears before a cursor that was already given. No `limit` means all of them.
  // `cursor` is for the next call. Only the same store understands it; any other rejects with UnknownCursor.
  since(cursor: string | null, limit?: number): Promise<{ events: Event[]; cursor: string | null }>;
  close(): Promise<void>;
}

export class AlreadyClosed extends Error {
  decision: string;
  constructor(decision: string) {
    super(`decision ${decision} is already answered or withdrawn`);
    this.name = "AlreadyClosed";
    this.decision = decision;
  }
}

// The store was replaced, for example. Read again from null.
export class UnknownCursor extends Error {
  constructor() {
    super("this store does not know the cursor, so read again from the start");
    this.name = "UnknownCursor";
  }
}

// Each kind of store is loaded only when an address asks for it. `open` gets the whole address.
type Open = (address: string) => Promise<Store>;
const BACKENDS: Record<string, () => Promise<Open>> = {
  sqlite: async () => (await import("./store/sqlite.ts")).openSqlite,
  files: async () => (await import("./store/files.ts")).openFiles,
  postgres: async () => (await import("./store/postgres.ts")).openPostgres,
  postgresql: async () => (await import("./store/postgres.ts")).openPostgres,
  s3: async () => (await import("./store/s3.ts")).openS3,
};

// Loads a package that npm may have left out, because only one kind of store needs it.
export async function optional(name: string): Promise<any> {
  try {
    return await import(name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw new Error(`this store of messages needs the package ${name}. Run npm ci in the folder of the board, without --omit=optional`);
  }
}

export function checkLimit(limit: number | undefined): void {
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new RangeError("limit must be a whole number above 0");
}

// The address from --messages, or from BOARD_MESSAGES, or the default file.
export function storeAddress(given?: string | null): string {
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
  return given || process.env.BOARD_MESSAGES || `sqlite:${join(state, "workstream-board/messages.db")}`;
}

// An address can hold a password, so no error shows it.
export async function openStore(address: string): Promise<Store> {
  const kind = address.match(/^([a-z0-9]+):/)?.[1] ?? "";
  if (!Object.hasOwn(BACKENDS, kind)) throw new Error(`the address of the messages must start with ${Object.keys(BACKENDS).map((k) => `${k}:`).join(" or ")}`);
  return (await BACKENDS[kind]!())(address);
}

type Draft<E> = E extends { type: "thread" } ? Omit<E, "id" | "at" | "thread"> : E extends Event ? Omit<E, "id" | "at"> : never;

// Gives an event its id and time. A new thread is named after its own id.
export function newEvent(draft: Draft<Event>): Event {
  const now = Date.now();
  const id = ulid(now);
  return { thread: id, ...draft, id, at: new Date(now).toISOString() } as Event;
}

let last = 0n;

// 48 bits of time and 80 random bits. Ids from one process always go up, also within a millisecond.
function ulid(now: number): string {
  const next = (BigInt(now) << 80n) | BigInt(`0x${randomBytes(10).toString("hex")}`);
  last = next > last ? next : last + 1n;
  return last.toString(32).padStart(26, "0").replace(/[a-v]/g, (c) => "ABCDEFGHJKMNPQRSTVWXYZ"[parseInt(c, 32) - 10]!);
}
