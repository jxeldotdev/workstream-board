import type { Agent, Snapshot, Task, TaskState, Workstream } from "../../server/types.ts";
import { workIn } from "../../server/work.ts";
import { viewOf, type Lane } from "../src/data/model.ts";

// One line per task: "04 < 01 02?" means task 04 depends on 01, and partly on 02.
export function task(line: string, state: TaskState = "waiting", more: Partial<Task> = {}): Task {
  const [nn = "", after = ""] = line.split(" < ");
  const deps = after.split(" ").filter(Boolean).map((d) => ({ nn: d.replace("?", ""), partial: d.endsWith("?") }));
  return { id: `ws/${nn}`, nn, title: `Task ${nn}`, stage: null, deps, state, stateText: "", work: null, proof: "", notes: "", links: [], hasDoc: false, blockedBy: [], agentIds: [], prKeys: [], accounts: [], spans: [], changes: [], ...more };
}
export const agent = (id: string, more: Partial<Agent> = {}): Agent => ({
  id, kind: "session", parentId: null, name: id, short: id, type: "session", account: { name: "default", email: null }, machine: "desktop", url: null, story: { goal: id, now: "", blocked: null, needsYou: false, at: null, from: "board" }, spans: [], model: null, status: "working", workstreamId: "ws", taskId: null, turns: [], linkedBy: "", cwd: null, branch: null,
  now: null, question: null, startedAt: null, lastAt: null, tmux: null, shotIds: [], failed: 0, unread: null, ...more,
});
// The server works out who is at work with the same rule. `work` of a task wins.
export function snapshot(all: Task[], more: Partial<Workstream> = {}, agents: Agent[] = []): Snapshot {
  const at = "2026-01-01T00:00:00Z", rule = workIn(agents.map((a) => ({ ...a, taskId: a.taskId ?? all.find((t) => t.agentIds.includes(a.id))?.id ?? null })), more.planAt ?? null, Date.parse(at));
  const tasks = all.map((t) => ({ ...t, work: t.work ?? rule(t) }));
  const ws: Workstream = { id: "ws", kind: "plan", partOf: null, title: "Checkout", summary: "", now: null, phase: 1, needsYou: [], stages: [], tasks, gates: [], log: [], prs: [], agentIds: agents.map((a) => a.id), shotIds: [], updatedAt: null, planAt: null, filesStamp: "", problems: [], ...more };
  return { at, workstreams: [ws], agents, shots: [], sources: [], machines: [] };
}
export const lane = (...args: Parameters<typeof snapshot>): Lane => viewOf(snapshot(...args)).lanes[0]!;
export const nns = (tasks: { nn: string }[]) => tasks.map((t) => t.nn).join(" ");
