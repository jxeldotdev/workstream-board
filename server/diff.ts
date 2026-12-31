import type { FeedItem, Stale, StoryStep } from "./types.ts";

// What changed between two values of JSON. The board makes it, and the page and other boards apply it.
export type Patch =
  | { set: unknown } // a new value
  | { fields: Record<string, Patch>; gone: string[] } // an object
  | { from: number; cut: number; put: unknown[] } // a list: at `from`, take `cut` items out and put these in
  | { items: [string, Patch][]; gone: string[]; put: [number, unknown][]; order?: [number, string[]] }; // a list whose items have an id

// The messages on /api/live. `n` goes up by one with each diff, so a reader sees when one is missing.
export type LiveMessage =
  | { event: "snapshot"; n: number; data: unknown }
  | { event: "diff"; n: number; data: Patch }
  | { event: "activity"; data: FeedItem[] }
  | { event: "story"; data: StoryStep[] }
  | { event: "stale"; data: Stale }
  | { event: "messages"; data: [] } // there is something new to read at /api/messages
  | { event: "alive" };

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

// Null when both are the same. Equal objects end the search at once, so unchanged parts cost nothing.
export function diff(old: unknown, next: unknown): Patch | null {
  if (old === next) return null;
  if (Array.isArray(old) && Array.isArray(next)) return listDiff(old, next);
  if (!isObject(old) || !isObject(next)) return { set: next };
  const fields: [string, Patch][] = [];
  for (const [k, value] of Object.entries(next)) {
    if (value === undefined) continue; // JSON leaves it out
    const patch = old[k] === undefined ? { set: value } : diff(old[k], value);
    if (patch) fields.push([k, patch]);
  }
  const gone = Object.keys(old).filter((k) => old[k] !== undefined && next[k] === undefined);
  return fields.length || gone.length ? { fields: Object.fromEntries(fields), gone } : null;
}

// The items by their id, or null when the list is empty, an item has no id or two have the same one.
function byId(list: unknown[]): Map<string, unknown> | null {
  const out = new Map<string, unknown>();
  for (const item of list) {
    const id = isObject(item) ? (item.id ?? item.key) : null; // a pull request has a key
    if (typeof id !== "string" || out.has(id)) return null;
    out.set(id, item);
  }
  return out.size ? out : null;
}

function listDiff(old: unknown[], next: unknown[]): Patch | null {
  const was = byId(old), is = was && byId(next);
  if (!was || !is) return windowDiff(old, next);
  const items: [string, Patch][] = [];
  const put: [number, unknown][] = [];
  const now: string[] = [];
  let i = 0;
  for (const [id, item] of is) {
    const patch = was.has(id) ? diff(was.get(id), item) : null;
    if (patch) items.push([id, patch]);
    if (was.has(id)) now.push(id);
    else put.push([i, item]);
    i++;
  }
  const gone = [...was.keys()].filter((id) => !is.has(id));
  const kept = [...was.keys()].filter((id) => is.has(id));
  const [from, after] = ends(kept, now, (a, b) => a === b);
  const moved = from < now.length;
  if (!items.length && !gone.length && !put.length && !moved) return null;
  return { items, gone, put, ...(moved && { order: [from, now.slice(from, now.length - after)] }) };
}

// The part between the first and the last difference. A list that only grows costs only its new items.
function windowDiff(old: unknown[], next: unknown[]): Patch | null {
  const [from, after] = ends(old, next, (a, b) => !diff(a, b));
  if (from === old.length && from === next.length) return null;
  return { from, cut: old.length - from - after, put: next.slice(from, next.length - after) };
}

// How many items are the same at the start, and at the end.
function ends<T>(a: T[], b: T[], same: (a: T, b: T) => boolean): [number, number] {
  const most = Math.min(a.length, b.length);
  let start = 0, end = 0;
  while (start < most && same(a[start] as T, b[start] as T)) start++;
  while (end < most - start && same(a[a.length - 1 - end] as T, b[b.length - 1 - end] as T)) end++;
  return [start, end];
}

const wrong = (): never => {
  throw new Error("not valid");
};

// Another machine can send text where a number belongs.
const isPlace = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;

// Gives the new value. It never changes `old`, and unchanged parts stay the same objects.
export function apply(old: unknown, patch: Patch): unknown {
  if ("set" in patch) return patch.set;
  if ("fields" in patch) {
    if (!isObject(old)) return wrong();
    const fields = Object.entries(patch.fields);
    if (!fields.length && !patch.gone.length) return old;
    const gone = new Set(patch.gone);
    // Built from entries, so a field named "__proto__" from another machine is only a field.
    return Object.fromEntries([...Object.entries(old), ...fields.map(([k, p]) => [k, apply(Object.hasOwn(old, k) ? old[k] : undefined, p)] as const)].filter(([k]) => !gone.has(k)));
  }
  if (!Array.isArray(old)) return wrong();
  if ("from" in patch) {
    const { from, cut, put } = patch;
    if (!isPlace(from) || !isPlace(cut) || from + cut > old.length || !Array.isArray(put)) wrong();
    if (!cut && !put.length) return old;
    return [...old.slice(0, from), ...put, ...old.slice(from + cut)];
  }
  return applyItems(old, patch);
}

function applyItems(old: unknown[], patch: Extract<Patch, { items: unknown }>): unknown[] {
  const known = byId(old) ?? wrong();
  if (![patch.gone, patch.items, patch.put].every(Array.isArray)) wrong();
  // Each id once, or a small message could copy one big item many times.
  if (new Set(patch.items.map(([id]) => id)).size !== patch.items.length) wrong();
  for (const id of patch.gone) known.delete(id);
  for (const [id, p] of patch.items) known.has(id) ? known.set(id, apply(known.get(id), p)) : wrong();
  const ids = [...known.keys()];
  if (patch.order) {
    const [from, order] = patch.order;
    if (!isPlace(from) || !Array.isArray(order)) wrong();
    const moved = new Set(ids.slice(from, from + order.length));
    // Each id once: a list that names one big item many times would fill the memory.
    if (moved.size !== order.length || new Set(order).size !== order.length || !order.every((id) => moved.has(id))) wrong();
    order.forEach((id, i) => (ids[from + i] = id));
  }
  const out: unknown[] = [];
  let next = 0;
  for (const [at, item] of patch.put) {
    if (!isPlace(at)) wrong();
    while (out.length < at && next < ids.length) out.push(known.get(ids[next++] as string));
    if (out.length !== at) wrong();
    out.push(item);
  }
  while (next < ids.length) out.push(known.get(ids[next++] as string));
  return out;
}

// What a board sent, kept up to date with its diffs.
export class Copy<T> {
  data: T | null = null;
  #n = 0;

  // True when the message brought data. It throws when a diff is missing or does not fit: then connect again.
  take(message: LiveMessage): boolean {
    if (message.event !== "snapshot" && message.event !== "diff") return false;
    if (message.event === "snapshot") this.data = message.data as T;
    else {
      if (this.data === null || message.n !== this.#n + 1) wrong();
      try {
        this.data = apply(this.data, message.data) as T;
      } catch {
        wrong();
      }
    }
    this.#n = message.n;
    return true;
  }
}
