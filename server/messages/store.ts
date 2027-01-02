// Where the messages are kept. Every kind of store can only add an event and give the events after a cursor.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ulid } from "./id.ts";
import type { Event } from "./types.ts";

export interface Store {
  // Adding the same event again does nothing, so a writer can try again when it got no reply.
  // Rejects with AlreadyClosed when another event closed the decision first, in any process.
  append(event: Event): Promise<void>;
  // The same for many events in their order, where that needs fewer writes. Use `appendAll`.
  appendMany?(events: Event[]): Promise<void>;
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

// The store stopped to answer after the event was sent, so nobody knows whether it has it. Any other failure means no.
export class MaybeStored extends Error {
  constructor(why: unknown) {
    super(why instanceof Error ? why.message : String(why));
    this.name = "MaybeStored";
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
type Open = (address: string, state?: string) => Promise<Store>;
const BACKENDS: Record<string, () => Promise<Open>> = {
  sqlite: async () => (await import("./store/sqlite.ts")).openSqlite,
  files: async () => (await import("./store/files.ts")).openFiles,
  postgres: async () => (await import("./store/postgres.ts")).openPostgres,
  postgresql: async () => (await import("./store/postgres.ts")).openPostgres,
  s3: async () => (await import("./store/s3.ts")).openS3,
};

// Loads a package that npm may have left out, because not every board needs it.
export async function optional(name: string): Promise<any> {
  try {
    return await import(name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw new Error(`the package ${name} is missing. Run npm ci in the folder of the board, without --omit=optional`);
  }
}

export function checkLimit(limit: number | undefined): void {
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new RangeError("limit must be a whole number above 0");
}

export const stateFolder = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "workstream-board");

// Where the messages are in remote mode: in the bucket of the plans, in a folder of their own. bin/workstream-board has the same rule.
export function messagesIn(bucket: string): string {
  const [, place = "", query = ""] = bucket.match(/^([^?]*?)\/*(\?.*)?$/) ?? [];
  return `${place}/messages${query}`;
}

// The address from --messages, from BOARD_MESSAGES, from the last start of the board, or the default, which is a file in local mode.
// The board and `msg` both ask here, so they use the same store. `msg` runs in any folder, so a file needs its full path.
export function storeAddress(given?: string | null, state = stateFolder(), usual = `sqlite:${join(state, "messages.db")}`): string {
  const address = given || process.env.BOARD_MESSAGES || savedAddress(state) || usual;
  if (!/^[a-z0-9]+:[^\0-\x1f]+$/.test(address)) throw new Error("the address of the messages must be like sqlite:/full/path/messages.db");
  if (/^(?:sqlite|files):(?!\/|~\/)/.test(address)) throw new Error("the address of the messages needs a full path, such as sqlite:/home/ada/messages.db");
  return address;
}

function savedAddress(state: string): string {
  try {
    return readFileSync(join(state, "messages-address"), "utf8").trim();
  } catch (error) {
    // Any other failure must show, because the default could then be the wrong store.
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return "";
    throw error;
  }
}

// An S3 store keeps a copy of what it read in the folder `state`, for the hook. Without `state` it keeps none.
// An address can hold a password, so no error shows it.
export async function openStore(address: string, state?: string): Promise<Store> {
  const kind = address.match(/^([a-z0-9]+):/)?.[1] ?? "";
  if (!Object.hasOwn(BACKENDS, kind)) throw new Error(`the address of the messages must start with ${Object.keys(BACKENDS).map((k) => `${k}:`).join(" or ")}`);
  return (await BACKENDS[kind]!())(address, state);
}

export async function appendAll(store: Store, events: Event[]): Promise<void> {
  if (store.appendMany) return store.appendMany(events);
  for (const event of events) await store.append(event);
}

type Draft<E> = E extends { type: "thread" } ? Omit<E, "id" | "at" | "thread"> : E extends Event ? Omit<E, "id" | "at"> : never;

// Gives an event its id and time. A new thread is named after its own id.
export function newEvent(draft: Draft<Event>): Event {
  const now = Date.now();
  const id = ulid(now);
  return { thread: id, ...draft, id, at: new Date(now).toISOString() } as Event;
}
