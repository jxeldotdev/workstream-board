// Builds a workstream from the rows of a plan, or from sessions that belong to no plan, and the agents on it.
import { isApproved, isFinished, type Gate as PlanGate } from "./state.ts";
import { asksOf, type Said } from "./asks.ts";
import type { Changes } from "./changes.ts";
import { pullRequest, type GitHub } from "./github.ts";
import { ticketFile, type Plan } from "./plans.ts";
import { hadTask, spansOn, taskAt } from "./turns.ts";
import { isOut, plain, workIn } from "./work.ts";
import type { Agent, Gate, Link, PullRequest, Task, TaskState, Workstream } from "./types.ts";

// The pull requests of each agent, by its id: the web address and the time it first came up.
export type Opened = Map<string, { url: string; at: string }[]>;
// What is known beside the plan and its agents.
export type Known = { opened: Opened; said: Said; github: GitHub; changes: Changes; now: number };

const LANDED = new Set<TaskState>(["main", "stage"]);
const FINISHED = new Set<TaskState>(["main", "stage", "done", "review"]);
const NOT_ASKED = /^(not reached|skipped|none|n\/a|-|$)/i;
const PASSED = /^(approved|done|passed|merged|complete|closed|applied|yes)/i;

const web = (links: Link[]) => links.filter((l) => /^https?:\/\//i.test(l.url));
const prsIn = (urls: string[]) => urls.map(pullRequest).filter((p) => p !== null);
// By repository, then the newest first.
export const byNumber = (a: PullRequest, b: PullRequest) => a.repo.localeCompare(b.repo) || b.number - a.number;
export const latest = (times: (string | null)[]) => times.filter((t) => t).sort().at(-1) ?? null;

// The rows of a plan as tasks, before its agents are known.
export function planTasks(p: Plan): Task[] {
  const met = new Set(p.state.tickets.filter((t) => t.met).map((t) => t.nn));
  return p.state.tickets.map((t, i) => {
    const row = p.state.rows[i];
    const unmet = t.deps.filter((d) => !d.partial && !met.has(d.nn)).map((d) => d.nn);
    let blockedBy: string[] = t.state === "waiting" ? unmet : [];
    if (t.state === "blocked") {
      const by = t.stateText.match(/blocked (?:by|on) (.*)/i)?.[1] ?? "";
      const named = p.state.tickets.filter((x) => x.nn !== t.nn && new RegExp(`(?<![\\w#])${x.nn.replace(/[^\w]/g, "\\$&")}(?!\\w)`).test(by));
      blockedBy = (named.length ? named.map((x) => x.nn) : unmet).filter((nn) => !met.has(nn));
    }
    return {
      id: `${p.id}/${t.nn}`, nn: t.nn, title: t.name, stage: Number.isFinite(t.stage) ? t.stage : null, deps: t.deps,
      state: t.state as TaskState, stateText: t.stateText, work: null, proof: plain(row.proof ?? ""), notes: plain(row.notes ?? ""),
      links: web(t.links), hasDoc: ticketFile(p, t.nn) !== null, blockedBy, agentIds: [], prKeys: [],
      accounts: [], spans: [], changes: [],
    };
  });
}

// The plan approval counts only for the version that it names, until all the work is done.
function isPassed(p: Plan, g: PlanGate): boolean {
  const over = p.state.tickets.every((t) => isFinished(t.stateText));
  return !over && /^\s*plan approval\s*$/i.test(g.gate) ? isApproved(g.state, p.version) : PASSED.test(g.state);
}

export function phaseOf(p: Plan, all: Task[]): Workstream["phase"] {
  const tasks = all.filter((t) => !isOut(t.stateText));
  const texts = [...p.state.stages.map((s) => s.state), ...p.state.gates.map((g) => g.state)];
  if (tasks.length && tasks.every((t) => LANDED.has(t.state))) return texts.some((t) => /\b(live|deployed|released|in production)\b/i.test(t)) ? 4 : 3;
  if (tasks.length && tasks.every((t) => FINISHED.has(t.state))) return 2;
  const started = tasks.some((t) => t.state === "building" || FINISHED.has(t.state));
  const approved = p.state.gates.some((g) => /plan/i.test(g.gate) && /^\W*approved/i.test(g.state) && isPassed(p, g));
  return started || (approved && tasks.length) ? 1 : 0;
}

// `above` are the agents of the plans that this one is part of.
export function planned(p: Plan, own: Agent[], above: Agent[], { opened, said, github, changes, now }: Known): Workstream {
  const tasks = planTasks(p);
  const work = workIn(own, p.updatedAt, now, { above });
  const prs = new Map<string, PullRequest>();
  const add = (list: PullRequest[]) => list.map((pr) => (prs.set(pr.key, github.get(pr)), pr.key));
  for (const s of p.state.stages) add(prsIn(s.links.map((l) => l.url)));
  for (const t of tasks) {
    Object.assign(t, workOn(t.id, own));
    t.work = work(t);
    t.changes = changes.get(t.id);
    t.prKeys = [...new Set([...add(prsIn(t.links.map((l) => l.url))), ...add(prsIn(openedOn(t.id, own, opened)))])];
  }
  add(prsIn(openedBy(own, opened)));
  const gates: Gate[] = p.state.gates.map((g) => ({ name: g.gate, state: g.state, open: !NOT_ASKED.test(g.state) && !isPassed(p, g), links: web(g.links) }));
  const list = [...prs.values()].sort(byNumber);
  const stages = p.state.stages.map((s) => ({ ...s, n: Number.isFinite(s.n) ? s.n : 0, links: web(s.links) }));
  return {
    id: p.id, kind: "plan", partOf: p.state.partOf, title: p.state.title || p.id, summary: p.summary, now: null, phase: phaseOf(p, tasks),
    needsYou: asksOf(gates, tasks, list, own, said, stages),
    stages, tasks, gates, log: p.state.log, prs: list, agentIds: own.map((a) => a.id), shotIds: [],
    updatedAt: latest([p.updatedAt, p.filesAt, ...own.map((a) => a.lastAt)]), planAt: p.updatedAt, filesStamp: p.filesStamp,
    problems: [...(p.problem ? [p.problem] : []), ...p.state.problems],
  };
}

const openedBy = (own: Agent[], opened: Opened) => own.flatMap((a) => (opened.get(a.id) ?? []).map((p) => p.url));
export const openedOn = (taskId: string, own: Agent[], opened: Opened) => own.flatMap((a) => (opened.get(a.id) ?? []).filter((p) => taskAt(a, p.at) === taskId).map((p) => p.url));

// Who works on a task, with which logins, and when.
export function workOn(taskId: string, own: Agent[]): Pick<Task, "agentIds" | "accounts" | "spans"> {
  const on = own.filter((a) => hadTask(a, taskId));
  return {
    agentIds: on.filter((a) => a.taskId === taskId).map((a) => a.id), accounts: [...new Set(on.map((a) => a.account.name))].sort(),
    spans: on.flatMap((a) => spansOn(a, taskId).map((s) => ({ ...s, agentId: a.id }))).sort((a, b) => a.from.localeCompare(b.from)),
  };
}

// Sessions without a plan are in review once they have a pull request, and merged when every one is settled.
export function unplannedPhase(own: Agent[], prs: PullRequest[]): Workstream["phase"] {
  if (!prs.length || own.some((a) => a.status === "working")) return 1;
  return prs.every((p) => p.state === "merged" || p.state === "closed") ? 3 : 2;
}

export function unplanned(id: string, name: string, repo: string | null, own: Agent[], { opened, said, github }: Known): Workstream {
  const prs = new Map(prsIn(openedBy(own, opened)).map((p) => [p.key, github.get(p)]));
  const list = [...prs.values()].sort(byNumber);
  return {
    id, kind: "unplanned", partOf: null, title: name, summary: `Sessions in ${repo ?? name} that belong to no plan`, now: null,
    phase: unplannedPhase(own, list), needsYou: asksOf([], [], list, own, said), stages: [], tasks: [], gates: [], log: [],
    prs: list, agentIds: own.map((a) => a.id), shotIds: [], updatedAt: latest(own.map((a) => a.lastAt)), planAt: null, filesStamp: "", problems: [],
  };
}
