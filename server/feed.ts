import { maskDeep } from "./mask.ts";
import type { Built } from "./snapshot.ts";
import type { Logged } from "./transcript.ts";
import type { FeedItem } from "./types.ts";

const KNOWN_IN_A_ROW = 20;
const MAX_NEWS = 100;

// A screenshot that is no longer kept has no id.
const item = (built: Built, agentId: string, a: Logged): FeedItem =>
  ({ ...a, agentId, shotId: a.shotId && built.shots.has(a.shotId) ? a.shotId : null });

export const newestFirst = (a: { at: string }, b: { at: string }) => b.at.localeCompare(a.at);

// The newest `limit` items. Items of the same moment as the last one come too, because the next page starts before that moment.
export function newest<T extends { at: string }>(items: T[], limit: number): T[] {
  const all = items.sort(newestFirst);
  const last = all[limit - 1]?.at;
  return all.filter((x, i) => i < limit || x.at === last);
}

// A failed call carries ok: false, so the separate note about it is left out.
const shown = (a: Logged) => a.kind !== "result" || a.label !== "Failed";

// The newest entries of several agents, older than `before`.
export function feed(built: Built, agentIds: Iterable<string>, limit: number, before = "~"): FeedItem[] {
  const all = [...agentIds].flatMap((id) => (built.activity.get(id) ?? []).filter((a) => a.at < before && shown(a)).reverse().map((a) => item(built, id, a)));
  return maskDeep(newest(all, limit));
}

// Finds the entries that were not sent yet, and those whose result or screenshot has arrived since.
export class News {
  #sent = new WeakMap<Logged, string>();
  #newest = new Map<string, string>();
  #from = "";

  take(built: Built): FeedItem[] {
    const first = !this.#from;
    this.#from ||= new Date().toISOString();
    const out: FeedItem[] = [];
    for (const [agentId, list] of built.activity) {
      const since = this.#newest.get(agentId) ?? this.#from;
      let known = 0;
      for (let i = list.length - 1; i >= 0 && known < KNOWN_IN_A_ROW; i--) {
        const a = list[i];
        const had = this.#sent.get(a);
        const is = `${a.ok} ${a.shotId}`;
        if (had === is) {
          known++;
          continue;
        }
        this.#sent.set(a, is);
        if (!first && shown(a) && (had !== undefined || a.at >= since)) out.push(item(built, agentId, a));
      }
      const last = list.at(-1)?.at ?? "";
      if (last > since || first) this.#newest.set(agentId, last);
    }
    return maskDeep(out.sort(newestFirst).slice(0, MAX_NEWS));
  }
}
