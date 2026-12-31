import http from "node:http";
import https from "node:https";
import { WebSocket } from "ws";
import { cleanFeed, cleanSteps, cleanWhole } from "./clean.ts";
import { Copy, type LiveMessage } from "./diff.ts";
import type { Whole } from "./share.ts";
import type { FeedItem, Machine, StoryStep } from "./types.ts";

const MB = 1024 * 1024;
const MAX_EVENT = 16 * MB;
const MAX_ANSWER = 32 * MB;
export const MAX_HEALTH = 10_000;
const CONNECT = 10_000;
const KEEP = 300;
const GATHER = 100; // many small diffs are checked as one
const FIRST_WAIT = 1000;
const LONGEST_WAIT = 30_000;
const LOOK_EVERY = 60_000;

export type Item = FeedItem | StoryStep;
type Events = { change: () => void; news: (peer: Peer, kind: "activity" | "story", items: Item[]) => void; watched: () => boolean; twin: (peer: Peer) => boolean };

const TOO_MUCH = "It sent too much data";
const PARTIAL = "A part of its data is not valid, or its board has another version";

const REFUSED = "Its board refuses this machine. Set the same owner there.";

class Trouble extends Error {}

type Got = { status: number; body: Buffer };

// Stops reading as soon as the answer is larger than `max`.
export async function ask(url: string, ms: number, max: number): Promise<Got> {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: "error" });
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > max) throw new Trouble(TOO_MUCH);
    parts.push(part);
  }
  return { status: res.status, body: Buffer.concat(parts) };
}

// Another board, read only through its address. Nothing that it sends is trusted.
export class Peer {
  name: string;
  base: string;
  found: boolean; // by discovery, not by hand
  listed = true; // still online in the tailnet
  cloud = false; // Tailscale says so. What the machine says about itself can only add to this.
  gone = false; // not on the board any more
  boot = "";
  whole: Whole | null = null;
  activity: Item[] = []; // newest first, with the ids of that machine
  story: Item[] = [];
  partial = false; // a part of what it sent was left out
  ok = false;
  heard = 0;
  note = "Not heard from yet";
  #on: Events;
  #quiet: number;
  #wake: (() => void) | null = null;

  constructor(name: string, base: string, found: boolean, quiet: number, on: Events) {
    this.name = name;
    this.base = base;
    this.found = found;
    this.#quiet = quiet;
    this.#on = on;
    void this.#follow();
  }

  get machine(): Machine {
    const kind = this.cloud ? "cloud" : (this.whole?.own.kind ?? "computer");
    return { name: this.name, kind, ok: this.ok, heardAt: this.heard ? new Date(this.heard).toISOString() : null, note: this.ok ? (this.partial ? PARTIAL : "") : this.note };
  }

  wake(): void {
    this.#wake?.();
  }

  get(path: string, ms = CONNECT, max = MAX_ANSWER): Promise<Got> {
    return ask(this.base + path, ms, max);
  }

  // While a page is open this holds one live stream. Otherwise it asks once a minute, so a laptop can rest.
  async #follow(): Promise<void> {
    let wait = FIRST_WAIT;
    while (!this.gone) {
      if (!this.listed) {
        this.#lost("It is not connected to Tailscale");
        await this.#sleep(5000);
        continue;
      }
      try {
        await this.#hello();
        const live = this.#on.watched();
        const good = () => (wait = FIRST_WAIT);
        if (live) (await this.#socket(good)) || (await this.#stream(good));
        else {
          await this.#news();
          this.#take(JSON.parse((await this.#want("/api/snapshot?own=1")).toString()));
          wait = FIRST_WAIT;
          if (!this.#on.watched()) await this.#sleep(LOOK_EVERY);
        }
        continue;
      } catch (error) {
        this.#lost(error instanceof Trouble ? error.message : error instanceof SyntaxError || (error as Error).message === "not valid" ? "It sent data that is not valid" : "It does not answer");
      }
      await this.#sleep(wait);
      wait = Math.min(LONGEST_WAIT, wait * 2);
    }
  }

  async #want(path: string, max = MAX_ANSWER): Promise<Buffer> {
    const { status, body } = await this.get(path, CONNECT, max);
    if (status === 403) throw new Trouble(REFUSED);
    if (status !== 200) throw new Trouble("Its board answers with an error");
    return body;
  }

