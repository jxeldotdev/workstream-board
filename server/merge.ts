import { asksOf, type Said } from "./asks.ts";
import type { Entry } from "./transcripts.ts";
import { pullRequest } from "./github.ts";
import { Linker, type Match } from "./link.ts";
import type { PlanRow, Trail, Whole } from "./share.ts";
import type { Plan } from "./plans.ts";
import { firstFree, roleNames } from "./role.ts";
import { taskAt } from "./turns.ts";
import type { Agent, Machine, PullRequest, Shot, Snapshot, Task, Workstream } from "./types.ts";
import { plansAbove, readWords, stateOf, workIn } from "./work.ts";
import { byNumber, latest, openedOn, unplannedPhase, workOn, type Opened } from "./workstreams.ts";

export type Part = { machine: Machine; whole: Whole };
export type Where = { machine: string; id: string };
// hidden: agents that another machine shows. unsure: pull requests that no computer gave a good state for.
export type Merged = { snapshot: Snapshot; hidden: Set<string>; unsure: PullRequest[]; agents: Map<string, Where>; shots: Map<string, Where>; plans: Map<string, Where> };

type Group = { id: string; slug: string; w: Workstream; from: Part };

const farId = (m: Machine, id: string) => (m.kind === "here" ? id : `${m.name}~${id}`);

const CLOCKS = 2 * 60_000; // how far the clocks of two machines can differ
// A time in the future is a wrong clock or a lie, so it counts as the oldest.
const past = (at: string | null) => (at && Date.parse(at) <= Date.now() + CLOCKS ? at : "");
// An older board gives "building" for words that it did not know.
const reread = (t: Task): Task => {
  const state = t.state === "building" && t.stateText ? stateOf(readWords(t.stateText)) : t.state;
  return { ...t, state: state === "waiting" && state !== t.state ? "ready" : state };
};
const isCloud = (m: Machine) => m.kind === "cloud";

