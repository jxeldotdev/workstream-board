// What a task stands at: what the words of its plan mean, and whether somebody is at work on it now. The page uses this file too.
import { hadTask } from "./turns.ts";
import type { Agent, Task, TaskState, Work } from "./types.ts";

// The words for the person who approves and decides.
export const PERSON = "(?:you|me|the owner|the user|the person)";
export const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, "");

const WAITS = /^(?:still )?wait(?:s|ing)?(?= (?:on|for)\b|$|[,;:.(])/;
// "to be merged to main" and "until 02 is merged" tell what comes, not what is.
const NOT_MERGED = /\b(?:not (?:yet )?(?:been )?|(?:to|will|can|must|should) be |(?:when|once|until|till)\b[^,;.]*?\b)merged\b(?: (?:in)?to (?:main|stage))?/g;
const DROPPED = /^(?:dropped|cancell?ed)\b/;
const OUT = /^(?:dropped|cancell?ed|deferred|postponed|folded into|closed(?=\s*$|\s*[.,;:!?()]|\s+[-\u2013\u2014])|superseded|replaced by|abandoned|not needed|no longer needed|out of scope)\b/;
const PART = /^(?:partial(?:ly)?|half)\b|\b(?:half|partly|partially) (?:\w+ )?(?:done|built|merged|finished)\b|\bpart (?:\w{1,3} )?(?:is )?(?:done|built|merged|finished)\b/;
const words = (state: string) => plain(state).toLowerCase().replace(/^[^a-z0-9#]+/, "");
export const isDropped = (state: string) => DROPPED.test(words(state));
// Left out of the work. The plan-state skill knows only "dropped" and "cancelled", so a task after one of the others still waits.
export const isOut = (state: string) => OUT.test(words(state));
// The word of the plan for a task that is left out, such as "Deferred".
export const outWord = (state: string): string | null => {
  const word = words(state).match(OUT)?.[0];
  return word ? word.charAt(0).toUpperCase() + word.slice(1).replace(/ (?:into|by)$/, "") : null;
};

// "part": started and not finished, and nobody says that it goes on. "unclear": words that only a person understands.
export type Said = Exclude<TaskState, "ready"> | "part" | "unclear";

// The start of the cell decides. When it is no known word, the first match anywhere in the cell does.
// For the words that both know, kind() in the state.py of the plan-state skill gives the same.
export function readWords(text: string): Said {
  const t = words(text).replace(/\b(?:unblocked|(?:not|no longer|was|were|previously) blocked)\b[\s,;:.-]*/g, "");
  if (!t || /^(?:not started|to ?do\b|planned\b)/.test(t)) return "waiting";
  if (OUT.test(t)) return "done";
  if (t.startsWith("blocked") || WAITS.test(t)) return "blocked";
  if (/^(?:building|in progress|running)\b/.test(t)) return "building";
  if (/^(?:(?:in )?review|ready (?:for review|to (?:be )?merged?)|(?:pr|pull request) (?:is )?(?:open|ready))\b/.test(t)) return "review";
  if (/^ready\b/.test(t)) return "waiting";
  const said = t.replace(NOT_MERGED, "");
  const merged = /^(?:pr\s+)?(?:#\d+\s+)?merged\b/.test(said);
  if (!merged && !said.startsWith("done") && PART.test(said)) return "part";
  if (said.includes("merged to main")) return "main";
  if (/merged (?:in)?to stage/.test(said) || said.includes("stage pr")) return "stage";
  if (merged) return "main";
  if (said.startsWith("done")) return "done";
  if (said.includes("review")) return "review";
  if (said.includes("blocked")) return "blocked";
  if (said.includes("not started")) return "waiting";
  return "unclear";
}
// In the data, "building" stands for every task that was started, because an older board knows no other word for it.
export const stateOf = (said: Said): TaskState => (said === "part" || said === "unclear" ? "building" : said);

const FRESH = 20 * 60_000; // how long a change of STATE.md counts as a sign of work
const NEAR = 60_000; // an agent that was at work this close to the change can have made it
const CLOCKS = 2 * 60_000; // how far the clocks of two machines can differ

const isWorking = (a: Agent) => a.status === "working";
const time = (at: string | null) => Date.parse(at ?? "") || 0;
const latest = (times: (string | null)[]) => times.reduce((a, b) => (time(b) > time(a) ? b : a), null);

// The plans that a plan is part of, the nearest first. `partOf` has the plan that each one names.
// A plan that is part of itself, through others or not, has none.
export function plansAbove(id: string, partOf: ReadonlyMap<string, string | null>): string[] {
  const way = [id];
  for (let up = partOf.get(id); up && partOf.has(up); up = partOf.get(up)) {
    const met = way.indexOf(up);
    if (met >= 0) return way.slice(1, met + 1);
    way.push(up);
  }
  return way.slice(1);
}

// `above`: the agents of the plans that this one is part of. `quiet`: the machines that stopped sending. `from`: the machine of the plan.
type Around = { above?: Agent[]; quiet?: ReadonlySet<string>; from?: string };

// The one rule for "running". `own` are the agents of the plan.
export function workIn(own: Agent[], planAt: string | null, now: number, { above = [], quiet = new Set(), from = "" }: Around = {}): (t: Pick<Task, "id" | "state" | "stateText">) => Work | null {
  const all = [...own, ...above], leads = all.filter((a) => !a.taskId);
  const others = leads.some((a) => (isWorking(a) || a.status === "waiting") && !quiet.has(a.machine));
  const isAway = (a: Agent) => a.status !== "done" && quiet.has(a.machine);
  const lost = leads.find(isAway)?.machine;
  const at = time(planAt), age = now - at;
  const near = all.filter((a) => a.spans.some((s) => time(s.from) <= at + NEAR && (s.to ? time(s.to) : Infinity) >= at - NEAR));
  // A change that only agents made that have stopped since is no sign of work.
  const fresh = age < FRESH && age > -CLOCKS && (!near.length || near.some(isWorking));
  return (t) => {
    const had = own.filter((a) => hadTask(a, t.id)), mine = had.filter((a) => a.taskId === t.id);
    const busy = mine.find(isWorking), asks = mine.find((a) => a.status === "waiting");
    const last = latest(had.map((a) => (a.taskId === t.id ? a.lastAt : (a.turns[a.turns.findLastIndex((x) => x.taskId === t.id) + 1]?.from ?? a.lastAt))));
    const is = (is: Work["is"], by: Work["by"], since = last ?? planAt): Work => ({ is, by, since });
    const away = (machine: string): Work => ({ ...is("unknown", "away"), machine });
    if (busy) return is("running", "agent", busy.lastAt);
    if (["main", "stage", "done"].includes(t.state)) return null;
    if (asks) return is("waiting", "agent", asks.lastAt);
    if (t.state !== "building") return null;
    const said = readWords(t.stateText);
    if (said === "unclear") return is("unknown", "words");
    const gone = mine.find(isAway);
    if (gone) return away(gone.machine);
    if (said !== "part") {
      if (fresh || others) return is("unknown", "others");
      if (lost) return away(lost);
      if (quiet.has(from) && !had.length) return away(from);
    }
    return is("stopped", last ? "agent" : "plan");
  };
}
