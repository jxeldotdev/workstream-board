import type { Changes } from "./changes.ts";
import { isBroken, type Claude, type Entry } from "./transcripts.ts";
import type { GitHub } from "./github.ts";
import type { PlanImage } from "./image.ts";
import { Linker, type Match } from "./link.ts";
import { brief, maskDeep } from "./mask.ts";
import type { Names } from "./names.ts";
import type { Here } from "./share.ts";
import { EMPTY, type Plan, type Plans } from "./plans.ts";
import { statusOf } from "./status.ts";
import { tellStories, type Summary } from "./story.ts";
import { syncShown } from "./sync-shown.ts";
import type { FarPicture, Pictures } from "./sync/pictures.ts";
import type { SyncStatus } from "./sync/types.ts";
import type { Tmux } from "./tmux.ts";
import type { Logged } from "./transcript.ts";
import { taskAt } from "./turns.ts";
import type { Activity, Agent, Shot, Snapshot, StoryStep, Workstream } from "./types.ts";
import { plansAbove } from "./work.ts";
import { nowIn, type SavedNow } from "./workstream-now.ts";
import { isRepeat, nameWords, pictureLook, pictureName } from "./words.ts";
import { phaseOf, planned, planTasks, unplanned, type Known, type Opened } from "./workstreams.ts";

// `plan` is the folder of a plan image, and `path` is then inside it. `far`: only the bucket has it.
export type ShotSource = { path: string; plan?: string; far?: FarPicture; offset?: number; length?: number; index?: number };
export type Built = {
  snapshot: Snapshot;
  shots: Map<string, ShotSource>;
  activity: Map<string, Logged[]>; // oldest first
  story: Map<string, StoryStep[]>; // by agent id, oldest first
  transcripts: Map<string, { path: string; sub: boolean }>; // by agent id
  files: Map<string, Entry>; // by agent id
};
type Sources = { plans: Plans; claude: Claude; tmux: Tmux; github: GitHub; changes: Changes; summaries: { on: boolean; note: string; stories: Map<string, Summary>; works: Map<string, SavedNow> }; names: Names; here: Here; syncStatus: SyncStatus | null; farPictures: Pick<Pictures, "of"> | null };