// Makes one board of several. The first part is this computer, and its ids stay as they are.
// checked: what GitHub told this computer about a pull request that only a cloud machine named.
export function merge(all: Part[], everyone: Machine[], checked = (p: PullRequest) => p): Merged {
  const { parts, home } = withoutTwins(all);
  const machines = everyone.filter((m) => !all.some((p) => p.machine.name === m.name) || parts.some((p) => p.machine.name === m.name));
  const groups = groupsOf(parts);
  const agents: Agent[] = [];
  const shots: Shot[] = [];
  const out: Merged = { hidden: new Set(), unsure: [], snapshot: { at: parts[0].whole.at, machines, workstreams: [], agents, shots, sources: parts[0].whole.sources, summaries: parts[0].whole.summaries }, agents: new Map(), shots: new Map(), plans: new Map() };
  const { prs, unsure } = pullRequestsOf(parts, checked);
  out.unsure = unsure;
  for (const p of all) if (!parts.includes(p)) for (const a of p.whole.agents) out.hidden.add(farId(p.machine, a.id));
  const opened: Opened = new Map();
  const said: Said = new Map();
  const shotsHere = new Set(all.filter((p) => p.machine.kind === "here").flatMap((p) => p.whole.shots.map((s) => s.id)));
  for (const part of parts) {
    const { machine: m, whole } = part;
    const place = placer(part, groups);
    const listed = new Set(whole.agents.filter((a) => home.get(a.id) === part).map((a) => a.id));
    const trails = new Map(whole.own.trails.map((t) => [t.id, t]));
    const kept = new Map<string, Agent>();
    for (const a of whole.agents) {
      if (!listed.has(a.id)) {
        out.hidden.add(farId(m, a.id));
        continue;
      }
      const spot = kept.has(a.id) ? null : place(a.id);
      if (!spot) continue;
      const id = farId(m, a.id);
      const agent: Agent = {
        ...a, ...spot, id, parentId: a.parentId && listed.has(a.parentId) ? farId(m, a.parentId) : null, machine: m.name, url: whole.own.url,
        story: m.ok ? a.story : { ...a.story, now: a.story.now && a.status !== "done" ? `When last heard from: ${a.story.now}` : a.story.now },
        status: !m.ok && a.status === "working" ? "stale" : a.status, spans: m.ok ? a.spans : a.spans.map((s) => ({ ...s, to: s.to ?? a.lastAt ?? s.from })),
        shotIds: a.shotIds.map((s) => farId(m, s)),
      };
      kept.set(a.id, agent);
      agents.push(agent);
      out.agents.set(id, { machine: m.name, id: a.id });
      opened.set(id, trails.get(a.id)?.prs ?? []);
      said.set(id, trails.get(a.id)?.asked ?? "");
    }
    const isHere = m.kind === "here";
    for (const s of whole.shots) {
      // A picture of a plan has the same id on each computer. This one can have it too, or show it from the bucket.
      if (!isHere && !s.agentId && shotsHere.has(s.id)) continue;
      const by = s.agentId ? kept.get(s.agentId) : undefined;
      const own = whole.workstreams.find((w) => w.id === s.workstreamId);
      const group = s.agentId ? undefined : groups.find((g) => g.slug === s.workstreamId && (g.from === part || (isHere && own && samePlan(g, own))));
      const workstreamId = by?.workstreamId ?? group?.id;
      if (!workstreamId) continue;
      const id = farId(m, s.id);
      shots.push({ ...s, id, agentId: by?.id ?? null, workstreamId, taskId: by ? taskAt(by, s.at) : s.taskId && `${workstreamId}/${numberOf(s.taskId)}` });
      out.shots.set(id, { machine: m.name, id: s.id });
    }
  }
  agents.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? "") || a.id.localeCompare(b.id));
  shots.sort((a, b) => b.at.localeCompare(a.at));
  const quiet = new Set(everyone.filter((m) => !m.ok).map((m) => m.name));
  const agentsIn = Map.groupBy(agents, (a) => a.workstreamId);
  for (const own of agentsIn.values()) rename(own, parts);
  const shotsIn = Map.groupBy(shots, (s) => s.workstreamId);
  // A plan names its whole by the folder name on its own machine, which can have another id here.
  const partOf = new Map(groups.filter((g) => g.w.kind === "plan").map((g) => [g.id, g.w.partOf && (namesOn(g.from, groups).get(g.w.partOf)?.id ?? g.w.partOf)]));
  for (const g of groups) {
    const own = agentsIn.get(g.id) ?? [];
    if (g.w.kind === "plan") out.plans.set(g.id, { machine: g.from.machine.name, id: g.slug });
    else if (!own.length) continue;
    const w = g.w.kind === "plan" ? planned(g, own, plansAbove(g.id, partOf).flatMap((id) => agentsIn.get(id) ?? []), prs, opened, said, quiet) : unplanned(g, own, prs, opened, said);
    out.snapshot.workstreams.push({ ...w, partOf: partOf.get(g.id) ?? null, now: nowOn(g, parts), agentIds: own.map((a) => a.id), shotIds: (shotsIn.get(g.id) ?? []).map((s) => s.id) });
  }
  return out;
}

// A machine that came back under another name, or a copied session, would show an agent twice.
// Home is where each agent shows: a computer before a cloud machine, then the connected one, then the one heard from last.
function withoutTwins(all: Part[]): { parts: Part[]; home: Map<string, Part> } {
  const rank = ({ machine: m }: Part) => [m.kind === "here" ? 2 : isCloud(m) ? 0 : 1, Number(m.ok), m.heardAt ? Date.parse(m.heardAt) : 0];
  const ranked = all.map((part) => ({ part, by: rank(part) })).sort((a, b) => b.by[0] - a.by[0] || b.by[1] - a.by[1] || b.by[2] - a.by[2]);
  const home = new Map<string, Part>();
  const gone = new Set<Part>();
  for (const { part } of ranked) {
    const { agents } = part.whole;
    const at = Map.groupBy(agents, (a) => home.get(a.id)?.machine.name);
    // A quiet machine that has half of its agents at one other machine is that machine, under an old name.
    if (!part.machine.ok && [...at].some(([name, list]) => name !== undefined && list.length * 2 >= agents.length)) gone.add(part);
    else for (const a of agents) if (!home.has(a.id)) home.set(a.id, part);
  }
  return { parts: all.filter((p) => !gone.has(p)), home };
}

