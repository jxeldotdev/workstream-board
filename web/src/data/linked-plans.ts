import type { Workstream } from "../../../server/types.ts";
import type { Lane, PlanAsk, View } from "./model.ts";

/* Plans that name the plan that they are part of. Together they are one workstream */

// For each plan the one at its top, and what to tell about a link that leads nowhere.
export function topsOf(all: Pick<Workstream, "id" | "kind" | "partOf">[]): { tops: Map<string, string>; notes: Map<string, string> } {
  const plans = new Map(all.filter((w) => w.kind === "plan").map((w) => [w.id, w.partOf])), notes = new Map<string, string>();
  const above = (id: string) => { const up = plans.get(id); return up && plans.has(up) ? up : null; };
  for (const [id, up] of plans) {
    const way: string[] = [];
    for (let at = above(id); at && !way.includes(at); at = above(at)) way.push(at);
    if (up === id) notes.set(id, "Part of names this plan itself, so it stands alone");
    else if (up && !plans.has(up)) notes.set(id, `Part of names "${up}", and no plan has that folder name, so this one stands alone`);
    else if (way.includes(id)) notes.set(id, `Part of goes round in a circle, through ${way.join(" and ")}, so this one stands alone`);
  }
  const top = (id: string): string => { const up = notes.has(id) ? null : above(id); return up ? top(up) : id; };
  return { tops: new Map([...plans.keys()].map((id) => [id, top(id)])), notes };
}

// Two plans can know the same pull request, and then both ask for its review. The first request stays.
const onlyPr = (a: PlanAsk) => !a.gate && !a.agentId && !!a.url && /^(?:Review|Merge) #/.test(a.text);
const asksOnce = (asks: PlanAsk[]) => asks.filter((a, i) => !onlyPr(a) || !asks.some((b, k) => b.url === a.url && b.lane !== a.lane && (k < i || !onlyPr(b))));
const latest = (times: (string | null)[]) => times.filter((t) => t !== null).sort().at(-1) ?? null;
const first = (l: Lane) => (l.agents.some((a) => a.status === "working") ? "1" : "0") + (latest(l.agents.map((a) => a.lastAt)) ?? "");

// The plan at the top comes first and gives the name. A number can be in two plans, so here the id of a task is its key.
export function joined(plans: [Lane, ...Lane[]]): Lane {
  const [main] = plans, all = <T>(of: (l: Lane) => T[]): T[] => plans.flatMap(of), asks = asksOnce(all((l) => l.asks));
  return {
    ...main, top: null, plans,
    now: plans.filter((l) => l.now).sort((a, b) => first(b).localeCompare(first(a)))[0]?.now ?? null,
    phase: Math.min(...plans.map((l) => l.phase)) as Lane["phase"],
    tasks: all((l) => l.tasks.map((t) => ({ ...t, key: t.id }))),
    edges: all((l) => l.edges.map((e) => ({ ...e, from: `${l.id}/${e.from}`, to: `${l.id}/${e.to}` }))),
    asks: [...asks.filter((a) => a.agentId), ...asks.filter((a) => !a.agentId)],
    prs: [...new Map(all((l) => l.prs).map((p) => [p.key, p])).values()].sort((a, b) => a.repo.localeCompare(b.repo) || b.number - a.number),
    agents: all((l) => l.agents), own: all((l) => l.own), shots: all((l) => l.shots), stages: all((l) => l.stages), gates: all((l) => l.gates), log: all((l) => l.log), problems: all((l) => l.problems),
    updatedAt: latest(plans.map((l) => l.updatedAt)), planAt: latest(plans.map((l) => l.planAt)),
  };
}

// Each plan alone. A workstream of one plan is that plan.
export const plansIn = (l: Lane): Lane[] => (l.plans.length ? l.plans : [l]);
export const plansOf = (view: View): Lane[] => view.lanes.flatMap(plansIn);
export const planWith = (view: View | null | undefined, id: string | undefined) => (view ? plansOf(view).find((l) => l.id === id) : undefined);
export const holds = (l: Lane, id: string) => plansIn(l).some((p) => p.id === id);
// What an address shows: the whole workstream, or one plan of it. The first plan has the id of the whole.
export const laneAt = (view: View, id: string, alone: boolean): Lane | null => (alone ? null : view.lanes.find((l) => l.id === id)) ?? planWith(view, id) ?? null;
