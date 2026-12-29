import type { Agent, OutputEntry, OutputPage } from "../../../server/types.ts";
import { act } from "../data/words.ts";

// What is loaded of one agent's output, newest first. `holes` are entries with an unread part near them.
export type Log = { entries: OutputEntry[]; next: string | null; holes: string[]; newestGap: boolean };
export type Tab = "all" | "say" | "bad";

const oldest = (p: { entries: OutputEntry[] }) => p.entries.at(-1)?.id;
export const touches = (log: Log | null, page: OutputPage) => !!log?.entries[0] && page.entries.some((e) => e.id === log.entries[0]!.id);
const same = (a: OutputEntry, b: OutputEntry) => a.ok === b.ok && a.output === b.output && a.shotId === b.shotId;

// Puts a fresh newest page on top of what is loaded. If the two do not meet, only the page is kept,
// so the list never has a silent jump.
export function withNewest(log: Log | null, page: OutputPage): Log {
  const last = oldest(page);
  if (!log || !touches(log, page)) return { entries: page.entries, next: page.next, holes: page.gap && last ? [last] : [], newestGap: page.gap };
  const fresh = new Map(page.entries.map((e) => [e.id, e])), at = page.entries.findIndex((e) => e.id === log.entries[0]!.id);
  const keep = log.entries.map((e) => { const f = fresh.get(e.id); return f && !same(e, f) ? f : e; });
  // The newest page slides, so its unread part is marked once and not again each time.
  const holes = page.gap && !log.newestGap && last ? [...log.holes, last] : log.holes;
  return { entries: [...page.entries.slice(0, at), ...keep], next: log.next, holes, newestGap: page.gap };
}
export function withOlder(log: Log, page: OutputPage): Log {
  const last = oldest(page) ?? oldest(log);
  return { ...log, entries: [...log.entries, ...page.entries], next: page.next, holes: page.gap && last ? [...log.holes, last] : log.holes };
}
export const joined = (newer: OutputPage, older: OutputPage): OutputPage => ({ entries: [...newer.entries, ...older.entries], next: older.next, gap: newer.gap || older.gap });

export const inTab = (e: OutputEntry, tab: Tab) => tab === "all" || (tab === "bad" ? e.ok === false : e.kind !== "tool");

const field = (input: string | null, name: string) => input?.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1] ?? "";
const firstLine = (s: string | null) => s?.split("\n").find((l) => l.trim())?.trim() ?? "";

// One plain line for a tool call. The title is the tool with a short detail, or the agent's own words.
export function lineOf(e: OutputEntry): { verb: string; rest: string; code: boolean } {
  const cut = e.title.indexOf(" "), label = cut < 0 ? e.title : e.title.slice(0, cut), detail = cut < 0 ? "" : e.title.slice(cut + 1);
  if (label === "Bash" && !detail.includes(" ")) return { verb: "Ran", rest: firstLine(e.input) || detail || "a command", code: true };
  if (field(e.input, "subagent_type")) return { verb: "Started agent", rest: e.title, code: false };
  const said = act({ at: e.at, kind: "tool", label, detail }, "past");
  if ((said.verb === label && label !== "Read") || detail.includes(" ")) return { verb: "", rest: e.title, code: false };
  return said.rest ? said : { ...said, rest: field(e.input, "pattern") || field(e.input, "query"), code: true };
}

const SHORT = 12;
// A few lines more than the limit are shown, because a button for two lines saves nothing.
export function shorten(text: string): { text: string; lines: number; more: boolean } {
  const lines = text.split("\n"), more = lines.length > SHORT + 3;
  return { text: more ? lines.slice(0, SHORT).join("\n") : text, lines: lines.length, more };
}

// `entries` are in reading order.
export const asText = (entries: OutputEntry[]) => entries.map((e) => [e.title, e.text ?? e.input, e.output].filter(Boolean).join("\n")).join("\n\n");

// At work first, then who waits, then the one with the latest news.
export function runningFirst(agents: Agent[]): Agent[] {
  const rank = (a: Agent) => (a.status === "working" ? 0 : a.status === "waiting" ? 1 : 2);
  return [...agents].sort((a, b) => rank(a) - rank(b) || (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
}