  async #hello(): Promise<void> {
    const boot = bootOf(await this.#want("/api/health", MAX_HEALTH));
    if (!boot) throw new Trouble("Another program, or an older board, answers at its address");
    this.boot = boot;
    if (this.#on.twin(this)) throw new Trouble("This is the same board as another machine in the list");
  }

  async #news(): Promise<void> {
    this.activity = cleanFeed(JSON.parse((await this.#want(`/api/activity?own=1&limit=${KEEP}`)).toString()));
    const { status, body } = await this.get(`/api/story?own=1&limit=${KEEP}`);
    this.story = status === 200 ? cleanSteps(JSON.parse(body.toString())) : [];
  }

  // Holds the live connection until nobody watches. False: its board is older and does not have this address.
  #socket(good: () => void): Promise<boolean> {
    return new Promise((done, fail) => {
      const agent = this.base.startsWith("https:") ? https.globalAgent : http.globalAgent; // it knows about a proxy
      const ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/api/live?own=1`, { agent, maxPayload: MAX_EVENT, handshakeTimeout: CONNECT });
      const copy = new Copy<object>();
      let size = 0;
      let timer: NodeJS.Timeout | undefined;
      let taking: NodeJS.Timeout | undefined;
      let over = false;
      const end = (error: Error | null, found = true) => {
        over = true;
        clearTimeout(timer);
        clearTimeout(taking);
        ws.terminate();
        if (error) fail(error);
        else done(found);
      };
      // The board writes at least every 15 seconds, so a longer silence means that the machine sleeps.
      const listen = () => {
        clearTimeout(timer);
        timer = setTimeout(() => end(new Trouble("It is silent, so it may be asleep")), this.#quiet);
      };
      ws.on("unexpected-response", (_req: unknown, res: http.IncomingMessage) => {
        res.destroy();
        end(res.statusCode === 403 ? new Trouble(REFUSED) : null, false);
      });
      ws.on("error", (error: Error & { code?: string }) => end(error.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" ? new Trouble(TOO_MUCH) : error));
      ws.on("close", () => end(new Trouble("Its board stopped")));
      ws.on("open", () => {
        ws.pause(); // what comes now is newer than what this reads
        this.#news().then(() => over || (listen(), ws.resume()), end);
      });
      const take = () => {
        taking = undefined;
        try {
          this.#take(copy.data as object);
          good();
        } catch {
          end(new Error("not valid"));
        }
      };
      ws.on("message", (data: Buffer) => {
        if (over) return;
        listen();
        this.heard = Date.now();
        try {
          const message = JSON.parse(data.toString()) as LiveMessage;
          size = message.event === "snapshot" ? data.length : size + data.length;
          if (copy.take(message)) taking ??= setTimeout(take, GATHER);
          else if (message.event === "activity" || message.event === "story") this.#add(message.event, message.data);
        } catch {
          return end(new Error("not valid"));
        }
        // Many diffs could make the data grow without an end, so after this much it starts again with a snapshot.
        if (size > MAX_EVENT || !this.#on.watched()) end(null);
      });
    });
  }

  // The same for a board from before /api/live, which sends everything again on each change.
  async #stream(good: () => void): Promise<void> {
    const stop = new AbortController();
    const quiet = (ms: number) => setTimeout(() => stop.abort(), ms);
    let timer = quiet(CONNECT);
    try {
      const res = await fetch(`${this.base}/api/events?own=1`, { signal: stop.signal, redirect: "error" });
      if (res.status !== 200 || !res.body) throw new Trouble("Its board answers with an error");
      await this.#news();
      const decoder = new TextDecoder();
      let text = "";
      let seen = 0;
      const reader = res.body.getReader();
      for (;;) {
        // The board writes at least every 15 seconds, so a longer silence means that the machine sleeps.
        clearTimeout(timer);
        timer = quiet(this.#quiet);
        const { value, done } = await reader.read();
        if (done) throw new Trouble("Its board stopped");
        this.heard = Date.now();
        text += decoder.decode(value, { stream: true });
        for (let end; (end = text.indexOf("\n\n", seen)) !== -1; text = text.slice(end + 2), seen = 0) {
          this.#event(text.slice(0, end));
          good();
        }
        seen = Math.max(0, text.length - 1);
        if (text.length > MAX_EVENT) throw new Trouble(TOO_MUCH);
        if (!this.#on.watched()) return;
      }
    } catch (error) {
      if (stop.signal.aborted) throw new Trouble("It is silent, so it may be asleep");
      throw error;
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  }

  #event(block: string): void {
    const lines = block.split("\n");
    const data = lines.find((l) => l.startsWith("data: "))?.slice(6);
    if (!data) return;
    if (lines[0] === "event: snapshot") return this.#take(JSON.parse(data));
    const kind = lines[0] === "event: activity" ? "activity" : lines[0] === "event: story" ? "story" : null;
    if (kind) this.#add(kind, JSON.parse(data));
  }

  #add(kind: "activity" | "story", raw: unknown): void {
    const items: Item[] = kind === "story" ? cleanSteps(raw) : cleanFeed(raw);
    const keys = new Set(items.map(keyOf));
    this[kind] = [...items, ...this[kind].filter((x) => !keys.has(keyOf(x)))].sort((a, b) => b.at.localeCompare(a.at)).slice(0, KEEP);
    this.#on.news(this, kind, items);
  }

  #take(raw: { agents?: unknown[]; workstreams?: unknown[] }): void {
    const whole = cleanWhole(raw);
    this.partial = raw.agents?.length !== whole.agents.length || raw.workstreams?.length !== whole.workstreams.length;
    this.whole = whole;
    this.heard = Date.now();
    this.ok = true;
    this.#on.change();
  }

  #lost(note: string): void {
    const same = !this.ok && this.note === note;
    this.ok = false;
    this.boot = "";
    this.note = note;
    if (!same) this.#on.change();
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      this.#wake = () => (clearTimeout(timer), done());
    });
  }
}

const keyOf = (x: Item) => ("text" in x ? x.id : `${x.agentId} ${x.entryId ?? `${x.at} ${x.label} ${x.detail}`}`);

// What a board calls this run of itself, or null when another program answered.
export function bootOf(body: Buffer): string | null {
  try {
    const h = JSON.parse(body.toString());
    return h?.app === "workstream-board" && typeof h.boot === "string" ? h.boot.slice(0, 64) : null;
  } catch {
    return null;
  }
}
