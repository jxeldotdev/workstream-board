import type { Agent } from "../../../server/types.ts";
import type { Lane, Look, View } from "./model.ts";
import { plansIn } from "./linked-plans.ts";
import { safeUrl } from "./links.ts";
import { isOver, prAsked } from "./prs.ts";
import { statusOf } from "./status.ts";

export type Hit = { key: string; title: string; note: string } & ({ lane: Lane; look: Look } | { agent: Agent } | { url: string; look: Look });
const AT_MOST = 12;

// Workstreams, tasks and agents that hold every typed word. Those that start with the words come first.
export function findAll(view: View, typed: string): Hit[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (...texts: string[]) => { const all = texts.join(" ").toLowerCase(); return words.every((w) => all.includes(w)); };
  const hits = view.lanes.flatMap((lane): Hit[] => [
    ...[lane, ...lane.plans.slice(1)].filter((l) => has(l.title)).map((l) => ({ key: `ws:${l.id}`, title: l.title, note: l === lane ? "Workstream" : `Plan, ${lane.title}`, lane: l, look: statusOf(l).look })),
    ...plansIn(lane).flatMap((plan): Hit[] => [
      ...plan.tasks.filter((t) => has(t.nn, t.title)).map((t) => ({ key: `task:${t.id}`, title: t.title, note: `${plan.title}, ${t.nn}`, lane, look: t.look })),
      ...plan.agents.filter((a) => has(a.name, a.short)).map((agent) => ({ key: `agent:${agent.id}`, title: agent.name, note: `Agent, ${plan.title}`, agent })),
    ]),
    ...lane.prs.flatMap((p): Hit[] => {
      const url = safeUrl(p.url);
      return url && has(p.title, `#${p.number}`) ? [{ key: `pr:${lane.id}:${p.key}`, title: p.title || `#${p.number}`, note: `Pull request #${p.number}`, url, look: prAsked(lane, p) ? "you" : isOver(p) ? "main" : "review" }] : [];
    }),
  ]);
  const first = (h: Hit) => (h.title.toLowerCase().startsWith(words[0]!) ? 0 : 1);
  return hits.sort((a, b) => first(a) - first(b)).slice(0, AT_MOST);
}
