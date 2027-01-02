// Gives the messages to the page, and takes what the person writes there. Everything that arrives here is not trusted.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { userInfo } from "node:os";
import { isOwnPage, isPagePost, isRemote } from "../guard.ts";
import { mask, secretPart } from "../mask.ts";
import { plain } from "./brief.ts";
import { closes } from "./state.ts";
import { AlreadyClosed, newEvent, openStore, UnknownCursor, type Store } from "./store.ts";
import type { Author, Event } from "./types.ts";

const LONGEST = 20_000; // characters of one text, as in the command
const MAX_BODY = 128 * 1024; // 20,000 characters fit in it, also when each one is escaped
const MAX_READ = 1024 * 1024; // of a body that is too large, so that its sender still gets the answer
const ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/; // a ULID
const MAX_TRIED = 200;
const PATIENCE = 10_000; // milliseconds for one answer of the store, or for one body. The page gives up after 20,000
const LOOK = { near: 1000, far: 5000 }; // milliseconds between two looks for news. A far store can cost money
const FIELDS: Record<string, string[]> = { message: ["id", "thread", "text"], answer: ["thread", "decision", "key", "text"], read: ["thread", "upTo"] };

export type Reply = { status: number; body: unknown };
class Refused extends Error {
  status: number;
  constructor(status: number, why: string) {
    super(why);
    this.status = status;
  }
}

// Emits "news" when a page that reads again gets something else.
export class Messages extends EventEmitter {
  viewers = 0; // open pages
  #address: string;
  #state: string;
  #by: Author;
  #token = randomBytes(32).toString("base64url");
  #store: Promise<Store> | null = null;
  #events: Event[] = []; // all of them, in the order of the store
  #cursor: string | null = null;
  #tried = new Map<string, Event>(); // messages that may be in the store, so that a second try is the same event
  #last: Promise<unknown> = Promise.resolve();
  #down = false;

  constructor(address: string, owner: string | null, state: string) {
    super();
    this.#address = address;
    this.#state = state;
    this.#by = { kind: "person", name: owner?.split("@")[0] || userName() };
  }

