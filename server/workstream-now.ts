// What happens in a whole workstream, in one sentence, and what the small model gets to write it.
import { createHash } from "node:crypto";
import type { Agent, Task, Work, Workstream } from "./types.ts";
import { isChat } from "./words.ts";
import { latest } from "./workstreams.ts";

const MINUTE = 60_000;
const RECENT = 30 * MINUTE;
const LAG = 12 * MINUTE; // how long a sentence still fits while the agents go on
const HEAD_START = 10 * MINUTE; // how much newer an agent's own words must be to go before a summary
const MOST = 12;
const STANDS: Partial<Record<Task["state"], string>> = { review: "in review", blocked: "blocked" };
const WORK: Partial<Record<Work["is"], string>> = { running: "being built", stopped: "started, and nobody is at work on it" };
const standsAt = (t: Task) => (t.work && WORK[t.work.is]) ?? STANDS[t.state];
// Says that an agent runs, and nothing about the work.
const EMPTY = /^(?:Waiting for|Reading|Its record|Stopped before|Finished\.$|Running a quick check|Trying something out|Handing work)/;

export type Report = { goal: string; tasks: string[]; agents: string[]; of: string; at: string };
export type SavedNow = { at: string; now: string; of: string }; // `of` marks the report that it was written from

const time = (at: string | null) => Date.parse(at ?? "") || 0;
const active = (a: Agent) => a.status === "working" || a.status === "waiting";
const speaks = (a: Agent) => Boolean(a.story.now) && a.story.from !== "board";

// The facts of a workstream, or null when fewer than two agents have something to tell: one sentence needs no summary.
export function reportOf(w: Workstream, own: Agent[]): Report | null {
  const at = latest(own.map((a) => a.lastAt)) ?? "";
  const lines = own.filter((a) => (speaks(a) || a.story.blocked) && time(at) - time(a.lastAt) < RECENT)
    .sort((a, b) => Number(active(b)) - Number(active(a)) || time(b.lastAt) - time(a.lastAt)).slice(0, MOST)
    .map((a) => `${a.short} (${a.status}): ${[speaks(a) ? a.story.now : "", a.story.blocked ?? ""].filter(Boolean).join(" ")}`);
  if (lines.length < 2) return null;
  const first = (t: Task) => (t.work?.is === "running" ? 0 : 1);
  const tasks = w.tasks.filter(standsAt).sort((a, b) => first(a) - first(b)).slice(0, MOST).map((t) => `${t.title} (${standsAt(t)})`);
  const goal = w.kind === "plan" ? `${w.title}. ${w.summary}` : w.title;
  return { goal, tasks, agents: lines, of: createHash("sha256").update(JSON.stringify([goal, tasks, [...lines].sort()])).digest("hex").slice(0, 16), at };
}

// The saved sentence while it still fits, else the newest useful sentence of an agent.
export function nowIn(w: Workstream, own: Agent[], saved: SavedNow | undefined): string | null {
  const last = time(latest(own.map((a) => a.lastAt)));
  if (saved && (last - time(saved.at) <= (own.some(active) ? LAG : 0) || reportOf(w, own)?.of === saved.of)) return saved.now;
  return newestSentence(own, last);
}

// Agents at work go first, then a result of the last minutes. Words that say little count only when there is nothing else.
function newestSentence(own: Agent[], last: number): string | null {
  const says = own.filter(speaks);
  const clear = says.filter((a) => !isChat(a.story.now) && a.story.now.split(" ").length >= 6);
  const weight = (a: Agent) => time(a.story.at) + (a.story.from === "summary" ? HEAD_START : 0);
  const orders = [
    clear.filter(active), clear.filter((a) => last - time(a.lastAt) <= LAG), says.filter(active),
    own.filter((a) => a.status === "working" && a.story.now && !EMPTY.test(a.story.now)), clear, says,
  ];
  return orders.find((list) => list.length)?.sort((a, b) => weight(b) - weight(a))[0].story.now ?? null;
}
