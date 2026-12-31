import { useMemo, useSyncExternalStore } from "react";
import { laneWeight, type Lane, type View } from "./model.ts";

/* Which workstreams are folded away: the quiet ones, and those that the person hid */
export const QUIET_DAYS = 3;
const DAY = 86_400_000;

// The last time that anything in it changed: its files, its agents, its tasks or its pull requests.
export function changedAt(l: Lane): number {
  const times = [l.updatedAt, l.planAt, ...l.agents.map((a) => a.lastAt), ...l.prs.map((p) => p.updatedAt), ...l.tasks.flatMap((t) => t.changes.map((c) => c.at))];
  return Math.max(...times.map((t) => Date.parse(t ?? "")).filter(Number.isFinite)); // no known time gives -Infinity
}
export function isInactive(l: Lane, now: number): boolean {
  if (l.asks.length || l.agents.some((a) => a.status === "working" || a.status === "waiting")) return false;
  const at = changedAt(l);
  return Number.isFinite(at) && now - at > QUIET_DAYS * DAY;
}

// Set when the page opens. After that a lane never folds away by itself: it can only come back, and then it goes last.
export type Order = { ids: string[]; quiet: ReadonlySet<string> };
export function arrange(before: Order | null, lanes: Lane[], now: number): Order {
  const inactive = lanes.filter((l) => isInactive(l, now)).map((l) => l.id);
  if (!before) return { ids: [...lanes].sort((a, b) => laneWeight(a) - laneWeight(b)).map((l) => l.id), quiet: new Set(inactive) };
  const still = new Set(inactive), back = lanes.filter((l) => before.quiet.has(l.id) && !still.has(l.id)).map((l) => l.id), fresh = lanes.map((l) => l.id).filter((id) => !before.ids.includes(id));
  if (!back.length && !fresh.length) return before;
  return { ids: [...before.ids.filter((id) => !back.includes(id)), ...back, ...fresh], quiet: new Set([...before.quiet].filter((id) => !back.includes(id))) };
}

/* What the person chose. It wins over the rule, and stays in this browser */
export type Choice = "hide" | "show";
// `open` is for the sidebar and the page of all workstreams, `timeline` for the timeline.
export type Kept = { open: boolean; timeline: boolean; by: Record<string, Choice> };
const KEY = "board:hidden";
export function readHidden(store: Pick<Storage, "getItem">): Kept {
  try {
    const { open, timeline, by } = JSON.parse(store.getItem(KEY) ?? "") as Partial<Kept>;
    return { open: open === true, timeline: timeline === true, by: Object.fromEntries(Object.entries(by ?? {}).filter(([, c]) => c === "hide" || c === "show")) };
  } catch {} // nothing kept yet, or storage is off
  return { open: false, timeline: false, by: {} };
}
export function keepHidden(store: Pick<Storage, "setItem">, k: Kept): void {
  try {
    store.setItem(KEY, JSON.stringify(k));
  } catch {} // the choice then lasts until the page closes
}
export const isHidden = (id: string, quiet: View["quiet"], by: Kept["by"]) => (Object.hasOwn(by, id) ? by[id] === "hide" : !!quiet?.has(id));
// Showing a quiet one has to be remembered. Any other one goes back to the rule.
export function choose(k: Kept, id: string, hide: boolean, quiet: View["quiet"]): Kept {
  const { [id]: _, ...by } = k.by;
  return { ...k, by: hide ? { ...by, [id]: "hide" } : quiet?.has(id) ? { ...by, [id]: "show" } : by };
}

let kept: Kept | null = null;
const readers = new Set<() => void>(), tell = () => readers.forEach((f) => f());
const again = () => { kept = null; tell(); }; // another tab changed it
const listen = (f: () => void) => {
  if (!readers.size) addEventListener("storage", again);
  readers.add(f);
  return () => { if (readers.delete(f) && !readers.size) removeEventListener("storage", again); };
};
const current = () => (kept ??= readHidden(localStorage));
const set = (next: Kept) => { keepHidden(localStorage, kept = next); tell(); };
type Where = "open" | "timeline";
export const setOpen = (open: boolean, where: Where = "open") => set({ ...current(), [where]: open });

// Rows that were hidden or shown by hand a moment ago, with what was true before. They offer Undo in the same place.
export type Held = ReadonlyMap<string, { away: boolean; by: Choice | undefined }>;
let held: Held = new Map();
export const useHeld = () => useSyncExternalStore(listen, () => held);
export function setHidden(id: string, hide: boolean, quiet: View["quiet"]): void {
  held = new Map(held).set(id, { away: !hide, by: current().by[id] });
  set(choose(current(), id, hide, quiet));
}
export function undo(id: string): void {
  const was = held.get(id)?.by, { [id]: _, ...by } = current().by;
  held = new Map([...held].filter(([k]) => k !== id));
  set({ ...current(), by: was ? { ...by, [id]: was } : by });
}
export function settle(): void {
  if (!held.size) return;
  held = new Map();
  tell();
}

// `listed` is what a view draws: without the hidden ones, or with them at the end.
export function useHidden({ lanes, quiet }: Pick<View, "lanes" | "quiet">, where: Where = "open"): { shown: Lane[]; hidden: Lane[]; listed: Lane[]; open: boolean } {
  const { by, [where]: open } = useSyncExternalStore(listen, current);
  return useMemo(() => {
    const shown = lanes.filter((l) => !isHidden(l.top ?? l.id, quiet, by)), hidden = lanes.filter((l) => isHidden(l.top ?? l.id, quiet, by));
    return { shown, hidden, listed: open ? [...shown, ...hidden] : shown, open };
  }, [lanes, quiet, open, by]);
}
