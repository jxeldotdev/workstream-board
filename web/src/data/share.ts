// Returns `next`, but keeps every part of `prev` that did not change. A memoized component whose
// props are the same objects does not render again, so one new line redraws one row.
export function share<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (typeof prev !== "object" || typeof next !== "object" || !prev || !next) return next;
  if (Array.isArray(prev) !== Array.isArray(next)) return next;
  const a = prev as Record<string, unknown>, b = next as Record<string, unknown>;
  const keys = Object.keys(b);
  let same = Object.keys(a).length === keys.length;
  const out: Record<string, unknown> = Array.isArray(next) ? ([] as unknown as Record<string, unknown>) : {};
  for (const k of keys) {
    out[k] = share(a[k], b[k]);
    if (!(k in a) || !Object.is(out[k], a[k])) same = false;
  }
  return (same ? prev : out) as T;
}