export function build(src: Sources, now: number): Built {
  const plans = new Map([...src.plans.plans].map(([id, p]) => [id, attempt(p, () => (phaseOf(p, planTasks(p)), p), (bare) => bare)]));
  const shots = new Map<string, ShotSource>();
  const activity = new Map<string, Logged[]>();
  const transcripts: Built["transcripts"] = new Map();
  const files = newestById([...src.claude.files.values()]);
  const linker = new Linker(plans, (p) => phaseOf(p, planTasks(p)) < 3);
  const parents = parentIds(files);
  const lead = new Set(parents.values());
  const names = new Map<string, string>();
  const matches = new Map<string, Match>();
  const matchOf = (id: string, trail: string[] = []): Match => {
    const known = matches.get(id);
    if (known) return known;
    const e = files.get(id) as Entry;
    const up = parents.get(id);
    const above = up && files.has(up) && !trail.includes(up) ? matchOf(up, [...trail, id]) : null; // this also gives the parent its name
    const parent = up && above ? { name: names.get(up) ?? "", match: above } : null;
    const match = linker.match(e, parent);
    matches.set(id, match);
    const child = up ? files.get(up)?.log.children.get(id) : undefined;
    const whole = !match.taskId && plans.has(match.workstreamId) && (lead.has(id) || e.log.runs.has(match.workstreamId));
    names.set(id, e.sub ? e.meta?.name || child?.name || e.log.firstPrompt || "Subagent" : sessionName(e, src.tmux.panes.get(id)?.task ?? "", whole));
    return match;
  };

  const lastChild = new Map<string, number>();
  for (const [id, e] of files) {
    const at = Date.parse(e.log.lastAt ?? "") || 0;
    for (let up = parents.get(id), n = 0; up && n < 10; up = parents.get(up), n++) lastChild.set(up, Math.max(at, lastChild.get(up) ?? 0));
  }

  const agents: Agent[] = [];
  const agentShots: (Shot & { look: string[] })[] = [];
  const agentPrs: Opened = new Map();
  const said = new Map<string, string>();
  for (const [id, e] of files) {
    const { log } = e;
    const broken = isBroken(e);
    if (!log.lastAt && !broken) continue;
    transcripts.set(id, { path: e.path, sub: e.sub });
    const m = matchOf(id);
    const up = parents.get(id) ?? null;
    const pane = e.sub ? undefined : src.tmux.panes.get(id);
    const child = up ? files.get(up)?.log.children.get(id) : undefined;
    const launch = up ? files.get(up)?.log.launches.get(e.meta?.toolUseId ?? "") : undefined;
    const status = broken ? (child?.doneAt ? "done" : "stale") : statusOf(e, {
      pane, live: src.claude.live.get(e.sessionId), prompted: src.tmux.panes.get(e.sessionId)?.status === "waiting",
      finishedAt: child?.doneAt ?? null, failedAt: child?.failedAt ?? launch?.failedAt ?? null,
      lastChildAt: lastChild.get(id) ?? 0, now,
    });
    const tool = log.openCall?.entry;
    const permission = `Permission to use ${tool?.label ?? "a tool"}${tool?.detail ? `: ${tool.detail}` : ""}`;
    const question = status === "waiting" ? (log.question ?? permission) : null;
    if (question) said.set(id, log.asked);
    const last = log.activity.at(-1);
    const now_: Activity | null = broken ? { at: new Date(e.mtime).toISOString(), kind: "result", label: "Transcript cannot be read", detail: "" } : last ? { at: last.at, kind: last.kind, label: last.label, detail: last.detail } : null;
    for (const i of log.images) {
      shots.set(i.id, { path: e.path, offset: i.offset, length: i.length, index: i.index });
      agentShots.push({ id: i.id, workstreamId: m.workstreamId, taskId: taskAt(m, i.at), agentId: id, caption: i.caption, look: i.look, at: i.at, width: i.width, height: i.height });
    }
    activity.set(id, log.activity);
    agentPrs.set(id, [...log.prs].map(([url, at]) => ({ url, at })));
    agents.push({
      id, kind: e.sub ? "subagent" : "session", parentId: up && files.has(up) ? up : null,
      name: names.get(id) as string, short: "", type: e.sub ? e.meta?.type || child?.type || "agent" : "session",
      model: log.model, status, workstreamId: m.workstreamId, taskId: m.taskId, turns: m.turns, linkedBy: m.linkedBy,
      account: e.account, machine: src.here.name, url: src.here.url, spans: log.spans.list(status, Date.parse(log.lastAt ?? "") || now, now),
      failed: log.failed, unread: log.unread,
      cwd: log.cwd, branch: log.branch, now: now_, question,
      story: { goal: "", now: "", blocked: null, needsYou: false, at: null, from: "board" }, // filled by tellStories
      startedAt: log.startedAt, lastAt: log.lastAt,
      tmux: pane?.where ?? null, shotIds: log.images.map((i) => i.id).reverse(),
    });
  }
  waitForSubagents(agents, files);
  agents.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? "") || a.id.localeCompare(b.id));

  const allShots: Shot[] = [];
  const groups = new Map<string, Agent[]>();
  for (const a of agents) groups.set(a.workstreamId, [...(groups.get(a.workstreamId) ?? []), a]);
  const workstreams: Workstream[] = [];
  const known: Known = { opened: agentPrs, said, github: src.github, changes: src.changes, now };
  const partOf = new Map([...plans].map(([id, p]) => [id, p.state.partOf]));
  const ids = [...plans.keys(), ...[...groups.keys()].filter((k) => !plans.has(k)).sort()];
  for (const id of ids) {
    const own = groups.get(id) ?? [];
    const plan = plans.get(id);
    const above = plansAbove(id, partOf).flatMap((up) => groups.get(up) ?? []);
    src.names.assign(own, (a) => names.get(a.id) === "Lead" || (a.kind === "session" && lead.has(a.id)), (a) => src.summaries.stories.get(a.id)?.role);
    for (const i of plan?.images ?? []) shots.set(i.id, { path: i.name, plan: plan!.dir });
    if (plan) allShots.push(...planShots(plan, plan.images));
    const far = (plan && src.farPictures?.of(plan)) ?? [];
    for (const i of far) shots.set(i.id, { path: i.name, far: i });
    if (plan && far.length) allShots.push(...planShots(plan, far));
    const repo = own.map((a) => matches.get(a.id)?.repo).find((r) => r);
    workstreams.push(plan ? attempt(plan, () => planned(plan, own, above, known), (bare) => planned(bare, own, above, known)) : unplanned(id, repo?.name ?? "Unknown folder", repo?.full ?? null, own, known));
  }
  src.names.save();
  const titles = new Map(workstreams.flatMap((w) => [[w.id, w.title], ...w.tasks.map((t) => [t.id, t.title])] as [string, string][]));
  for (const { look, ...s } of agentShots) {
    const name = names.get(s.agentId ?? "") ?? "";
    const title = titles.get(s.taskId ?? "") ?? (name === "Lead" ? titles.get(s.workstreamId) : name) ?? "";
    allShots.push({ ...s, caption: s.caption || captionFor(title, look) });
  }
  allShots.sort((a, b) => b.at.localeCompare(a.at));
  for (const w of workstreams) w.shotIds = allShots.filter((s) => s.workstreamId === w.id).map((s) => s.id);

  const sources: Snapshot["sources"] = [
    { name: "plans", ok: src.plans.ok, note: src.plans.note },
    { name: "claude", ok: src.claude.ok, note: src.claude.note },
    { name: "tmux", ok: src.tmux.ok, note: src.tmux.note },
    { name: "github", ok: src.github.ok, note: src.github.note },
  ];
  const snapshot: Snapshot = { at: new Date(now).toISOString(), workstreams, machines: [{ name: src.here.name, kind: "here" as const, ok: true, heardAt: null, note: "" }], agents, shots: allShots, sources, summaries: { on: src.summaries.on, note: src.summaries.note } };
  const story = tellStories(snapshot, files, plans, src.summaries.stories);
  for (const w of workstreams) w.now = nowIn(w, groups.get(w.id) ?? [], src.summaries.works.get(w.id));
  const masked = maskDeep({ ...snapshot, shots: [] });
  const sync = src.syncStatus && { sync: syncShown(src.syncStatus) };
  return { snapshot: { ...masked, shots: allShots.map(maskShot), ...sync }, shots, activity, story, transcripts, files };
}

