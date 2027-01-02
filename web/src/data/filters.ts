import type { Agent } from "../../../server/types.ts";
import { accountOf } from "../parts/who.tsx";
import { isFinished, isRunning, type Lane, type TaskView } from "./model.ts";

export const STATES = [
  ["all", "Everything"], ["building", "Running"], ["stopped", "Stopped"], ["review", "In review"], ["blocked", "Blocked"],
  ["ready", "Ready"], ["waiting", "Later"], ["done", "Done"],
] as const;
export type StateFilter = (typeof STATES)[number][0];
export type Filters = { ws: string; state: StateFilter; you: boolean; account: string; machine: string };

// An address typed by hand can hold anything: an unknown state means no filter.
export function filtersFrom(q: URLSearchParams): Filters {
  const state = STATES.find(([s]) => s === q.get("state"))?.[0] ?? "all";
  return { ws: q.get("ws") ?? "", state, you: q.get("you") === "1", account: q.get("account") ?? "", machine: q.get("machine") ?? "" };
}
const onPlace = (f: Filters) => f.account !== "" || f.machine !== "";
const placeMatches = (a: Agent, f: Filters) => (!f.account || accountOf(a) === f.account) && (!f.machine || a.machine === f.machine);
export const narrows = (f: Filters) => f.state !== "all" || f.you || onPlace(f);

const inState = (t: TaskView, s: StateFilter) => s === "all" || (s === "done" ? isFinished(t) : s === "building" ? isRunning(t) : t.stands === s);
// The number on a state button: what is left if you press it, with the other filters as they are.
export const countOf = (lanes: Lane[], state: StateFilter, f: Filters) =>
  lanes.reduce((n, l) => n + (f.ws && f.ws !== l.id ? 0 : l.tasks.filter((t) => taskMatches(t, { ...f, state })).length), 0);

export function taskMatches(t: TaskView, f: Filters): boolean {
  return (!f.you || t.asks.length > 0) && inState(t, f.state) && (!onPlace(f) || t.agents.some((a) => placeMatches(a, f)));
}
export function agentMatches(a: Agent, f: Filters): boolean {
  if ((f.you && !a.story.needsYou) || !placeMatches(a, f)) return false;
  return f.state === "all" || (f.state === "building" && a.status === "working");
}
export function laneMatches(l: Lane, f: Filters): boolean {
  if (f.ws && f.ws !== l.id) return false;
  if (!narrows(f)) return true;
  if (l.tasks.some((t) => taskMatches(t, f)) || l.own.some((a) => agentMatches(a, f))) return true;
  return f.you && f.state === "all" && !onPlace(f) && l.asks.length > 0;
}
