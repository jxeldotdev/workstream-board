import { useSyncExternalStore } from "react";
import { ulid } from "../../../server/messages/id.ts";
import type { Decision } from "../../../server/messages/types.ts";
import { messagesNow, post, pull, type Draft } from "./messages.ts";

/* What the person wrote and the board does not have yet. It stays in the browser, also after a reload */

type Written = Exclude<Draft, { type: "read" }>;
type Without<D> = D extends { id: string } ? Omit<D, "id"> : D;
// `sent`: the board has it, and it shows with the next read. `late`: another answer came first.
export type Unsent = { id: string; at: string; state: "sending" | "sent" | "failed" | "late"; why: string; draft: Written };

const UNSENT = "board:unsent", DRAFTS = "board:drafts";
function load<T>(key: string, empty: T): T {
  try { return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? empty; } catch { return empty; }
}
function store(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {} // it then lasts only as long as the page
}

let list = load<Unsent[]>(UNSENT, []).filter((u) => u.state !== "sent").map((u): Unsent => (u.state === "sending" ? { ...u, state: "failed", why: "The page closed before the board answered." } : u));
const here = new Set<string>(); // decisions that this page answered
const readers = new Set<() => void>();
function set(next: Unsent[]): void {
  list = next;
  store(UNSENT, list);
  readers.forEach((f) => f());
}
const change = (id: string, to: Partial<Unsent>) => set(list.map((u) => (u.id === id ? { ...u, ...to } : u)));
export const discard = (id: string) => set(list.filter((u) => u.id !== id));
const listen = (f: () => void) => (readers.add(f), () => void readers.delete(f));
export const useOutbox = () => useSyncExternalStore(listen, () => list);
export const answeredHere = (decision: string) => here.has(decision);

// True when the board has it after all: its answer to the page can get lost on the way.
function arrived({ draft: d }: Unsent): boolean {
  const thread = messagesNow().threads.find((t) => t.id === d.thread);
  if (d.type === "message") return !!thread?.items.some((e) => e.id === d.id);
  const closing = thread?.decisions.find((x) => x.id === d.decision)?.closing;
  return closing?.type === "answer" && closing.by.kind === "person" && closing.key === d.key && closing.text === d.text;
}

async function send(u: Unsent): Promise<void> {
  const answer = await post(u.draft);
  if (answer.ok) {
    if (u.draft.type === "answer") here.add(u.draft.decision);
    change(u.id, { state: "sent" });
    await pull();
    return discard(u.id);
  }
  if ((await pull()) && arrived(u)) {
    if (u.draft.type === "answer") here.add(u.draft.decision);
    return discard(u.id);
  }
  change(u.id, { state: answer.closed ? "late" : "failed", why: answer.why });
}

export function submit(what: Without<Written>): void {
  const id = ulid(Date.now()), draft: Written = what.type === "message" ? { ...what, id } : what;
  const u: Unsent = { id, at: new Date().toISOString(), state: "sending", why: "", draft };
  // One answer for each decision: a new one takes the place of one that failed.
  set([...list.filter((o) => draft.type !== "answer" || o.draft.type !== "answer" || o.draft.decision !== draft.decision), u]);
  void send(u);
}
export function retry(u: Unsent): void {
  change(u.id, { state: "sending", why: "" });
  void (async () => {
    // It may have arrived the first time.
    if ((await pull()) && arrived(u)) return discard(u.id);
    await send(u);
  })();
}
export const answerOf = (all: Unsent[], d: Decision) => all.find((u) => u.draft.type === "answer" && u.draft.decision === d.id);

// Half written text of a thread or a decision.
let drafts = load<Record<string, string>>(DRAFTS, {});
export function setDraft(key: string, text: string): void {
  const { [key]: _, ...rest } = drafts;
  drafts = text ? { ...rest, [key]: text } : rest;
  store(DRAFTS, drafts);
  readers.forEach((f) => f());
}
export const useDraft = (key: string) => useSyncExternalStore(listen, () => drafts[key] ?? "");
export const draftOf = (key: string) => drafts[key] ?? "";
// Puts text after what is written there already.
export const addDraft = (key: string, text: string) => setDraft(key, [draftOf(key), text].filter((x) => x.trim()).join("\n\n"));
export const forgetOutbox = () => { here.clear(); drafts = {}; set([]); };
