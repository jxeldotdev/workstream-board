import { useSyncExternalStore } from "react";
import { Copy, type LiveMessage } from "../../../server/diff.ts";
import type { Snapshot, StoryStep } from "../../../server/types.ts";
import { dropped, fresh, hidden, stale, type Link } from "./link-state.ts";
import { viewOf, type View } from "./model.ts";
import { share } from "./share.ts";

// `connection` counts the connections that gave news. What a page read before the last one can have holes.
export type Live = Link & { view: View | null; connection: number };

const FIRST_WAIT = 1000, LONGEST_WAIT = 10_000;
const SILENCE = 35_000; // the server sends "alive" every 15 seconds
let live: Live = { view: null, connection: 0, state: "connecting", at: 0, retryAt: 0, old: false };
let source: WebSocket | null = null;
let timer = 0, watch = 0, wait = FIRST_WAIT, heard = false, last = 0;
const readers = new Set<() => void>();

function set(next: Partial<Live>): void {
  live = { ...live, ...next };
  readers.forEach((f) => f());
}

// Lines that happen while the page is open, newest first. The same item can come again with more in it.
// What happened without a connection does not come: read the address again when `connection` changes.
function channel<T>() {
  const seen = new Set<(items: T[]) => void>();
  return {
    tell: (items: T[]) => seen.forEach((f) => f(items)),
    on: (listener: (items: T[]) => void) => (seen.add(listener), () => void seen.delete(listener)),
  };
}
const story = channel<StoryStep>();
export const onStory: (listener: (steps: StoryStep[]) => void) => () => void = story.on;

// The board says that there are new messages. It sends only the news of them, and the page then reads what it does not have.
const messages = channel<never>();
export const onMessages: (listener: () => void) => () => void = messages.on;

// One connection for the whole app. The page does its own retries, so it can say when the next one is.
export function connect(): void {
  clearTimeout(timer);
  clearTimeout(watch);
  const before = source;
  source = null; // so its last events do nothing
  before?.close();
  heard = false;
  if (document.hidden) return;
  const s = (source = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`));
  const copy = new Copy<Snapshot>();
  const lose = (knownUntil: number) => {
    if (s !== source) return;
    source = null;
    s.close();
    clearTimeout(watch);
    const link = dropped(live, heard, Date.now(), wait);
    set({ ...link, at: Math.min(link.at, knownUntil) });
    heard = false;
    timer = window.setTimeout(connect, wait);
    wait = Math.min(LONGEST_WAIT, wait * 2);
  };
  // After sleep or a change of network the browser can hold a dead connection open, and gives no error.
  const listen = () => {
    clearTimeout(watch);
    watch = window.setTimeout(() => lose(last), SILENCE);
  };
  s.onmessage = ({ data }: MessageEvent<string>) => {
    if (s !== source) return;
    listen();
    last = Date.now();
    const message = JSON.parse(data) as LiveMessage | { event: "messages" };
    if (message.event === "messages") return messages.tell([]);
    if (message.event === "stale") return set(stale(live, message.data.since));
    if (message.event === "story") return story.tell(message.data);
    try {
      if (!copy.take(message)) return;
    } catch {
      return lose(last); // a diff is missing, and a new connection starts with everything
    }
    const connection = live.connection + (heard ? 0 : 1);
    wait = FIRST_WAIT;
    heard = true;
    set({ view: share(live.view, viewOf(copy.data as Snapshot)), connection, ...fresh(Date.now()) });
  };
  s.onclose = () => lose(Date.now());
  listen();
}
addEventListener("online", () => live.state === "lost" && connect());

// A hidden tab holds no connection, so the board rests when nobody looks at it.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) set(hidden(live, heard, Date.now()));
  else {
    wait = FIRST_WAIT;
    if (live.state === "live") set({ state: "connecting" });
  }
  connect();
});

const listenTo = (f: () => void) => (readers.add(f), () => void readers.delete(f));
export const useLive = () => useSyncExternalStore(listenTo, () => live);
export const useConnection = () => useSyncExternalStore(listenTo, () => live.connection);

/* Clocks. Everything that shows an age reads one of these two. */
function clockEvery(ms: number): () => number {
  const seen = new Set<() => void>();
  let id = 0;
  const read = () => Math.floor(Date.now() / ms) * ms;
  const listen = (f: () => void) => {
    seen.add(f);
    id ||= window.setInterval(() => seen.forEach((g) => g()), Math.min(ms, 1000));
    return () => {
      seen.delete(f);
      if (!seen.size) id = (clearInterval(id), 0);
    };
  };
  return () => useSyncExternalStore(listen, read);
}
export const useSecond = clockEvery(1000);
const useTenSeconds = clockEvery(10_000);
export const useNow = () => useTenSeconds() + 10_000; // rounded up, so an age is never negative
