// Works out threads, unread items and open decisions from the events. It runs in the server, the command and the browser.
import type { Author, Closing, Decision, Event, Item, MessageState, Thread } from "./types.ts";

// The decision that an event closes, or null.
export const closes = (e: Event): string | null => (e.type === "answer" || e.type === "withdrawn" ? e.decision : null);

// The person is one reader on every device. An agent is its session, whatever name it uses.
export const readerKey = (a: Author): string => (a.kind === "person" ? "person" : `agent:${a.session ?? `${a.name}@${a.machine}`}`);

// Give it every event since the start, in the order of the store. An event that comes twice counts once.
export function messageState(events: Iterable<Event>): MessageState {
  const all = [...new Map([...events].map((e) => [e.id, e])).values()];
  const threads = new Map<string, Thread>();
  const closings = new Map<string, Closing>();
  for (const e of all) {
    if (e.type === "thread") threads.set(e.id, { id: e.id, title: e.title, plan: e.plan, ticket: e.ticket, by: e.by, at: e.at, lastAt: e.at, items: [], decisions: [], seen: {} });
    if ((e.type === "answer" || e.type === "withdrawn") && !closings.has(e.decision)) closings.set(e.decision, e);
  }

  const waiting: Decision[] = [];
  const ahead: Decision[] = [];
  const place = new Map<string, { thread: string; items: number }>(); // how many items its thread had, with this event
  const newest = new Map<Thread, number>();
  all.forEach((e, i) => {
    const thread = threads.get(e.thread);
    if (!thread) return;
    if (e.type === "read") {
      const upTo = place.get(e.upTo);
      const reader = readerKey(e.by);
      if (upTo?.thread === thread.id) thread.seen[reader] = Math.max(thread.seen[reader] ?? 0, upTo.items);
    } else {
      newest.set(thread, i);
      thread.lastAt = e.at;
      if (e.type !== "thread") thread.items.push(e);
      if (e.type === "decision") {
        const closing = closings.get(e.id) ?? null;
        const decision: Decision = { ...e, state: !closing ? "open" : closing.type === "answer" ? "answered" : "withdrawn", closing, holds: !closing && e.brief.waits !== null };
        thread.decisions.push(decision);
        if (!closing) (decision.holds ? waiting : ahead).push(decision);
      }
    }
    place.set(e.id, { thread: thread.id, items: thread.items.length });
  });
  return { threads: [...threads.values()].sort((a, b) => newest.get(b)! - newest.get(a)!), waiting, ahead };
}

// What others wrote in a thread since this reader last saw it.
export function unread(thread: Thread, reader: Author): Item[] {
  const key = readerKey(reader);
  return thread.items.slice(thread.seen[key] ?? 0).filter((e) => readerKey(e.by) !== key);
}
