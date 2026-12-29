import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useConnection } from "./live.ts";

export type Loaded<T> = { data: T | null; failed: boolean };
type Entry = { state: Loaded<unknown>; want: string | null; have: string | null; at: number; timer: number; busy: boolean; readers: Set<() => void> };

const AT_MOST_EVERY = 1000, RETRY = 5000, TOO_LONG = 20_000, KEEP = 20;
const NOTHING: Loaded<never> = { data: null, failed: false };
const entries = new Map<string, Entry>();

function entryOf(url: string): Entry {
  const entry = entries.get(url) ?? { state: NOTHING, want: null, have: null, at: 0, timer: 0, busy: false, readers: new Set() };
  entries.delete(url);
  entries.set(url, entry); // the last one is the newest
  for (const [old, { readers, busy }] of entries) {
    if (entries.size <= KEEP) break;
    if (old !== url && !readers.size && !busy) entries.delete(old);
  }
  return entry;
}

async function read(url: string, entry: Entry): Promise<void> {
  const stamp = entry.want;
  entry.timer = 0;
  entry.busy = true;
  entry.at = Date.now();
  const data: unknown = await fetch(url, { signal: AbortSignal.timeout(TOO_LONG) }).then((a) => (a.ok ? a.json() : null)).catch(() => null);
  entry.busy = false;
  if (data) entry.have = stamp;
  entry.state = { data: data ?? entry.state.data, failed: !data };
  entry.readers.forEach((f) => f());
  if (!entry.readers.size) return;
  if (!data) plan(url, entry, RETRY);
  else if (entry.want !== stamp) plan(url, entry);
}
function plan(url: string, entry: Entry, wait = 0): void {
  if (entry.busy) return;
  clearTimeout(entry.timer);
  entry.timer = window.setTimeout(() => void read(url, entry), Math.max(wait, entry.at + AT_MOST_EVERY - Date.now(), 0));
}

// Reads one address, and again when `stamp` changes or when a read fails. The old text stays until the new one
// is there. Parts that show the same address share one request. Without an address there is nothing to read.
export function useJson<T>(url: string | null, stamp: string | null): Loaded<T> {
  const connection = useConnection();
  const listen = useCallback((f: () => void) => {
    if (url === null) return () => {};
    const entry = entryOf(url);
    entry.readers.add(f);
    return () => {
      entry.readers.delete(f);
      if (!entry.readers.size) entry.timer = (clearTimeout(entry.timer), 0);
    };
  }, [url]);
  const state = useSyncExternalStore(listen, () => (url === null ? NOTHING : (entries.get(url)?.state ?? NOTHING)));
  useEffect(() => {
    if (url === null) return;
    const entry = entryOf(url);
    entry.want = stamp;
    // Without a stamp nobody can know that the text is still right.
    if (!stamp || entry.have !== stamp || entry.state.failed) plan(url, entry);
  }, [url, stamp, connection]);
  return state as Loaded<T>;
}