// This computer's own look at GitHub counts first, then the newest of the other computers. A cloud machine, or a time in the future, only gives the key.
function pullRequestsOf(parts: Part[], checked: (p: PullRequest) => PullRequest): { prs: Map<string, PullRequest>; unsure: PullRequest[] } {
  const prs = new Map<string, PullRequest>();
  const unsure = new Map<string, PullRequest>();
  const rank = (m: Machine, p: PullRequest) => (p.state === "unknown" ? "0" : m.kind === "here" ? "2" : `1${past(p.updatedAt)}`);
  const best = new Map<string, string>();
  for (const { machine: m, whole } of parts) {
    for (const p of whole.workstreams.flatMap((w) => w.prs)) {
      if (isCloud(m) || (p.updatedAt && !past(p.updatedAt))) unsure.set(p.key, { ...p, title: "", state: "unknown", checks: "unknown", review: "unknown", branch: null, createdAt: null, updatedAt: null, mergedAt: null });
      else if (rank(m, p) > (best.get(p.key) ?? "")) {
        prs.set(p.key, p);
        best.set(p.key, rank(m, p));
      }
    }
  }
  const left = [...unsure.values()].filter((p) => !prs.has(p.key));
  for (const p of left) prs.set(p.key, checked(p));
  return { prs, unsure: left };
}

// Two machines can give the same short name. This computer keeps its own, then the machines in their order.
function rename(own: Agent[], parts: Part[]): void {
  const taken = new Set<string>();
  const place = new Map(parts.map((p, i) => [p.machine.name, i]));
  for (const a of [...own].sort((x, y) => place.get(x.machine)! - place.get(y.machine)!)) {
    a.short = firstFree(a.short ? [a.short] : roleNames(a, a.name === "Lead"), taken);
    taken.add(a.short.toLowerCase());
  }
}

// The sentence of the machine whose agents worked on it last. One that answers goes before one that is quiet.
function nowOn(g: Group, parts: Part[]): string | null {
  const all = parts.flatMap(({ machine: m, whole }) => {
    const w = whole.workstreams.find((x) => samePlan(g, x));
    const at = latest(whole.agents.filter((a) => a.workstreamId === w?.id).map((a) => past(a.lastAt)));
    return w?.now ? [{ now: w.now, ok: Number(m.ok), at: at ?? "" }] : [];
  });
  return all.sort((a, b) => b.ok - a.ok || b.at.localeCompare(a.at))[0]?.now ?? null;
}

const numberOf = (taskId: string) => taskId.slice(taskId.lastIndexOf("/") + 1);
const samePlan = (g: Group, w: Workstream) => g.slug === w.id && g.w.kind === w.kind && (w.kind === "unplanned" || g.w.title === w.title);

// One plan is one folder name with one title. The copy whose STATE.md changed last gives the whole plan,
// but a cloud machine never replaces the plan of a computer.
function groupsOf(parts: Part[]): Group[] {
  const all: Group[] = [];
  const cloudLast = [...parts].sort((a, b) => Number(isCloud(a.machine)) - Number(isCloud(b.machine)));
  for (const part of cloudLast) {
    const { name } = part.machine;
    for (const w of part.whole.workstreams) {
      const same = all.find((g) => samePlan(g, w));
      if (!same) {
        const taken = all.some((g) => g.id === w.id);
        all.push({ id: taken ? `${w.id}@${name}` : w.id, slug: w.id, w, from: part });
      } else if (w.kind === "plan" && isCloud(part.machine) === isCloud(same.from.machine) && past(w.planAt) > past(same.w.planAt)) {
        Object.assign(same, { w, from: part });
      }
    }
  }
  const last = (g: Group) => (g.w.kind === "plan" ? 0 : 1);
  return all.sort((a, b) => last(a) - last(b) || (a.id < b.id ? -1 : 1));
}

// Finds the workstream and task of each agent again, with the plans of every machine and the same rules.
function placer(part: Part, groups: Group[]): (id: string) => Pick<Agent, "workstreamId" | "taskId" | "turns" | "linkedBy"> | null {
  const known = namesOn(part, groups);
  const plans = [...known].filter(([, g]) => g.w.kind === "plan").map(([id, g]) => [id, planOf(id, g)] as const);
  const linker = new Linker(new Map(plans), () => false);
  const agents = new Map(part.whole.agents.map((a) => [a.id, a]));
  const trails = new Map(part.whole.own.trails.map((t) => [t.id, t]));
  const found = new Map<string, Match | null>();
  const find = (id: string, below: string[]): Match | null => {
    if (found.has(id)) return found.get(id) ?? null;
    const a = agents.get(id) as Agent;
    const up = a.parentId && !below.includes(a.parentId) && below.length < 20 ? agents.get(a.parentId) : undefined;
    const above = up && find(up.id, [...below, id]);
    const trail = trails.get(id);
    // A plan that this computer found itself stays: another machine only adds plans that it does not have.
    const settled = part.machine.kind === "here" && known.get(a.workstreamId)?.w.kind === "plan";
    const again = !settled && trail && linker.match(entryOf(trail, a.startedAt), up && above ? { name: up.name, match: above } : null);
    const first = known.has(a.workstreamId) ? { workstreamId: a.workstreamId, taskId: a.taskId, turns: a.turns, linkedBy: a.linkedBy, repo: null } : null;
    const match = again && known.get(again.workstreamId)?.w.kind === "plan" ? again : first;
    found.set(id, match);
    return match;
  };
  return (id) => {
    const match = find(id, []);
    const group = match && known.get(match.workstreamId);
    if (!group) return null;
    const here = (taskId: string | null) => {
      const nn = taskId && numberOf(taskId);
      return group.w.tasks.some((t) => t.nn === nn) ? `${group.id}/${nn}` : null;
    };
    return { workstreamId: group.id, taskId: here(match.taskId), turns: match.turns.map((t) => ({ ...t, taskId: here(t.taskId) })), linkedBy: match.linkedBy };
  };
}

