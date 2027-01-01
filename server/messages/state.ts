// Works out threads, unread items and open decisions from the events. It runs in the server, the command and the browser.
import type { Author, Closing, Decision, Event, Item, MessageState, Thread } from "./types.ts";

// The decision that an event closes, or null.
export const closes = (e: Event): string | null => (e.type === "answer" || e.type === "withdrawn" ? e.decision : null);

// The person is one reader on every device. An agent is its session, whatever name it uses.
export const readerKey = (a: Author): string => (a.kind === "person" ? "person" : `agent:${a.session ?? `${a.name}@${a.machine}`}`);

// Subagents share a session, so the one that asked is its session and its name.
export const askerKey = (a: Author): string => (a.kind === "person" ? "person" : `${readerKey(a)}/${a.name}`);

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
      if (upTo?.thread === thread.id) for (const reader of new Set([readerKey(e.by), askerKey(e.by)])) thread.seen[reader] = Math.max(thread.seen[reader] ?? 0, upTo.items);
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

// The agent that began the thread and all that asked in it. What the person writes stays new for each, until it saw it itself.
// Earlier messages do not concern an agent that asked later.
export const concernsFrom = (t: Thread, a: Author): number =>
  askerKey(t.by) === askerKey(a) ? 0 : t.items.findIndex((e) => e.type === "decision" && askerKey(e.by) === askerKey(a));
export const concerned = (t: Thread): Author[] => [...new Map([t.by, ...t.decisions.map((d) => d.by)].map((a) => [askerKey(a), a])).values()];

// What others wrote in a thread since this reader last saw it. Most is new once for a session. What the person wrote to
// a concerned agent, and what closed a question of this agent, stays new until the agent saw it under its own name.
export function unread(thread: Thread, reader: Author): Item[] {
  const key = readerKey(reader), own = askerKey(reader);
  const seen = thread.seen[key] ?? 0, mine = thread.seen[own] ?? 0;
  const from = concernsFrom(thread, reader);
  const asked = new Set(thread.decisions.filter((d) => askerKey(d.by) === own).map((d) => d.id));
  const forMe = (e: Item, i: number) => (e.type === "message" ? from >= 0 && i >= from && e.by.kind === "person" : asked.has(closes(e) ?? "")) && askerKey(e.by) !== own;
  return thread.items.filter((e, i) => (i >= seen && readerKey(e.by) !== key) || (i >= mine && forMe(e, i)));
}

export type News = { thread: Thread; items: Item[] };

export const takesPart = (t: Thread, reader: string) => readerKey(t.by) === reader || t.items.some((e) => readerKey(e.by) === reader);

// What is new for one agent: only in threads that it began or wrote in.
export const newsFor = (state: MessageState, by: Author): News[] =>
  state.threads.filter((t) => takesPart(t, readerKey(by))).map((thread) => ({ thread, items: unread(thread, by) })).filter((n) => n.items.length);
