import type { Agent, StoryStep } from "../../../server/types.ts";
import type { Lane, View } from "../data/model.ts";
import { plansOf } from "../data/linked-plans.ts";
import { taskAt } from "../data/model.ts";

export const MAX_LINES = 1000;
const QUIET = 30_000, SLOT = 120_000, GAP = 15 * 60_000;

export type Hole = { from: string; to: string }; // steps that the page never received
export type Steps = { items: StoryStep[] | null; holes: Hole[]; failed: boolean };
export const NOTHING: Steps = { items: null, holes: [], failed: false };

/* The tabs of the feed */
export const KINDS = [["", "Everything"], ["shot", "Screenshots"], ["asked", "Questions"]] as const;
export type Kind = (typeof KINDS)[number][0];
export const kindFrom = (q: URLSearchParams): Kind => KINDS.find(([k]) => k === q.get("kind"))?.[0] ?? "";
export const isKind = (i: StoryStep, k: Kind) => (k === "shot" ? i.shotId !== null : k === "" || i.kind === k);

// Newest first. A step can come again with new words or its screenshot. One that did not change stays the
// same object, so its row is not drawn again.
export function merge(old: StoryStep[], news: StoryStep[]): StoryStep[] {
  const all = new Map(old.map((i) => [i.id, i]));
  for (const i of news) {
    const had = all.get(i.id), next = { ...i, shotId: i.shotId ?? had?.shotId ?? null };
    if (JSON.stringify(had) !== JSON.stringify(next)) all.set(i.id, next);
  }
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_LINES);
}

// Adds a full read. When it is full and does not reach back to the steps we have, there is a hole.
export function mergeRead(feed: Steps, read: StoryStep[], limit: number): Steps {
  const newest = feed.items?.[0]?.at, oldest = read.at(-1)?.at;
  const hole = newest && oldest && read.length >= limit && oldest > newest ? [{ from: newest, to: oldest }] : [];
  return { items: merge(feed.items ?? [], read), holes: [...hole, ...feed.holes].slice(0, 20), failed: false };
}

export type Who = { agent: Agent; lane: Lane };
export const whoIs = (view: View): Map<string, Who> => new Map(plansOf(view).flatMap((lane) => lane.agents.map((agent): [string, Who] => [agent.id, { agent, lane }])));

/* Events: steps that one agent tells close together, about one task */
export type Event = { id: string; agentId: string; start: number; last: number; steps: StoryStep[] };

// An event ends after 30 s of silence, or at the next even minute of the clock. The clock does not
// depend on older steps, so an event stays the same when the oldest steps are dropped.
export function eventsOf(items: StoryStep[], who: Map<string, Who> = new Map()): Event[] {
  const out: Event[] = [], open = new Map<string, Event & { task: string | null }>();
  for (const i of items.toReversed()) {
    const at = Date.parse(i.at), e = open.get(i.agentId), agent = who.get(i.agentId)?.agent, task = agent ? taskAt(agent, i.at) : null;
    if (e && e.task === task && at - e.last < QUIET && Math.floor(at / SLOT) === Math.floor(e.start / SLOT)) {
      e.steps.unshift(i);
      e.last = at;
    } else {
      const next = { id: `${i.agentId}:${at}`, agentId: i.agentId, start: at, last: at, steps: [i], task };
      open.set(i.agentId, next);
      out.push(next);
    }
  }
  return out.sort((a, b) => b.start - a.start || a.id.localeCompare(b.id)); // by start, so an event that grows never jumps
}

// What stands above event `e`: a hole in the steps, or a long silence.
export function between(newer: Event | undefined, e: Event, holes: Hole[]): { hole: Hole } | { quiet: number } | null {
  if (!newer) return null;
  const hole = holes.find((h) => e.start <= Date.parse(h.from) && newer.start >= Date.parse(h.to));
  if (hole) return { hole };
  return newer.start - e.last > GAP ? { quiet: newer.start - e.last } : null;
}
