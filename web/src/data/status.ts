import type { Agent } from "../../../server/types.ts";
import { goalOfLane } from "./brief.ts";
import { isFinished, type Lane, type Look } from "./model.ts";
import { LOOK, stopped } from "./words.ts";

/* One workstream in one mark, one word and one sentence */

export const atWork = (agents: Agent[]) => agents.filter((a) => a.status === "working");
export const doneOf = (l: Lane) => l.tasks.filter(isFinished).length;

export function statusOf(l: Lane): { look: Look; word: string } {
  const is = (look: Look, word = LOOK[look]) => ({ look, word });
  const busy = atWork(l.agents), stuck = l.agents.some((a) => a.status !== "done" && a.story.blocked);
  if (l.asks.length) return is("you");
  if (busy.some((a) => !a.story.blocked)) return is("building");
  if (stuck) return is("blocked");
  if (busy.length) return is("building");
  if (l.tasks.length && doneOf(l) === l.tasks.length) return is("done");
  if (l.tasks.some((t) => t.look === "review")) return is("review");
  if (l.tasks.some((t) => t.look === "blocked") && !l.tasks.some((t) => t.look === "ready")) return is("blocked");
  return is("waiting", "Not running");
}

// What happens now. Without a sentence for the whole, the newest one of an agent stands in.
export function nowOf(l: Lane): string {
  if (l.now) return l.now;
  const said = l.agents.filter((a) => a.status !== "done" && (stopped(a) || a.story.now)).sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""))[0];
  if (said) return stopped(said) || said.story.now;
  if (l.tasks.length && doneOf(l) === l.tasks.length) return "Every task is finished.";
  const next = l.tasks.find((t) => t.look === "ready");
  return next ? `“${next.title}” can start.` : goalOfLane(l.summary, 120);
}

// The words of what waits on the person, without the name of the agent that asks.
export function askOf(l: Lane, i = 0): { who: string; text: string } | null {
  const a = l.asks[i], agent = a?.agentId ? l.agents.find((x) => x.id === a.agentId) : undefined;
  if (!a) return null;
  const text = a.text.replace(/^Answer [^:]{1,80}: */i, "");
  return agent && !a.gate ? { who: `${agent.short} asks`, text } : { who: "Needs you", text };
}
