import type { Agent, Ask, Machine, PullRequest, Shot, Snapshot, Source, Task, TaskState, Workstream } from "../../../server/types.ts";
import type { SyncStatus } from "../../../server/sync/types.ts";
import { joined, topsOf } from "./linked-plans.ts";

// What waits on the person wins, then whether somebody is at work, then the state in the plan.
export type Look = TaskState | "you" | "stopped" | "unknown";
export type PlanAsk = Ask & { lane: string }; // the plan that it belongs to
export type TaskView = Omit<Task, "agentIds" | "prKeys"> & {
  key: string; // what the lines name it by: its number, or its id where several plans are together
  look: Look;
  stands: Exclude<Look, "you">; // the same without what waits on the person
  asks: PlanAsk[];
  agents: Agent[];
  before: Agent[]; // agents that worked on it and have another task now
  prs: PullRequest[];
  away: string | null; // the machine that stopped sending while it worked on this task
};
export type Edge = { from: string; to: string; partial: boolean; stop: boolean };
export type Lane = Omit<Workstream, "tasks" | "agentIds" | "shotIds" | "needsYou" | "prs"> & {
  tasks: TaskView[];
  agents: Agent[];
  own: Agent[]; // agents on the whole workstream, not on one task
  asks: PlanAsk[];
  prs: PullRequest[];
  shots: Shot[];
  edges: Edge[];
  top: string | null; // on a plan alone: the workstream that it shows in, when that has several plans
  plans: Lane[]; // on a workstream of several plans: each one alone, the main one first
};
// `quiet` names the lanes that fold away because nothing happens in them. The app fills it in; see hidden.ts.
export type View = { at: string; quiet?: ReadonlySet<string>; lanes: Lane[]; agents: Record<string, Agent>; sources: Source[]; machines: Machine[]; sync: SyncStatus | null }; // sync is null in local mode

// The task that an agent had at a time.
export const taskAt = (a: Agent, at: string): string | null => (a.turns.findLast((t) => t.from <= at) ?? a.turns[0] ?? a).taskId;
// What each view is given. `lane` is null for all workstreams.
export type ViewProps = { view: View; lane: Lane | null; q: URLSearchParams };

const FINISHED: Look[] = ["main", "stage", "done"];
export const isFinished = (t: { state: Look }) => FINISHED.includes(t.state);
// Somebody is at work on it now. Only server/work.ts tells this: the word "building" in a plan is not enough.
export const isRunning = (t: TaskView) => t.work?.is === "running";
// A finished task that still needs the person, or has an agent at work, does not fold away.
export const isFolded = (t: TaskView) => isFinished(t) && t.look !== "you" && !isRunning(t);

type Links = Map<string, { nn: string; partial: boolean }[]>;

// Dependencies, plus the tasks that block it now even if the plan does not list them.
function linksOf(tasks: Task[]): Links {
  const known = new Set(tasks.map((t) => t.nn));
  return new Map(tasks.map((t) => {
    const extra = t.blockedBy.filter((n) => !t.deps.some((d) => d.nn === n)).map((nn) => ({ nn, partial: false }));
    return [t.nn, [...t.deps, ...extra].filter((d) => known.has(d.nn) && d.nn !== t.nn)];
  }));
}

// The lines to draw. A dependency that another one already implies is left out.
function edgesOf(tasks: Task[], links = linksOf(tasks)): Edge[] {
  const reach = (nn: string, seen = new Set<string>()): Set<string> => {
    for (const d of links.get(nn) ?? []) if (!seen.has(d.nn)) reach(d.nn, seen.add(d.nn));
    return seen;
  };
  const all = new Map(tasks.map((t) => [t.nn, reach(t.nn)]));
  return tasks.flatMap((t) => {
    const mine = links.get(t.nn) ?? [];
    return mine
      .filter((d) => !mine.some((o) => o.nn !== d.nn && all.get(o.nn)?.has(d.nn) && !all.get(d.nn)?.has(o.nn)))
      .map((d) => ({ from: d.nn, to: t.nn, partial: d.partial, stop: t.state === "blocked" && t.blockedBy.includes(d.nn) }));
  });
}

// A finished task keeps its state, also while an agent is still at work on it.
function standsAt({ state, work }: Task): TaskView["stands"] {
  if (isFinished({ state })) return state;
  if (work?.is === "running") return "building";
  return work?.is === "stopped" ? "stopped" : state === "building" ? "unknown" : state;
}
export const isStopped = (t: TaskView) => t.stands === "stopped";
// Somebody can be at work on it, and the board cannot see it.
export const isOpen = (t: TaskView) => t.stands === "unknown" && t.work?.by !== "words";

