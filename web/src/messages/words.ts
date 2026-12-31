import type { Author, Brief, Decision, Item, Option, Thread } from "../../../server/messages/types.ts";
import { day } from "../data/words.ts";

export const nameOf = (a: Author) => (a.kind === "person" ? "You" : a.name);
export const letter = (key: string) => key.toUpperCase();
export const optionOf = (b: Brief, key: string | null): Option | undefined => b.options.find((o) => o.key === key);
// "A, One in ten first"
export const called = (b: Brief, key: string | null) => { const o = optionOf(b, key); return o ? `${letter(o.key)}, ${o.label}` : letter(key ?? ""); };
// The recommended option comes first, and the others keep their order.
export const inOrder = (b: Brief) => [...b.options].sort((x, y) => Number(y.key === b.recommend.key) - Number(x.key === b.recommend.key));
export const others = (b: Brief) => (b.options.length > 2 ? "Other options" : "Other option");
// "Yes, delete them now". A label that is itself a yes or a no, or that starts with a name such as API, keeps its form.
export const yesTo = (o: Option) => (/^(?:yes|no)\b/i.test(o.label) ? `Yes, choose ${letter(o.key)}` : `Yes, ${/^\p{Lu}\p{Ll}/u.test(o.label) && !/^\p{L}+day\b/u.test(o.label) ? o.label[0]!.toLowerCase() + o.label.slice(1) : o.label}`);
// The same words that `msg ask` looks for.
export const isFinal = (b: Brief) => /^\W*(?:(?:it|this|that) )?(?:(?:cannot|can not|can['’]t) be (?:undone|reversed)|(?:is )?irreversible)/i.test(b.undo);

const VIA: Record<string, string> = { tailnet: "over the tailnet", "this computer": "on this computer" };
export const viaWords = (via: string) => VIA[via] ?? via;

// One line without the marks of Markdown.
export const plainLine = (text: string) => text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*(?:#+|>|[-*+]|\d+\.)\s+/gm, "").replace(/\*\*|__|`|~~/g, "").replace(/\s+/g, " ").trim();

export function lastLine(t: Thread): string {
  const e = t.items.at(-1);
  if (!e) return "Nothing written yet";
  const asked = "decision" in e ? t.decisions.find((d) => d.id === e.decision) : undefined;
  const says = e.type === "message" ? plainLine(e.text) || "Code" : e.type === "decision" ? e.title
    : e.type === "withdrawn" ? `took back: ${asked?.title ?? "a question"}` : e.key ? `chose ${asked ? called(asked.brief, e.key) : letter(e.key)}` : plainLine(e.text);
  return e.type === "withdrawn" || (e.type === "answer" && e.key) ? `${nameOf(e.by)} ${says}` : `${nameOf(e.by)}: ${says}`;
}

/* Which thread stands where. Each one shows once, in the first group that fits */
export type Groups = { waiting: Thread[]; ahead: Thread[]; rest: Thread[] };
export function groupsOf(threads: Thread[], waiting: Decision[], ahead: Decision[]): Groups {
  const by = (list: Decision[]) => [...new Set(list.map((d) => d.thread))].flatMap((id) => threads.find((t) => t.id === id) ?? []);
  const first = by(waiting), second = by(ahead).filter((t) => !first.includes(t));
  return { waiting: first, ahead: second, rest: threads.filter((t) => !first.includes(t) && !second.includes(t)) };
}

/* The rows of a chat */
export type Row = { item: Item; day: string | null; head: boolean };
const TOGETHER = 5 * 60_000;
const writer = (a: Author) => (a.kind === "person" ? "person" : `${a.session ?? ""}|${a.name}|${a.machine}`);
export function rowsOf(items: Item[], now: number): Row[] {
  const out: Row[] = [];
  let last: Item | null = null, lastDay = "";
  for (const item of items) {
    const its = dayName(item.at, now), was: Item | null = last;
    last = item;
    // What closes a question right after it shows in the card of that question.
    if ((item.type === "answer" || item.type === "withdrawn") && was?.id === item.decision) continue;
    const apart = its !== lastDay, near = was?.type === "message" && item.type === "message" && writer(was.by) === writer(item.by) && Math.abs(Date.parse(item.at) - Date.parse(was.at)) < TOGETHER;
    out.push({ item, day: apart ? its : null, head: apart || !near });
    lastDay = its;
  }
  return out;
}
export function dayName(at: string, now: number): string {
  const its = day(at);
  return its === day(now) ? "Today" : its === day(now - 86_400_000) ? "Yesterday" : its;
}