// The workstreams by the name that one machine uses: its own first, then those that only others have.
function namesOn(part: Part, groups: Group[]): Map<string, Group> {
  const known = new Map<string, Group>();
  for (const w of part.whole.workstreams) {
    const g = groups.find((x) => samePlan(x, w));
    if (g) known.set(w.id, g);
  }
  const mine = new Set(known.values());
  // An agent of a computer never moves to a plan that a cloud machine brought.
  const open = groups.filter((g) => isCloud(part.machine) || !isCloud(g.from.machine));
  for (const g of open) if (!mine.has(g) && !known.has(g.slug)) known.set(g.slug, g);
  return known;
}

// The parts of a plan and of a transcript that the linker reads.
function planOf(id: string, g: Group): Plan {
  const rows: PlanRow[] = g.from.whole.own.plans.find((p) => p.id === g.slug)?.rows ?? [];
  const tickets = rows.flatMap((r) => (r.file ? [r.file] : []));
  return { id, tickets, text: "", state: { stages: [], gates: [], tickets: rows.map((r) => ({ nn: r.nn, links: [] })), rows: rows.map((r) => ({ branch: r.branch })) } } as unknown as Plan;
}

function entryOf(t: Trail, startedAt: string | null): Entry {
  const touched = new Map(t.touched.map((m, i) => [String(i), m]));
  return { id: t.id, sub: t.sub, log: { startedAt, unsure: t.unsure, cwd: null, branch: t.branch, made: new Set(t.made), orders: t.orders, touched, runs: new Set(t.runs), delegates: new Set(t.delegates) } } as unknown as Entry;
}

const keysOf = (urls: string[]) => urls.flatMap((u) => pullRequest(u)?.key ?? []);
const openedBy = (own: Agent[], opened: Opened) => keysOf(own.flatMap((a) => (opened.get(a.id) ?? []).map((p) => p.url)));
const pick = (keys: string[], prs: Map<string, PullRequest>) => [...new Set(keys)].map((k) => prs.get(k)).filter((p) => p !== undefined).sort(byNumber);

function planned(g: Group, own: Agent[], above: Agent[], prs: Map<string, PullRequest>, opened: Opened, said: Said, quiet: Set<string>): Workstream {
  const work = workIn(own, past(g.w.planAt) || null, Date.now(), { above, quiet, from: g.from.machine.name });
  const list = pick([...g.w.prs.map((p) => p.key), ...openedBy(own, opened)], prs);
  const tasks = g.w.tasks.map(reread).map((t) => {
    const id = `${g.id}/${t.nn}`;
    const keys = keysOf(openedOn(id, own, opened));
    return { ...t, id, work: work({ ...t, id }), ...workOn(id, own), prKeys: [...new Set([...t.prKeys, ...keys])].filter((k) => prs.has(k)) };
  });
  return { ...g.w, id: g.id, tasks, prs: list, needsYou: asksOf(g.w.gates, tasks, list, own, said, g.w.stages), updatedAt: latest([g.w.planAt, g.w.updatedAt, ...own.map((a) => a.lastAt)].map(past)) };
}

function unplanned(g: Group, own: Agent[], prs: Map<string, PullRequest>, opened: Opened, said: Said): Workstream {
  const list = pick(openedBy(own, opened), prs);
  return { ...g.w, id: g.id, phase: unplannedPhase(own, list), prs: list, tasks: [], needsYou: asksOf([], [], list, own, said), updatedAt: latest(own.map((a) => past(a.lastAt))) };
}
