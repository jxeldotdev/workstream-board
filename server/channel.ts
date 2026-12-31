import { diff, type LiveMessage, type Patch } from "./diff.ts";

const MAX_WAITING = 1024 * 1024; // characters that may wait for one reader, on top of one snapshot
const MAX_MISSED = 100;
const MAX_QUIET = 4; // pings without an answer
const NOTHING: Patch = { fields: {}, gone: [] };

// The part of a WebSocket that this file uses. `sent` runs when the message has left this program.
export type Wire = { send: (text: string, sent: () => void) => void; ping: () => void; terminate: () => void };
type Told = "activity" | "story" | "messages";
type Reader = { wire: Wire; messages: number; waiting: number; missed: Map<Told, unknown[]> | null; quiet: number };

// Sends one view of the board to all its readers. Each change is compared and written as JSON one time.
export class Channel {
  readers = new Map<Wire, Reader>();
  #view: () => object | null;
  #last: object | null = null;
  #n = 0;
  #whole: string | null = null; // #last as a message, made when somebody needs it

  constructor(view: () => object | null) {
    this.#view = view;
  }

  add(wire: Wire): void {
    const reader: Reader = { wire, messages: 0, waiting: 0, missed: null, quiet: 0 };
    this.readers.set(wire, reader);
    this.#last ??= this.#view();
    if (this.#last) this.#sendWhole(reader);
  }

  remove(wire: Wire): void {
    this.readers.delete(wire);
    if (!this.readers.size) this.#last = this.#whole = null;
  }

  // With `always`, a message goes out also when nothing changed, to say that the data is right again.
  push(always = false): void {
    const next = this.readers.size ? this.#view() : null;
    if (!next) return;
    const old = this.#last, patch = old && diff(old, next);
    if (old && !patch && !always) return;
    this.#last = next;
    this.#whole = null;
    this.#n++;
    const text = old ? write({ event: "diff", n: this.#n, data: patch ?? NOTHING }) : "";
    for (const r of this.readers.values()) {
      if (!old) this.#sendWhole(r);
      else if (this.#keepsUp(r, text)) this.#send(r, text);
    }
  }

  tell(event: Told, items: unknown[]): void {
    const text = write({ event, data: items } as LiveMessage);
    for (const r of this.readers.values()) {
      if (this.#keepsUp(r, text)) this.#send(r, text);
      else r.missed?.set(event, [...items, ...(r.missed.get(event) ?? [])].slice(0, MAX_MISSED));
    }
  }

  // A short message to one reader or to all. One that is behind goes without it.
  say(message: LiveMessage, to?: Wire): void {
    const text = write(message);
    for (const r of this.readers.values()) if ((!to || r.wire === to) && this.#keepsUp(r, text)) this.#send(r, text);
  }

  // Ends the connections to computers that sleep or left the network.
  check(): void {
    this.say({ event: "alive" });
    for (const r of this.readers.values()) {
      if (r.quiet++ < MAX_QUIET) r.wire.ping();
      else r.wire.terminate();
    }
  }

  heard(wire: Wire): void {
    const reader = this.readers.get(wire);
    if (reader) reader.quiet = 0;
  }

  // A slow reader gets nothing until its queue is empty, and then the newest snapshot and items.
  #keepsUp(r: Reader, text: string): boolean {
    if (!r.missed && r.waiting && r.waiting + text.length > MAX_WAITING) r.missed = new Map();
    return !r.missed;
  }

  #sendWhole(r: Reader): void {
    this.#whole ??= write({ event: "snapshot", n: this.#n, data: this.#last });
    this.#send(r, this.#whole, 0);
  }

  #send(r: Reader, text: string, size = text.length): void {
    r.messages++;
    r.waiting += size;
    r.wire.send(text, () => {
      r.messages--;
      r.waiting -= size;
      if (r.messages || !r.missed || !this.readers.has(r.wire)) return;
      const { missed } = r;
      r.missed = null;
      this.#sendWhole(r);
      for (const [event, items] of missed) this.#send(r, write({ event, data: items } as LiveMessage));
    });
  }
}

const write = (message: LiveMessage) => JSON.stringify(message);
