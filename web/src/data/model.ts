import type { Agent, Ask, Machine, PullRequest, Shot, Snapshot, Source, Task, TaskState, Workstream } from "../../../server/types.ts";

// What waits on the person wins over the state of the task.
export type Look = TaskState | "you";
export type TaskView = Omit<Task, "agentIds" | "prKeys"> & {
  look: Look;
  asks: Ask[];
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
  asks: Ask[];
  prs: PullRequest[];
  shots: Shot[];
  edges: Edge[];
};
// `quiet` names the lanes that fold away because nothing happens in them. The app fills it in; see hidden.ts.
export type View = { at: string; quiet?: ReadonlySet<string>; lanes: Lane[]; agents: Record<string, Agent>; sources: Source[]; machines: Machine[] };

// The task that an agent had at a time.
export const taskAt = (a: Agent, at: string): string | null => (a.turns.findLast((t) => t.from <= at) ?? a.turns[0] ?? a).taskId;
// What each view is given. `lane` is null for all workstreams.
export type ViewProps = { view: View; lane: Lane | null; q: URLSearchParams };

const FINISHED: Look[] = ["main", "stage", "done"];
export const isFinished = (t: { state: Look }) => FINISHED.includes(t.state);
export const isLive = (t: TaskView) => t.agents.some((a) => a.status === "working");
// A finished task that still needs the person, or has an agent at work, does not fold away.
export const isFolded = (t: TaskView) => isFinished(t) && t.look !== "you" && !isLive(t);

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

function laneOf(w: Workstream, agents: Agent[], shots: Shot[], away: Set<string>): Lane {
  const { tasks: raw, agentIds: _a, shotIds: _s, needsYou, ...rest } = w;
  const tasks = raw.map((task): TaskView => {
    const { agentIds, prKeys, ...t } = task;
    const asks = needsYou.filter((a) => a.taskId === t.id), mine = agents.filter((a) => agentIds.includes(a.id));
    return {
      ...t, asks, look: asks.length ? "you" : t.state,
      agents: mine, before: agents.filter((a) => a.taskId !== t.id && a.turns.some((x) => x.taskId === t.id)), away: mine.some((a) => a.status === "working") ? null : (mine.find((a) => a.status !== "done" && away.has(a.machine))?.machine ?? null), prs: w.prs.filter((p) => prKeys.includes(p.key)),
    };
  });
  const onTask = new Set(tasks.flatMap((t) => t.agents.map((a) => a.id)));
  const own = agents.filter((a) => !onTask.has(a.id));
  return {
    ...rest, tasks, agents, own, asks: needsYou, shots, edges: edgesOf(raw),
  };
}

export function viewOf(s: Snapshot): View {
  // Nobody knows what an agent does on a machine that stopped sending, so it never counts as running.
  const away = new Set(s.machines.filter((m) => !m.ok).map((m) => m.name));
  // With only one machine its name says nothing, so no agent carries it.
  const [one, two] = s.machines, alone = one?.ok && !two && s.agents.every((a) => a.machine === one.name);
  const agents = s.agents.map((a): Agent => ({ ...a, machine: alone ? "" : a.machine, status: away.has(a.machine) && a.status !== "done" ? "stale" : a.status }));
  return {
    at: s.at, sources: s.sources, machines: s.machines, agents: Object.fromEntries(agents.map((a) => [a.id, a])),
    lanes: s.workstreams.map((w) => laneOf(w, agents.filter((a) => a.workstreamId === w.id), s.shots.filter((x) => x.workstreamId === w.id), away)),
  };
}

// Needs you, running, quiet, finished. Used once when the page opens, so a live change never moves a lane.
export function laneWeight(l: Lane): number {
  if (l.asks.length) return 0;
  if (l.agents.some((a) => a.status === "working")) return 1;
  return l.kind === "plan" && l.tasks.every(isFinished) ? 3 : 2;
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
export const askKey = (a: Ask) => [a.text, a.agentId, a.taskId, a.gate].join("|");
