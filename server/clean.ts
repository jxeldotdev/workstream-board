import { TICKET_ID } from "./state.ts";
import type { Mention } from "./mentions.ts";
import { pullRequest } from "./github.ts";
import type { Own, PlanRow, Trail, Whole } from "./share.ts";
import type {
  Account, Activity, Agent, Ask, Change, Dep, Docs, FeedItem, Gate, Link, OutputEntry, OutputPage, PullRequest, Shot, Span, Stage, Story, StoryStep, Task, TaskDoc, TaskSpan, Workstream,
  Turn,
} from "./types.ts";

// Another machine's data is untrusted: only known fields are copied, with a limit on each text and list.
type Check<T> = (value: unknown) => T;
type Fields<T> = { [K in keyof T]: Check<T[K]> };

const bad = (): never => {
  throw new Error("not valid");
};
const text = (max: number): Check<string> => (v) => (typeof v === "string" ? v.slice(0, max) : bad());
const like = (re: RegExp): Check<string> => (v) => (typeof v === "string" && re.test(v) ? v : bad());
const one = <T extends string | number>(...all: T[]): Check<T> => (v) => (all.includes(v as T) ? (v as T) : bad());
const bool: Check<boolean> = (v) => (typeof v === "boolean" ? v : bad());
const num: Check<number> = (v) => (typeof v === "number" && Number.isFinite(v) ? v : bad());
const orNull = <T>(check: Check<T>): Check<T | null> => (v) => {
  try {
    return v === null || v === undefined ? null : check(v);
  } catch {
    return null;
  }
};
const or = <T>(check: Check<T>, other: T): Check<T> => (v) => orNull(check)(v) ?? other;
const list = <T>(check: Check<T>, max: number): Check<T[]> => (v) => {
  if (!Array.isArray(v)) return bad();
  return v.slice(0, max).flatMap((x) => {
    try {
      return [check(x)];
    } catch {
      return [];
    }
  });
};
const shape = <T>(fields: Fields<T>): Check<T> => (v) => {
  if (!v || typeof v !== "object") return bad();
  const from = v as Record<string, unknown>;
  const checks = Object.entries(fields) as [string, Check<unknown>][];
  return Object.fromEntries(checks.map(([k, check]) => [k, check(Object.hasOwn(from, k) ? from[k] : undefined)])) as T;
};