  // Looks for what other programs wrote, only while a page is open.
  start(): void {
    const wait = /^(?:sqlite|files):/.test(this.#address) ? LOOK.near : LOOK.far;
    const look = async () => {
      if (this.viewers) await this.#sync().catch(() => {});
      setTimeout(look, wait).unref();
    };
    void look();
  }

  async answer(req: IncomingMessage, since: string | null): Promise<Reply> {
    try {
      return req.method === "POST" ? await this.#post(req) : await this.#get(req, since || null);
    } catch (error) {
      if (error instanceof Refused) return { status: error.status, body: { error: error.message } };
      if (error instanceof AlreadyClosed) return { status: 409, body: { error: "This decision is already answered or withdrawn." } };
      if (error instanceof UnknownCursor) return { status: 410, body: { error: "The messages were replaced. Read them again from the start." } };
      throw error;
    }
  }

  async #get(req: IncomingMessage, since: string | null): Promise<Reply> {
    if (!isOwnPage(req)) throw new Refused(403, "Another website cannot read this board");
    if (since !== null) return { status: 200, body: { ...(await this.#use((store) => store.since(since))), token: this.#token } };
    await this.#sync();
    return { status: 200, body: { events: this.#events, cursor: this.#cursor, token: this.#token } };
  }

  async #post(req: IncomingMessage): Promise<Reply> {
    if (!isPagePost(req)) throw new Refused(403, "Only the page of this board can write to it");
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) throw new Refused(415, "The content type must be application/json");
    if (!same(req.headers["x-board-token"], this.#token)) throw new Refused(403, "The board started again since this page was loaded. Read the messages again for the new token");
    const body = parse(await read(req));
    await this.#sync();
    const event = this.#eventOf(body, isRemote(req) ? "tailnet" : "this computer");
    if (this.#events.includes(event)) return { status: 201, body: { event } };
    await this.#use((store) => store.append(event));
    this.#tried.delete(event.id);
    await this.#sync().catch(() => {}); // it is stored, whatever happens now
    return { status: 201, body: { event } };
  }

  // The store does not check what an event names, so this does.
  #eventOf(body: Record<string, string | null>, via: string): Event {
    const thread = body.thread as string, by = this.#by;
    if (!this.#events.some((e) => e.type === "thread" && e.id === thread)) throw new Refused(404, "There is no such thread");
    if (body.type === "read") {
      const upTo = body.upTo as string;
      if (!this.#events.some((e) => e.id === upTo && e.thread === thread && e.type !== "read")) throw new Refused(404, "There is no such item in this thread");
      return newEvent({ type: "read", thread, by, upTo });
    }
    const text = clean(body.text as string);
    if (body.type === "message") {
      if (!text) throw new Refused(400, "The message is empty");
      refuseSecret(text);
      return this.#message(body.id as string, thread, text);
    }
    const { decision, key } = body as { decision: string; key: string | null };
    const asked = this.#events.find((e) => e.type === "decision" && e.id === decision && e.thread === thread);
    if (asked?.type !== "decision") throw new Refused(404, "There is no such decision in this thread");
    if (this.#events.some((e) => closes(e) === decision)) throw new AlreadyClosed(decision);
    if (key !== null && !asked.brief.options.some((o) => o.key === key)) throw new Refused(400, "This decision has no such option");
    if (key === null && !text) throw new Refused(400, "An answer needs an option or a text");
    refuseSecret(text);
    return newEvent({ type: "answer", thread, by, decision, key, text, via });
  }

  // The page gives the id. When it got no reply and sends the message again, it is still one message.
  #message(id: string, thread: string, text: string): Event {
    if (!ID.test(id)) throw new Refused(400, "The id of the message is not valid");
    const old = this.#events.find((e) => e.id === id) ?? this.#tried.get(id);
    if (old) {
      if (old.type === "message" && old.by.kind === "person" && old.thread === thread && old.text === text) return old;
      throw new Refused(400, "Another item has this id");
    }
    const event: Event = { ...newEvent({ type: "message", thread, by: this.#by, text }), id };
    this.#tried.set(id, event);
    if (this.#tried.size > MAX_TRIED) this.#tried.delete(this.#tried.keys().next().value!);
    return event;
  }

  // One at a time, so each event comes in once. A read that begins after a write always has it.
  #sync(): Promise<void> {
    const run = this.#last.then(() => this.#read());
    this.#last = run.catch(() => {});
    return run;
  }

  async #read(): Promise<void> {
    const from = this.#cursor;
    const news = await this.#use(async (store) => {
      try {
        return { whole: from === null, ...(await store.since(from)) };
      } catch (error) {
        if (!(error instanceof UnknownCursor)) throw error;
        return { whole: true, ...(await store.since(null)) };
      }
    });
    const changed = news.events.length > 0 || (news.whole && this.#events.length > 0);
    this.#events = news.whole ? news.events : [...this.#events, ...news.events];
    this.#cursor = news.cursor;
    if (changed) this.emit("news");
  }

  // A store that fails or is silent is opened again for the next call. The rest of the board goes on.
  async #use<T>(work: (store: Store) => Promise<T>): Promise<T> {
    const store = (this.#store ??= openStore(this.#address, this.#state));
    try {
      const result = await inTime(store.then(work), new Error("no answer in time"));
      this.#turn(false);
      return result;
    } catch (error) {
      if (error instanceof AlreadyClosed || error instanceof UnknownCursor) throw error;
      if (this.#store === store) this.#store = null;
      store.then((s) => s.close()).catch(() => {});
      this.#turn(true, error);
      throw new Refused(503, "The board cannot reach its messages. Its log says why.");
    }
  }

  #turn(down: boolean, error?: unknown): void {
    if (this.#down === down) return;
    this.#down = down;
    if (down) console.error(`Workstream board: the messages do not answer: ${mask(error instanceof Error ? error.message : "unknown error")}`);
    this.emit("news");
  }
}

function userName(): string {
  try {
    return userInfo().username;
  } catch {
    return "me"; // a container can run as a user without a name
  }
}

function same(given: unknown, token: string): boolean {
  const a = Buffer.from(typeof given === "string" ? given : ""), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Control characters could change the terminal of an agent that prints the text.
const clean = (text: string) => plain(text.toWellFormed());

// An agent does what the person wrote, so no word of it may change. The person writes it in another way instead.
function refuseSecret(text: string): void {
  const part = secretPart(text);
  if (part !== null) throw new Refused(400, `This part looks like a secret: "${part}". Write it in other words, or leave it out.`);
}

async function inTime<T>(work: Promise<T>, late: Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, fail) => (timer = setTimeout(fail, PATIENCE, late)))]);
  } finally {
    clearTimeout(timer);
  }
}

async function read(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  const all = async () => {
    // Without destroyOnReturn the connection would end before the answer.
    for await (const part of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += part.length;
      if (size <= MAX_BODY) parts.push(part);
      else if (size > MAX_READ) break;
    }
  };
  await inTime(all(), new Refused(408, "The body did not arrive in time"));
  if (size > MAX_BODY) throw new Refused(413, "This is too long for the board");
  return Buffer.concat(parts);
}

// Only the fields that belong to its type, so nobody can name an author, a time or a way in.
function parse(body: Buffer): Record<string, string | null> {
  const wrong = new Refused(400, "The body is not valid");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw wrong;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw wrong;
  const { type, ...rest } = value as Record<string, unknown>;
  const wanted = typeof type === "string" && Object.hasOwn(FIELDS, type) ? FIELDS[type]! : null;
  if (!wanted || Object.keys(rest).length !== wanted.length) throw wrong;
  if (!wanted.every((k) => Object.hasOwn(rest, k) && (typeof rest[k] === "string" || (k === "key" && rest[k] === null)))) throw wrong;
  if (typeof rest.text === "string" && rest.text.length > LONGEST) throw new Refused(413, `The text is too long. ${LONGEST} characters is the most.`);
  return value as Record<string, string | null>;
}
