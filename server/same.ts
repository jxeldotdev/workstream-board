// Keeps the parts of an old value that did not change as the same objects, so a reader can compare them with ===.
type Item = { id?: unknown; key?: unknown };
const idOf = (v: unknown) => (v && typeof v === "object" ? ((v as Item).id ?? (v as Item).key) : undefined);

// Gives `old` when nothing changed, else `next` with every unchanged part taken from `old`.
export function keep<T>(old: unknown, next: T): T {
  if (Object.is(old, next)) return next;
  if (!old || !next || typeof old !== "object" || typeof next !== "object" || Array.isArray(old) !== Array.isArray(next)) return next;
  if (Array.isArray(next)) return list(old as unknown[], next) as T;
  const was = old as Record<string, unknown>;
  const now = next as Record<string, unknown>;
  const names = Object.keys(now);
  let same = names.length === Object.keys(was).length;
  for (const k of names) {
    now[k] = keep(was[k], now[k]);
    if (!Object.is(now[k], was[k])) same = false;
  }
  return (same ? old : next) as T;
}

// Items with an id are matched by it, so one that moved is still the same object. Others are matched by their place.
function list(old: unknown[], next: unknown[]): unknown[] {
  let same = old.length === next.length;
  const known = typeof idOf(next[0]) === "string" ? new Map(old.map((v) => [idOf(v), v])) : null;
  for (let i = 0; i < next.length; i++) {
    next[i] = keep(known ? known.get(idOf(next[i])) : old[i], next[i]);
    if (!Object.is(next[i], old[i])) same = false;
  }
  return same ? old : next;
}
