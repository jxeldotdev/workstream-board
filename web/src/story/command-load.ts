import { useCallback, useEffect, useRef, useState } from "react";
import type { OutputEntry, OutputError, OutputPage } from "../../../server/types.ts";
import { useConnection } from "../data/live.ts";
import { joined, touches, withNewest, withOlder, type Log } from "./command-log.ts";

// `status` 0 means that the board itself did not answer.
export type Problem = { status: number; code: OutputError["code"] | null; text: string };
type State = { log: Log | null; problem: Problem | null; older: "ready" | "loading" | Problem };

const EVERY = 1000, CATCH_UP = 20, EMPTY_PAGES = 5, KEEP = 6;
// The last few logs stay, so a row that closes and opens again shows its text at once.
const kept = new Map<string, Log>();
function keep(id: string, log: Log): void {
  kept.delete(id);
  kept.set(id, log);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
}

async function get<T>(id: string, more: string, signal?: AbortSignal): Promise<T> {
  const answer = await fetch(`/api/agents/${encodeURIComponent(id)}/output${more}`, { signal }).catch(() => null);
  if (!answer) throw { status: 0, code: null, text: "" } satisfies Problem;
  const body = (await answer.json().catch(() => null)) as (T & Partial<OutputError>) | null;
  if (!answer.ok || !body) throw { status: answer.ok ? 500 : answer.status, code: body?.code ?? null, text: body?.error ?? "" } satisfies Problem;
  return body;
}
const page = (id: string, signal: AbortSignal, before?: string) => get<OutputPage>(id, before ? `?limit=100&before=${encodeURIComponent(before)}` : "?limit=50", signal);
export const wholeEntry = (id: string, entry: string) => get<OutputEntry>(id, `/${encodeURIComponent(entry)}`);

// Reads the newest page when `stamp` changes or the connection is back, once a second at most. `hold` runs just before the list changes.
export function useOutput(id: string, stamp: string, hold: () => void) {
  const [state, setState] = useState<State>(() => ({ log: kept.get(id) ?? null, problem: null, older: "ready" }));
  const log = useRef(state.log), stop = useRef(new AbortController()), run = useRef({ busy: false, again: false, at: 0 });
  const show = useCallback((next: Partial<State>) => {
    if (stop.current.signal.aborted) return;
    hold();
    if (next.log) keep(id, (log.current = next.log));
    setState((s) => ({ ...s, ...next }));
  }, [id, hold]);

  const pull = useCallback(async () => {
    const r = run.current, { signal } = stop.current;
    if (r.busy) return void (r.again = true);
    r.busy = true;
    do {
      await new Promise((go) => setTimeout(go, Math.max(0, r.at + EVERY - Date.now())));
      if (signal.aborted) return;
      r.again = false;
      r.at = Date.now();
      try {
        let got = await page(id, signal);
        // More than one page can be new, for example after the computer slept.
        const short = () => (log.current?.entries.length ? !touches(log.current, got) : !got.entries.length);
        for (let i = 0; i < CATCH_UP && got.next && short(); i++) got = joined(got, await page(id, signal, got.next));
        show({ log: withNewest(log.current, got), problem: null });
      } catch (problem) {
        show({ problem: problem as Problem });
      }
    } while (r.again && !signal.aborted);
    r.busy = false;
  }, [id, show]);

  const loadOlder = useCallback(async () => {
    const from = log.current?.next, { signal } = stop.current;
    if (!from) return;
    show({ older: "loading" });
    try {
      let got = await page(id, signal, from);
      for (let i = 0; i < EMPTY_PAGES && !got.entries.length && got.next; i++) got = joined(got, await page(id, signal, got.next));
      // The list can have started again since, and then this page does not fit it.
      const now = log.current;
      show(now?.next === from ? { older: "ready", log: withOlder(now, got) } : { older: "ready" });
    } catch (problem) {
      show({ older: problem as Problem });
    }
  }, [id, show]);

  // The address of an older page can stop being valid. Then the list starts again from the newest page.
  const restart = useCallback(() => {
    log.current = null;
    kept.delete(id);
    show({ log: null, problem: null, older: "ready" });
    void pull();
  }, [id, pull, show]);

  useEffect(() => {
    if (stop.current.signal.aborted) stop.current = new AbortController();
    run.current = { busy: false, again: false, at: 0 };
    return () => stop.current.abort();
  }, []);
  const connection = useConnection();
  useEffect(() => void pull(), [stamp, connection, pull]);
  return { ...state, pull, loadOlder, restart };
}
