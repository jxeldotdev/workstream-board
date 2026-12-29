// Tells what each agent is about: its goal, what it does now, what stops it, and the steps so far.
import type { Entry } from "./transcripts.ts";
import { doingNow } from "./doing.ts";
import { newest, newestFirst } from "./feed.ts";
import { maskDeep } from "./mask.ts";
import { ticketFile, type Plan } from "./plans.ts";
import type { Built } from "./snapshot.ts";
import type { Told } from "./transcript.ts";
import { hadTask, taskAt } from "./turns.ts";
import type { Agent, PullRequest, Shot, Snapshot, Story, StoryStep, Task, Workstream } from "./types.ts";
import { cutAt, isRepeat, say, sayWhole } from "./words.ts";

const FRESH = 4 * 60_000; // how long a message says what the agent does now, in its own time
const FAIR = 15 * 60_000; // the same when its tool calls say almost nothing
const MAX_NEWS = 100;

// What the small model wrote about an agent. `steps` come beside the ones worked out here.
export type Summary = { at: string; goal: string; now: string; blocked: string | null; steps: StoryStep[]; role?: string };

export function tellStories(snapshot: Snapshot, files: Map<string, Entry>, plans: Map<string, Plan>, summaries: Map<string, Summary>): Built["story"] {
  const shots = new Map(snapshot.shots.map((s) => [s.id, s]));
  const byId = new Map(snapshot.agents.map((a) => [a.id, a]));
  const steps: Built["story"] = new Map();
  for (const w of snapshot.workstreams) {
    const tasks = new Map(w.tasks.map((t) => [t.id, t]));
    for (const id of w.agentIds) {
      const a = byId.get(id);
      const e = files.get(id);
      if (!a || !e) continue;
      const task = a.taskId ? (tasks.get(a.taskId) ?? null) : null;
      const full = leads(a, w) ? say(w.summary, 260).replace(/^Its /, "The ") || sentence(w.title) : goalOf(a, e, task, plans.get(w.id));
      const goal = isRepeat(full, [a.name]) ? "" : full;
      a.story = storyOf(a, e, goal, blockedBy(a, e, task, w), summaries.get(id));
      steps.set(id, stepsOf(a, e, shots, w, summaries.get(id)));
    }
    for (const t of w.tasks) taskSteps(t, w, byId, steps);
  }
  for (const list of steps.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  return steps;
}

// A session on a plan but on no single task works for what the whole plan must deliver.
const leads = (a: Agent, w: Workstream) => w.kind === "plan" && Boolean(w.summary) && a.kind === "session" && !a.taskId;

function goalOf(a: Agent, e: Entry, task: Task | null, plan: Plan | undefined): string {
  if (task && plan && (a.kind === "session" || task.agentIds.length === 1)) {
    const aim = plan.aims.get(ticketFile(plan, task.nn) ?? "");
    if (!aim) return sentence(task.title);
    return a.name.includes(task.title) ? aim : cutAt(`${task.title}: ${lower(aim)}`, 260);
  }
  return e.log.goal || sentence(a.name);
}

type Stop = Pick<Story, "blocked" | "needsYou">;

// An older summary stops counting for `now` once the agent has said or done something else for a while.
function storyOf(a: Agent, e: Entry, goal: string, stop: Stop, summary: Summary | undefined): Story {
  const plain = nowOf(a, e);
  const lag = Date.parse(a.lastAt ?? "") - Date.parse(summary?.at ?? "");
  const live = a.status === "working" && !/^Waiting for/.test(plain.now);
  if (!summary || !(lag <= (live ? 3 * FRESH : 0))) return { goal: summary?.goal || goal, ...stop, ...plain };
  // What stopped it when the summary was written can be cleared since.
  const known = lag > 0 || a.status === "done" ? null : summary.blocked;
  return { goal: summary.goal || goal, now: live || a.status !== "stale" ? summary.now : plain.now, ...stop, blocked: stop.blocked ?? known, at: summary.at, from: "summary" };
}

function nowOf(a: Agent, e: Entry): Pick<Story, "now" | "at" | "from"> {
  const { log } = e;
  const said = log.latest;
  const did = doingNow(log.deeds);
  const at = a.lastAt;
  if (!log.good) return { now: "Its record on this computer cannot be read.", at: null, from: "board" };
  if (a.status === "waiting") return { now: "Waiting for an answer.", at, from: "board" };
  if (a.status === "stale") return { now: `Stopped before it finished.${did ? ` It was last ${lower(did.text)}.` : ""}`, at, from: "board" };
  if (a.now?.label.startsWith("Waiting for ")) return { now: `${a.now.label}.`, at, from: "board" };
  if (a.status === "done" || a.status === "idle") {
    if (said) return { now: said.text, at: said.at, from: "agent" };
    return { now: a.status === "done" ? "Finished." : "Waiting for its next instruction.", at, from: "board" };
  }
  if (said && Date.parse(at ?? "") - Date.parse(said.at) <= (did && !did.vague ? FRESH : FAIR)) return { now: said.text, at: said.at, from: "agent" };
  return did ? { now: `${did.text}.`, at: did.at, from: "board" } : { now: said?.text ?? "Reading its instructions.", at: said?.at ?? at, from: said ? "agent" : "board" };
}

// A lead that waits for its own helpers is at work, so it is not blocked.
function blockedBy(a: Agent, e: Entry, task: Task | null, w: Workstream): Stop {
  const needs = (blocked: string): Stop => ({ blocked, needsYou: true });
  if (a.status === "waiting") {
    const purpose = e.log.openCall?.purpose;
    if (a.question && !a.question.startsWith("Permission to use")) return needs(`It asks you: ${a.question}`);
    return needs(purpose ? `It needs your permission for this: ${sayWhole(purpose)}` : "It needs your permission to go on.");
  }
  if (a.status === "done") return FREE;
  if (e.log.stopped) return { blocked: `An error from Claude stopped it: ${e.log.stopped}`, needsYou: false };
  // An idle session on a plan or task stands still for what that plan or task needs from the person.
  const ask = a.status === "idle" && a.kind === "session" ? w.needsYou.find((x) => (a.taskId ? x.taskId === a.taskId : x.gate && w.kind === "plan")) : undefined;
  if (ask) return needs(`It waits for you: ${sentence(ask.text)}`);
  if (!task?.blockedBy.length || a.status === "working") return FREE;
  const waits = task.blockedBy.map((nn) => `${nn}, ${w.tasks.find((t) => t.nn === nn)?.title ?? "unknown"}`);
  return { blocked: `Task ${task.nn} waits for ${waits.length === 1 ? "task" : "tasks"} ${names(waits)}. ${waits.length === 1 ? "It is" : "They are"} not merged yet.`, needsYou: false };
}

const FREE: Stop = { blocked: null, needsYou: false };

const names = (list: string[]) => (list.length > 4 ? `${list.slice(0, 3).join("; ")}; and ${list.length - 3} more` : list.join("; "));
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

function stepsOf(a: Agent, e: Entry, shots: Map<string, Shot>, w: Workstream, summary: Summary | undefined): StoryStep[] {
  const step = (id: string, at: string, kind: StoryStep["kind"], text: string, more: Partial<StoryStep> = {}): StoryStep =>
    ({ id: `${a.id}:${id}`, agentId: a.id, at, kind, text, shotId: null, url: null, ...more });
  const titleAt = (at: string) => w.tasks.find((t) => t.id === taskAt(a, at))?.title;
  const title = titleAt(a.startedAt ?? "");
  const out = a.startedAt ? [step("start", a.startedAt, "start", title ? `Started work on ${title}.` : a.kind === "subagent" ? `Started: ${sentence(a.name)}` : "Started work.")] : [];
  const later = a.turns.slice(1).filter((t) => t.taskId);
  for (const t of later) out.push(step(`start:${t.from}`, t.from, "start", `Started work on ${titleAt(t.from)}.`));
  const first = e.log.told.findIndex((t) => t.kind === "start");
  const last = e.log.told.findLast((t) => t.kind !== "start");
  const pictured = a.shotIds.map((id) => shots.get(id)?.caption ?? "");
  e.log.told.forEach((t: Told, i) => {
    // The picture step already says it.
    if (t.kind === "progress" && !(t === last && a.status === "done") && pictured.some((c) => c.endsWith(t.text))) return;
    if (t.kind === "start" && later.some((turn) => Date.parse(turn.from) === Date.parse(t.at))) return; // the new task says it
    // The first prompt is the start itself, and the last words of a finished agent are its result.
    if (i !== first) out.push(step(t.id, t.at, t === last && a.status === "done" && t.kind !== "blocked" ? "finished" : t.kind, t.text));
  });
  for (const id of a.shotIds) {
    const s = shots.get(id);
    if (s) out.push(step(`shot:${id}`, s.at, "shot", s.caption, { shotId: id }));
  }
  for (const [url, seen] of e.log.prs) {
    const pr = w.prs.find((p) => p.url === url);
    const at = seen || pr?.createdAt || a.lastAt;
    if (!at) continue;
    out.push(step(`pr:${url}`, at, "pr", prText(pr, url), { url }));
    if (pr?.mergedAt) out.push(step(`merged:${url}`, pr.mergedAt, "pr", `Pull request ${pr.number} is merged${pr.title ? `: ${pr.title}` : ""}.`, { url }));
  }
  return [...out, ...(summary?.steps ?? [])];
}

const prText = (pr: PullRequest | undefined, url: string) => `Worked on pull request ${pr?.number ?? url.split("/").at(-1)}${pr?.title ? `: ${pr.title}` : ""}.`;

const STATES: Record<Task["state"], string> = {
  main: "is merged", stage: "is merged to stage", done: "is done", review: "is ready for review", building: "is being worked on",
  blocked: "is blocked", ready: "can start", waiting: "waits for other tasks",
};

// A change of a task belongs to the last agent that had it at that time, else to the agent that leads the workstream.
function taskSteps(t: Task, w: Workstream, byId: Map<string, Agent>, steps: Built["story"]): void {
  const lead = w.agentIds.find((id) => byId.get(id)?.kind === "session" && !byId.get(id)?.taskId);
  const had = w.agentIds.flatMap((id) => byId.get(id) ?? []).filter((a) => hadTask(a, t.id));
  for (const c of t.changes) {
    const owner = had.findLast((a) => taskAt(a, c.at) === t.id)?.id ?? lead;
    const list = owner && steps.get(owner);
    if (!owner || !list) continue;
    if (["building", "ready", "waiting"].includes(c.state)) continue;
    if (owner === lead && !["main", "stage", "done", "blocked"].includes(c.state)) continue;
    list.push({ id: `${t.id}:${c.at}`, agentId: owner, at: c.at, kind: c.state === "blocked" ? "blocked" : "task", text: `Task ${t.nn}, ${t.title}, ${STATES[c.state]}.`, shotId: null, url: null });
  }
}

// The newest steps of several agents, older than `before`.
export function storyPage(built: Built, agentIds: Iterable<string>, limit: number, before = "~"): StoryStep[] {
  const all = [...agentIds].flatMap((id) => (built.story.get(id) ?? []).filter((s) => s.at < before));
  return maskDeep(newest(all, limit));
}

// Finds the steps that are new or changed since the last call.
export class StoryNews {
  #sent = new Map<string, string>();
  #first = true;

  take(built: Built): StoryStep[] {
    const next = new Map<string, string>();
    const out: StoryStep[] = [];
    for (const list of built.story.values()) {
      for (const s of list) {
        const is = `${s.kind} ${s.text} ${s.shotId}`;
        next.set(s.id, is);
        if (!this.#first && this.#sent.get(s.id) !== is) out.push(s);
      }
    }
    this.#sent = next;
    this.#first = false;
    return maskDeep(out.sort(newestFirst).slice(0, MAX_NEWS));
  }
}