const agentId = like(/^\w[\w.:-]{0,159}$/);
const nn = like(new RegExp(`^${TICKET_ID}$`));
// \p{Cs} is half of a character pair, which no address can hold.
const slug: Check<string> = (v) => (typeof v === "string" && v.length <= 200 && v !== "." && v !== ".." && /^[^/\\\p{Cc}\p{Cs}]+$/u.test(v) ? v : bad());
const taskId: Check<string> = (v) => {
  const at = typeof v === "string" ? v.lastIndexOf("/") : -1;
  return at > 0 ? `${slug((v as string).slice(0, at))}/${nn((v as string).slice(at + 1))}` : bad();
};
const stamp = like(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/);
const time: Check<string> = (v) => (Number.isNaN(Date.parse(stamp(v))) ? bad() : (v as string));
const web = like(/^https?:\/\/[^\s"'<>]{1,2000}$/i);
const prKey = like(/^[\w.-]{1,100}\/[\w.-]{1,100}#\d{1,10}$/);
// "session:window.pane". It goes into a command that a person runs, so a name with other signs is left out.
const tmuxPane = like(/^(?!-)[\p{L}\p{M}\p{N}_ @%+=,/-]{1,180}:\d{1,6}\.\d{1,6}$/u);
const short = text(500);
const long = text(10_000);

const state = one("main", "stage", "done", "review", "building", "blocked", "ready", "waiting");
const links = list(shape<Link>({ text: short, url: web }), 50);
const span: Fields<Span> = { from: time, to: orNull(time), kind: one("working", "waiting") };
const activity: Fields<Activity> = { at: time, kind: one("tool", "text", "prompt", "result"), label: short, detail: text(2000) };

const task = shape<Task>({
  id: taskId, nn, title: short, stage: orNull(num), deps: list(shape<Dep>({ nn, partial: bool }), 100), state, stateText: long, work: () => null, proof: long, notes: long, links,
  hasDoc: bool, blockedBy: list(nn, 100), agentIds: list(agentId, 500), prKeys: list(prKey, 100), accounts: list(short, 50),
  spans: list(shape<TaskSpan>({ ...span, agentId }), 2000), changes: list(shape<Change>({ at: time, state }), 200),
});
const pullFields = shape<PullRequest>({
  key: prKey, number: num, repo: like(/^[\w.-]{1,100}\/[\w.-]{1,100}$/), url: web, title: short, state: one("open", "draft", "merged", "closed", "unknown"),
  checks: one("passing", "failing", "pending", "none", "unknown"), review: one("approved", "changes", "waiting", "unknown"), branch: orNull(short),
  createdAt: orNull(time), updatedAt: orNull(time), mergedAt: orNull(time),
});
// The key says which pull request it is. The address and the rest follow from it.
const pull: Check<PullRequest> = (v) => {
  const p = pullFields(v);
  const { repo, number, url } = pullRequest(`https://github.com/${p.key.replace("#", "/pull/")}`) ?? bad();
  return { ...p, repo, number, url };
};
const pullUrl: Check<string> = (v) => (typeof v === "string" && pullRequest(v)?.url) || bad();
const ask = shape<Ask>({ text: short, taskId: orNull(taskId), gate: orNull(short), agentId: orNull(agentId), url: orNull(web), since: orNull(time) });
const workstream = shape<Workstream>({
  id: slug, kind: one("plan", "unplanned"), partOf: orNull(slug), title: short, summary: text(2000), now: or(orNull(text(600)), null), phase: one(0, 1, 2, 3, 4), needsYou: list(ask, 200),
  stages: list(shape<Stage>({ n: num, name: short, state: long, links }), 100), tasks: list(task, 300), gates: list(shape<Gate>({ name: short, state: long, open: bool, links }), 100),
  log: list(long, 500), prs: list(pull, 300), agentIds: list(agentId, 1000), shotIds: list(agentId, 2000), updatedAt: orNull(time), planAt: orNull(time), filesStamp: or(like(/^[0-9a-f]{0,64}$/), ""),
  problems: list(short, 100),
});
const NO_STORY: Story = { goal: "", now: "", blocked: null, needsYou: false, at: null, from: "board" };
const story = or(shape<Story>({ goal: text(600), now: text(600), blocked: orNull(text(600)), needsYou: or(bool, false), at: orNull(time), from: one("summary", "agent", "board") }), NO_STORY);
const agent = shape<Agent>({
  id: agentId, kind: one("session", "subagent"), parentId: orNull(agentId), name: short, short: or(text(60), ""), type: text(100), account: shape<Account>({ name: text(100), email: orNull(text(200)) }),
  machine: () => "", url: () => null, model: orNull(text(100)), status: one("working", "waiting", "idle", "done", "stale"), workstreamId: slug, taskId: orNull(taskId),
  turns: or(list(shape<Turn>({ from: time, taskId: orNull(taskId) }), 500), []), linkedBy: short, cwd: orNull(text(1000)), branch: orNull(short), now: orNull(shape<Activity>(activity)), story, question: orNull(text(4000)),
  startedAt: orNull(time), lastAt: orNull(time), spans: list(shape<Span>(span), 1000), failed: num, unread: orNull(shape({ from: time, to: time })),
  tmux: orNull(tmuxPane), shotIds: list(agentId, 500),
});
const shot = shape<Shot>({ id: agentId, workstreamId: slug, taskId: orNull(taskId), agentId: orNull(agentId), caption: short, at: time, width: orNull(num), height: orNull(num) });

const mention: Fields<Mention> = { slug: orNull(slug), nn: orNull(like(new RegExp(`^(?:\\*|${TICKET_ID})$`))), file: orNull(text(200)) };
const trail = shape<Trail>({
  id: agentId, sub: bool, unsure: bool, branch: orNull(short), made: list(short, 50), orders: or(list(shape<Trail["orders"][number]>({ at: or(time, ""), named: list(shape<Mention>(mention), 50), sure: bool }), 50), []),
  touched: list(shape<Trail["touched"][number]>({ ...mention, count: num, last: num }), 100), runs: list(slug, 50), delegates: list(slug, 50), prs: or(list(shape<Trail["prs"][number]>({ url: web, at: or(time, "") }), 100), []), asked: or(text(4000), ""),
});
const plan = shape<Own["plans"][number]>({ id: slug, rows: list(shape<PlanRow>({ nn, branch: text(1000), file: orNull(text(200)) }), 300) });

export const cleanWhole = shape<Whole>({
  at: time, machines: () => [], workstreams: list(workstream, 500), agents: list(agent, 2000), shots: list(shot, 5000), sources: () => [], summaries: () => ({ on: false, note: "" }),
  own: shape<Own>({ kind: one("computer", "cloud"), url: orNull(like(/^https:\/\/claude\.ai\/[\w/-]{1,200}$/)), trails: list(trail, 2000), plans: list(plan, 500) }),
});

const entryId = like(/^\d{1,15}-\d{1,4}$/);
export const cleanFeed = list(shape<FeedItem>({ ...activity, agentId, shotId: orNull(agentId), ok: orNull(bool), entryId: orNull(entryId) }), 400);
export const cleanSteps = list(shape<StoryStep>({
  id: like(/^[^\\<>\p{Cc}\p{Cs}]{1,400}$/u), agentId, at: time, kind: one("start", "progress", "found", "blocked", "asked", "finished", "shot", "pr", "task"),
  text: text(1000), shotId: orNull(agentId), url: orNull(pullUrl),
}), 400);
const docName: Check<string> = like(/^[^\\\p{Cc}\p{Cs}]{1,300}$/u);
const page = text(1_100_000);
export const cleanDocs = shape<Docs>({ version: like(/^[0-9a-f]{0,64}$/), docs: list(shape<Docs["docs"][number]>({ name: docName, markdown: page }), 100) });
export const cleanTask = shape<TaskDoc>({ markdown: orNull(page), file: orNull(docName) });
const entryOf = (max: number) => shape<OutputEntry>({
  id: entryId, at: text(40), kind: one("prompt", "text", "tool"), title: short, text: orNull(text(max)), input: orNull(text(max)), output: orNull(text(max)),
  ok: orNull(bool), cut: bool, shotId: orNull(agentId),
});
export const cleanEntry = entryOf(410_000);
export const cleanOutput = shape<OutputPage>({ entries: list(entryOf(20_000), 100), next: orNull(like(/^\d{1,15}$/)), gap: bool });