// The same session can sit in two Claude folders after a resume; the newest copy counts.
function newestById(list: Entry[]): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const e of list.sort((a, b) => a.path.localeCompare(b.path))) {
    const old = out.get(e.id);
    if (!old || (e.log.lastAt ?? "") > (old.log.lastAt ?? "")) out.set(e.id, e);
  }
  return out;
}

function parentIds(files: Map<string, Entry>): Map<string, string> {
  const byCall = new Map<string, string>();
  const byChild = new Map<string, string>();
  for (const [id, e] of files) {
    for (const call of e.log.launches.keys()) byCall.set(call, id);
    for (const child of e.log.children.keys()) byChild.set(child, id);
  }
  const out = new Map<string, string>();
  for (const [id, e] of files) {
    if (!e.sub) continue;
    const up = byChild.get(id) ?? byCall.get(e.meta?.toolUseId ?? "") ?? e.sessionId;
    if (up !== id) out.set(id, up);
  }
  return out;
}

// Its own title, then the tmux task, then "Lead" for a session that runs a whole plan, then its first prompt.
function sessionName(e: Entry, task: string, whole: boolean): string {
  const start = task.replace(/…$/, "").trim();
  // The tmux hook falls back to the start of a prompt, which says no more than the prompt does.
  const copied = e.log.activity.some((a) => a.kind === "prompt" && a.detail.startsWith(start));
  if (e.log.title) return e.log.title;
  if (start && start !== "Claude" && !copied) return task;
  return whole ? "Lead" : e.log.firstPrompt || "Session";
}

// An agent that ended its turn while its subagents still work is waiting for them, not idle.
function waitForSubagents(agents: Agent[], files: Map<string, Entry>): void {
  const children = new Map<string, Agent[]>();
  for (const a of agents) if (a.parentId) children.set(a.parentId, [...(children.get(a.parentId) ?? []), a]);
  const settle = (a: Agent, depth: number): void => {
    const own = depth < 10 ? (children.get(a.id) ?? []) : [];
    for (const c of own) settle(c, depth + 1);
    const busy = own.filter((c) => c.status === "working").length;
    if (!busy || !["idle", "done"].includes(a.status) || files.get(a.id)?.log.handedBack) return;
    a.status = "working";
    a.now = { at: a.lastAt ?? "", kind: "text", label: `Waiting for ${busy} ${busy === 1 ? "agent" : "agents"}`, detail: "" };
  };
  for (const a of agents) if (!a.parentId) settle(a, 0);
}

const shotsOf = new WeakMap<PlanImage[], { plan: Plan; shots: Shot[] }>();
const maskedShots = new WeakMap<Shot, Shot>();

function maskShot(s: Shot): Shot {
  let masked = maskedShots.get(s);
  if (!masked) maskedShots.set(s, (masked = maskDeep(s)));
  return masked;
}

// The pictures in a plan's folder, here or on another computer. While neither the plan nor the list is another object, they are worked out once.
function planShots(plan: Plan, images: PlanImage[]): Shot[] {
  const known = shotsOf.get(images);
  if (known?.plan === plan) return known.shots;
  const { id, state } = plan;
  const words = new Set(nameWords([state.title, ...state.tickets.map((t) => t.name)].join(" ").replace(/[/\\.]/g, " ")).split(" "));
  const titleOf = (nn: string | null) => state.tickets.find((t) => t.nn === nn)?.name ?? (state.title || id);
  const made = images.map((i): Shot => ({
    id: i.id, workstreamId: id, taskId: i.nn && `${id}/${i.nn}`, agentId: null, caption: captionOf(i.name, words, titleOf(i.nn)), at: i.at, width: i.width, height: i.height,
  }));
  shotsOf.set(images, { plan, shots: made });
  return made;
}

// For a picture in the plan's folder: the words in its file name, when they say more than the task does.
function captionOf(file: string, words: Set<string>, title: string): string {
  const name = pictureName(file, words);
  return name && !isRepeat(name, [title]) ? name : captionFor(title, pictureLook(file));
}

// For a picture that nobody described: the task it belongs to, and its size when the file name gives that.
const captionFor = (title: string, look: string[]) => brief([title || "Screenshot", ...look].join(", "), 120);

// A plan that the code cannot handle keeps its place, without tasks and with the reason, and the other plans go on.
function attempt<T>(p: Plan, run: () => T, instead: (bare: Plan) => T): T {
  try {
    return run();
  } catch (error) {
    const problem = `This plan could not be shown: ${error instanceof Error ? error.message : "unknown error"}`;
    return instead({ ...p, problem, state: { ...EMPTY, title: p.state.title, partOf: p.state.partOf } });
  }
}
