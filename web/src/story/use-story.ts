import { useCallback, useEffect, useRef, useState } from "react";
import type { StoryStep } from "../../../server/types.ts";
import { onStory, useConnection, useLive } from "../data/live.ts";
import type { View } from "../data/model.ts";
import { mergeSteps } from "./story-text.ts";

const PAGE = 50;
type State = { steps: StoryStep[] | null; problem: string | null; more: boolean; busy: boolean };

// Which steps of the stream belong to an address: one agent, one workstream, or all.
function ownerOf(url: string, view: View | null): (s: StoryStep) => boolean {
  const [, kind, raw] = url.match(/^\/api\/(agents|workstreams)\/([^/]+)\//) ?? [], id = decodeURIComponent(raw ?? "");
  return (s) => !kind || (kind === "agents" ? s.agentId === id : view?.agents[s.agentId]?.workstreamId === id);
}

// A full page that does not reach back to the known steps leaves a hole. Then the list starts again from that page.
export function withPage({ steps, more }: Pick<State, "steps" | "more">, page: StoryStep[], older: boolean): Pick<State, "steps" | "more"> {
  const full = page.length >= PAGE, last = page.at(-1);
  if (!steps || (full && !older && !steps.some((s) => s.id === last!.id))) return { steps: mergeSteps([], page), more: full };
  return { steps: mergeSteps(steps, page), more: older ? full : more };
}

// The steps at one address, newest first, kept up to date by the stream.
export function useStory(url: string) {
  const [state, set] = useState<State>({ steps: null, problem: null, more: false, busy: false }), { view } = useLive(), connection = useConnection();
  const mine = ownerOf(url, view), now = useRef({ mine, steps: state.steps, turn: 0 });
  now.current.mine = mine;
  now.current.steps = state.steps;

  const read = useCallback(async (before?: string) => {
    const turn = ++now.current.turn;
    if (before) set((s) => ({ ...s, busy: true }));
    const answer = await fetch(`${url}?limit=${PAGE}${before ? `&before=${encodeURIComponent(before)}` : ""}`).catch(() => null);
    const body: unknown = await answer?.json().catch(() => null);
    if (turn !== now.current.turn) return;
    if (answer?.ok && Array.isArray(body)) {
      set((s) => ({ ...withPage(s, body, before !== undefined), problem: null, busy: false }));
    } else set((s) => ({ ...s, busy: false, problem: (body as { error?: string } | null)?.error || "The board does not answer." }));
  }, [url]);

  useEffect(() => {
    void read();
    return () => void now.current.turn++;
  }, [read, connection]);
  useEffect(() => onStory((fresh) => {
    const own = fresh.filter((s) => now.current.mine(s));
    if (own.length) set((s) => ({ ...s, steps: mergeSteps(s.steps ?? [], own) }));
  }), []);
  return { ...state, again: () => void read(), loadMore: () => void read(now.current.steps?.at(-1)?.at) };
}
