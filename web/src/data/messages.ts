import { useSyncExternalStore } from "react";
import { messageState, unread } from "../../../server/messages/state.ts";
import type { Author, Event, Item, MessageState, Thread } from "../../../server/messages/types.ts";
import { share } from "./share.ts";

// `failed` with threads means that the last read went wrong, so they can be old.
export type Messages = MessageState & { status: "reading" | "ready" | "failed" };
type Page = { events?: Event[]; cursor?: string | null; token?: string };
// What the page may write. The server adds the author and the time. The id of a message stays the same when it is sent again.
export type Draft =
  | { type: "message"; id: string; thread: string; text: string }
  | { type: "answer"; thread: string; decision: string; key: string | null; text: string }
  | { type: "read"; thread: string; upTo: string };
export type Posted = { ok: true } | { ok: false; closed: boolean; why: string };

const ADDRESS = "/api/messages", TOO_LONG = 20_000, RETRY = 5000;
const EMPTY: Messages = { threads: [], waiting: [], ahead: [], status: "reading" };
export const ME: Author = { kind: "person", name: "" };

let now = EMPTY, events: Event[] = [], cursor: string | null = null, token = "", timer = 0;
const readers = new Set<() => void>();
const set = (next: Messages) => { now = share(now, next); readers.forEach((f) => f()); };
const listen = (f: () => void) => (readers.add(f), () => void readers.delete(f));
export const useMessages = () => useSyncExternalStore(listen, messagesNow);
export function messagesNow(): Messages { return now; }

async function read(from: string | null): Promise<void> {
  const answer = await fetch(ADDRESS + (from === null ? "" : `?since=${encodeURIComponent(from)}`), { signal: AbortSignal.timeout(TOO_LONG) });
  // The store does not know this place any more, so read all of it again.
  if (!answer.ok && from !== null && answer.status >= 400 && answer.status < 500) return read(null);
  if (!answer.ok) throw new Error(`status ${answer.status}`);
  const page = (await answer.json()) as Page, news = page.events ?? [];
  token = page.token ?? token;
  cursor = page.cursor ?? from;
  if (from === null) events = news;
  else if (news.length) events = [...events, ...news];
  if (from === null || news.length || now.status !== "ready") set({ ...messageState(events), status: "ready" });
}

let running: Promise<boolean> | null = null, next: Promise<boolean> | null = null;
// Reads what is new, and says whether that worked. A call during a read gets a read of its own after it.
export function pull(): Promise<boolean> {
  if (running) return (next ??= running.then(() => { next = null; return pull(); }));
  clearTimeout(timer);
  running = read(cursor).then(() => true, () => {
    set({ ...now, status: "failed" });
    timer = window.setTimeout(() => !document.hidden && void pull(), RETRY);
    return false;
  }).finally(() => { running = null; });
  return running;
}

const WHY: Record<number, string> = { 403: "The board did not accept it. Load the page again.", 413: "The text is too long for the board.", 503: "The board cannot reach its messages." };
const NO_ANSWER = "The board did not answer.";

// Sends one thing. A board that started again has a new token, so a refused one is sent once more with that.
export async function post(draft: Draft, again = true): Promise<Posted> {
  if (!token) await pull();
  const answer = await fetch(ADDRESS, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Board-Token": token }, body: JSON.stringify(draft), signal: AbortSignal.timeout(TOO_LONG),
  }).catch(() => null);
  if (answer?.ok) return { ok: true };
  if (answer?.status === 403 && again) {
    const old = token;
    if ((await pull()) && token !== old) return post(draft, false);
  }
  // Only the server knows what is wrong with the words, such as a part that looks like a secret.
  const told = answer?.status === 400 ? ((await answer.json().catch(() => null)) as { error?: string } | null)?.error : undefined;
  return { ok: false, closed: answer?.status === 409, why: answer ? (told ?? WHY[answer.status] ?? "The board could not keep it.") : NO_ANSWER };
}

export const unseen = (t: Thread): Item[] => unread(t, ME);

const told = new Map<string, string>(); // the last item of each thread that the board knows I saw
export async function markRead(t: Thread): Promise<void> {
  const last = t.items.at(-1);
  if (!last || !unseen(t).length || told.get(t.id) === last.id) return;
  told.set(t.id, last.id);
  if ((await post({ type: "read", thread: t.id, upTo: last.id })).ok) await pull();
  else told.delete(t.id);
}

// For tests: as if the page was just opened.
export function forget(): void {
  clearTimeout(timer);
  [now, events, cursor, token, running, next] = [EMPTY, [], null, "", null, null];
  told.clear();
  readers.forEach((f) => f());
}
