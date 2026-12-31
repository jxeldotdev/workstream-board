import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { StoryStep } from "../../../server/types.ts";
import { onStory, useConnection } from "../data/live.ts";
import { merge, mergeRead, NOTHING, type Steps } from "./feed-lines.ts";

const LIMIT = 300; // the most that the server gives
const PAINT = 1000, RETRY = 5000, KEEP = 6;
// The last few feeds stay, so a workstream that was open before shows its feed at once.
const kept = new Map<string, Steps>();

// `plans` are the ids of one or more plans with a slash between them. Null is everything.
async function read(plans: string | null, before = ""): Promise<StoryStep[] | null> {
  const all = await Promise.all(plans === null ? [readOne("/api/story", before)] : plans.split("/").map((id) => readOne(`/api/workstreams/${encodeURIComponent(id)}/story`, before)));
  if (all.length < 2 || all.includes(null)) return all.includes(null) ? null : all[0]!;
  const items = all.flatMap((x) => x!).sort((a, b) => b.at.localeCompare(a.at)), last = items[LIMIT - 1]?.at ?? "";
  return items.filter((i) => i.at >= last); // what is older can have a hole, because each plan gives only its newest
}
function readOne(url: string, before: string): Promise<StoryStep[] | null> {
  return fetch(`${url}?limit=${LIMIT}${before && `&before=${encodeURIComponent(before)}`}`).then((r) => (r.ok ? (r.json() as Promise<StoryStep[]>) : null)).catch(() => null);
}

// Reads the newest lines, then adds what the stream sends. However fast lines arrive, the page draws
// them once a second at most.
export function useFeed(plans: string | null, belongs: (agentId: string) => boolean) {
  const key = plans ?? "", [feed, setFeed] = useState<Steps>(() => kept.get(key) ?? NOTHING), [tries, setTries] = useState(0);
  const connection = useConnection();
  const box = useRef<StoryStep[]>([]), loaded = useRef(feed.items !== null), mine = useRef(belongs);
  mine.current = belongs;

  useEffect(() => {
    let timer = 0, painted = 0;
    const paint = () => {
      timer = 0;
      if (!loaded.current) return void (timer = window.setTimeout(paint, PAINT));
      painted = Date.now();
      const news = box.current;
      box.current = [];
      setFeed((f) => ({ ...f, items: merge(f.items ?? [], news) }));
    };
    const stop = onStory((items) => {
      const news = items.filter((i) => mine.current(i.agentId));
      if (!news.length) return;
      box.current = merge(box.current, news);
      timer ||= window.setTimeout(paint, Math.max(0, painted + PAINT - Date.now()));
    });
    return () => (stop(), clearTimeout(timer));
  }, []);

  useEffect(() => {
    if (!feed.items) return;
    kept.delete(key);
    kept.set(key, feed);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  }, [key, feed]);

  // Runs again when the connection is back, to fill the hole.
  useEffect(() => {
    let over = false, again = 0;
    void read(plans).then((items) => {
      if (over) return;
      if (items) {
        loaded.current = true;
        setFeed((f) => mergeRead(f, items, LIMIT));
      } else {
        setFeed((f) => ({ ...f, failed: true }));
        again = window.setTimeout(() => setTries((n) => n + 1), RETRY);
      }
    });
    return () => ((over = true), clearTimeout(again));
  }, [plans, connection, tries]);

  // Older lines. The caller also gets them, because they must show while new lines wait.
  const earlier = useCallback(async (before: string) => {
    const items = await read(plans, before);
    if (items?.length) setFeed((f) => ({ ...f, items: merge(f.items ?? [], items) }));
    return items;
  }, [plans]);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  return { feed, retry, earlier };
}

// True while the reader is further down, has marked text, or is on a control in the list.
export function useReading(box: RefObject<HTMLElement | null>): boolean {
  const [reading, setReading] = useState(false);
  useEffect(() => {
    const look = () => {
      const list = box.current, marked = getSelection();
      if (list) setReading(list.scrollTop > 4 || (!!marked && !marked.isCollapsed && list.contains(marked.anchorNode)) || !!list.querySelector("ol :focus-visible"));
    };
    const later = () => requestAnimationFrame(look); // focus moves after the event
    const list = box.current;
    list?.addEventListener("scroll", look, { passive: true });
    document.addEventListener("selectionchange", look);
    addEventListener("focusin", later);
    addEventListener("focusout", later);
    return () => {
      list?.removeEventListener("scroll", look);
      document.removeEventListener("selectionchange", look);
      removeEventListener("focusin", later);
      removeEventListener("focusout", later);
    };
  }, [box]);
  return reading;
}