function laneOf(w: Workstream, agents: Agent[], shots: Shot[], away: Set<string>): Lane {
  const { tasks: raw, agentIds: _a, shotIds: _s, needsYou, ...rest } = w, all = needsYou.map((a) => ({ ...a, lane: w.id }));
  const tasks = raw.map((task): TaskView => {
    const { agentIds, prKeys, ...t } = task;
    const asks = all.filter((a) => a.taskId === t.id), mine = agents.filter((a) => agentIds.includes(a.id)), stands = standsAt(task);
    return {
      ...t, key: t.nn, asks, stands, look: asks.length || t.work?.is === "waiting" ? "you" : stands,
      agents: mine, before: agents.filter((a) => a.taskId !== t.id && a.turns.some((x) => x.taskId === t.id)), away: mine.some((a) => a.status === "working") ? null : (mine.find((a) => a.status !== "done" && away.has(a.machine))?.machine ?? null), prs: w.prs.filter((p) => prKeys.includes(p.key)),
    };
  });
  const onTask = new Set(tasks.flatMap((t) => t.agents.map((a) => a.id)));
  const own = agents.filter((a) => !onTask.has(a.id));
  return {
    ...rest, tasks, agents, own, asks: all, shots, edges: edgesOf(raw), top: null, plans: [],
  };
}

export function viewOf(s: Snapshot): View {
  // Nobody knows what an agent does on a machine that stopped sending, so it never counts as running.
  const away = new Set(s.machines.filter((m) => !m.ok).map((m) => m.name));
  // With only one machine its name says nothing, so no agent carries it.
  const [one, two] = s.machines, alone = one?.ok && !two && s.agents.every((a) => a.machine === one.name);
  const agents = s.agents.map((a): Agent => ({ ...a, machine: alone ? "" : a.machine, status: away.has(a.machine) && a.status !== "done" ? "stale" : a.status }));
  const { tops, notes } = topsOf(s.workstreams), families = Map.groupBy(s.workstreams, (w) => tops.get(w.id) ?? w.id);
  const planOf = (w: Workstream) => laneOf(w, agents.filter((a) => a.workstreamId === w.id), s.shots.filter((x) => x.workstreamId === w.id), away);
  const lanesOf = (top: Workstream): Lane[] => {
    const all = families.get(top.id) ?? [], several = all.length > 1;
    const [main, ...parts] = [...all].sort((a, b) => Number(b === top) - Number(a === top)).map((w): Lane => {
      const l = planOf(w), note = notes.get(w.id);
      return { ...l, top: several ? top.id : null, problems: note ? [...l.problems, note] : l.problems };
    });
    return !main ? [] : several ? [joined([main, ...parts])] : [main];
  };
  return {
    at: s.at, sources: s.sources, machines: s.machines, sync: s.sync ?? null, agents: Object.fromEntries(agents.map((a) => [a.id, a])),
    lanes: s.workstreams.flatMap(lanesOf),
  };
}

// Needs you, running, stopped or not known, quiet, finished. Used once when the page opens, so a live change never moves a lane.
export function laneWeight(l: Lane): number {
  if (l.asks.length) return 0;
  if (l.agents.some((a) => a.status === "working") || l.tasks.some(isRunning)) return 1;
  if (l.tasks.some((t) => isStopped(t) || isOpen(t))) return 2;
  return l.kind === "plan" && l.tasks.every(isFinished) ? 4 : 3;
}
export function orderLanes(lanes: Lane[], order: string[]): Lane[] {
  const at = new Map(order.map((id, i) => [id, i]));
  return [...lanes].sort((a, b) => (at.get(a.id) ?? 1e6) - (at.get(b.id) ?? 1e6));
}

// Parents first, each followed by the agents it started.
export function agentTree(agents: Agent[]): { agent: Agent; child: boolean }[] {
  const ids = new Set(agents.map((a) => a.id)), out: { agent: Agent; child: boolean }[] = [], seen = new Set<string>();
  const walk = (agent: Agent, child: boolean) => {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    out.push({ agent, child });
    for (const a of agents) if (a.parentId === agent.id) walk(a, true);
  };
  for (const a of agents) if (!a.parentId || !ids.has(a.parentId)) walk(a, false);
  for (const a of agents) walk(a, false);
  return out;
}

// The id of a task is its workstream, a slash and its number.
export const laneIdOf = (taskId: string) => taskId.slice(0, taskId.lastIndexOf("/"));
// Two agents can ask the same thing in the same words.
export const askKey = (a: PlanAsk) => [a.lane, a.text, a.agentId, a.taskId, a.gate].join("|");
