// The contract between the server and the web app. Both sides import this file.
import type { SyncStatus } from "./sync/types.ts";

export type TaskState = "main" | "stage" | "done" | "review" | "building" | "blocked" | "ready" | "waiting";
export type AgentStatus = "working" | "waiting" | "idle" | "done" | "stale";

export type Link = { text: string; url: string };
export type Dep = { nn: string; partial: boolean };

// A pause of more than 5 minutes ends a span. `to` is null while it runs.
export type Span = { from: string; to: string | null; kind: "working" | "waiting" };
export type TaskSpan = Span & { agentId: string };
export type Change = { at: string; state: TaskState };

// Whether somebody is at work on a task now. server/work.ts has the rule.
export type Work = {
  is: "running" | "waiting" | "stopped" | "unknown"; // waiting: on the person
  // stopped: what `since` is from. unknown: others are at work on the plan or changed it a moment ago,
  // a machine is away, or the words of the plan do not tell
  by: "agent" | "plan" | "others" | "away" | "words";
  since: string | null; // the last sign of work
  machine?: string; // the one that is away
};

export type Task = {
  id: string; // "<workstream id>/<nn>"
  nn: string;
  title: string;
  stage: number | null;
  deps: Dep[];
  state: TaskState; // what the plan says. "building" only means that it was started
  stateText: string;
  work: Work | null; // null when nobody is at work and the plan does not say so either
  proof: string;
  notes: string;
  links: Link[];
  hasDoc: boolean;
  blockedBy: string[]; // numbers of the unmet tasks it waits for
  agentIds: string[]; // agents that have it now; `turns` tells who had it before
  prKeys: string[];
  accounts: string[]; // names of the logins of everybody who worked on it
  spans: TaskSpan[]; // oldest first, also of agents that have another task now
  changes: Change[]; // oldest first; only changes that the server saw, so it can be empty
};

export type PullRequest = {
  key: string; // "owner/repo#12"
  number: number;
  repo: string;
  url: string;
  title: string;
  state: "open" | "draft" | "merged" | "closed" | "unknown";
  checks: "passing" | "failing" | "pending" | "none" | "unknown";
  review: "approved" | "changes" | "waiting" | "unknown";
  branch: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  mergedAt: string | null;
};

export type Gate = { name: string; state: string; open: boolean; links: Link[] };
export type Stage = { n: number; name: string; state: string; links: Link[] };

// Something only the person can do. The page links it to its task, gate or pull request.
export type Ask = {
  text: string;
  taskId: string | null;
  gate: string | null;
  agentId: string | null;
  url: string | null;
  since: string | null;
};

export type Workstream = {
  id: string;
  kind: "plan" | "unplanned"; // unplanned groups sessions that belong to no plan, by repo
  partOf: string | null; // the id that its STATE.md names in "Part of", which may not exist. The page joins the plans
  title: string;
  summary: string;
  now: string | null; // one plain sentence on what happens in the whole workstream; null when nothing is known
  phase: 0 | 1 | 2 | 3 | 4; // Plan, Build, Review, Merged, Live
  needsYou: Ask[]; // what the next step needs from the person, most urgent first
  stages: Stage[];
  tasks: Task[];
  gates: Gate[];
  log: string[];
  prs: PullRequest[];
  agentIds: string[];
  shotIds: string[];
  updatedAt: string | null; // the newest change of its files and agents
  planAt: string | null; // when STATE.md itself last changed; null when unplanned
  filesStamp: string; // changes only when a document or ticket file of the plan changes; "" when unplanned
  problems: string[]; // rows of STATE.md that could not be read
};

export type Activity = { at: string; kind: "tool" | "text" | "prompt" | "result"; label: string; detail: string };

// The login folder: ~/.claude is "default", ~/.claude-work is "work".
export type Account = { name: string; email: string | null };

// What an agent is about, in plain words for a person who does not read code. Never a command or a file path.
export type Story = {
  goal: string; // what it must deliver, one sentence, or "" when its name already says it
  now: string; // what it is doing at the moment, one sentence
  blocked: string | null; // what stops it and who or what can clear that, one sentence
  needsYou: boolean; // true when only the person can move it on: a question, a permission, an approval or a review
  at: string | null; // when this was last brought up to date
  from: "summary" | "agent" | "board"; // written by the small model, by the agent itself, or worked out from its data
};
// One moment worth telling. A routine command is never a step.
export type StoryStep = {
  id: string; agentId: string; at: string;
  kind: "start" | "progress" | "found" | "blocked" | "asked" | "finished" | "shot" | "pr" | "task";
  text: string; shotId: string | null; url: string | null;
};

// From this time on, the agent had this task. null is a time without one single task.
export type Turn = { from: string; taskId: string | null };

export type Agent = {
  id: string;
  kind: "session" | "subagent";
  parentId: string | null;
  name: string;
  short: string; // its role in one or two words, such as "Designer"; it stays the same when the work changes
  type: string; // agent type, or "session"
  account: Account;
  machine: string; // the name of a Machine
  url: string | null; // the session's web page, for a cloud session
  model: string | null;
  status: AgentStatus;
  workstreamId: string;
  taskId: string | null; // the task it has now
  turns: Turn[]; // oldest first; empty when it had one task all the time. A step, picture or span belongs to the task of its time
  linkedBy: string; // plain words: how it was matched to the workstream and task
  cwd: string | null;
  branch: string | null;
  now: Activity | null;
  story: Story;
  question: string | null; // what a waiting agent asks the person
  startedAt: string | null;
  lastAt: string | null;
  spans: Span[]; // oldest first
  failed: number; // failed tool calls, in the part of its transcript that was read
  unread: { from: string; to: string } | null; // the part of a large transcript that was not read
  tmux: string | null; // "session:window.pane"
  shotIds: string[];
};

export type Shot = {
  id: string;
  workstreamId: string;
  taskId: string | null;
  agentId: string | null;
  caption: string;
  at: string;
  width: number | null;
  height: number | null;
};

export type Source = { name: "plans" | "claude" | "tmux" | "github"; ok: boolean; note: string };

// A computer or cloud session that the board reads. heardAt uses the board's own clock.
export type Machine = { name: string; kind: "here" | "computer" | "cloud"; ok: boolean; heardAt: string | null; note: string }; // heardAt is null for "here"

// Whether a small model writes the stories, and one line about it.
export type Summarising = { on: boolean; note: string };

export type Snapshot = {
  at: string;
  machines: Machine[];
  workstreams: Workstream[];
  agents: Agent[];
  shots: Shot[];
  sources: Source[];
  summaries?: Summarising;
  sync?: SyncStatus; // only when this board syncs with a bucket; lastSync is null while it is in sync
};

// GET /api/snapshot                        Snapshot
// GET /api/live                            WebSocket; each message is a LiveMessage of diff.ts, { event, n, data }
//                                          `snapshot`: the whole Snapshot, with the first five lines of each `log`; on connect, and when a reader was too slow
//                                          `diff`: what changed since the message before it. When `n` is not one higher, connect again
//                                          `activity`, data is FeedItem[] (newest first): new items, and items whose result or
//                                          screenshot arrived. The same agentId and entryId is the same item.
//                                          `stale`, data is Stale: a refresh failed, so the page shows old data until the next `snapshot` or `diff`.
//                                          `alive` comes every 15 seconds, so silence means that the connection is dead.
// GET /api/events?own=1                    the same as SSE, with a whole snapshot each time, for boards from before /api/live
// GET /api/activity?before=<at>&limit=100  FeedItem[] (newest first, all workstreams). `before` is the `at` of the oldest item you have.
//                                          A page can hold a few more than `limit`, and [] means that there is no earlier item.
// GET /api/workstreams/:id/docs            Docs
// GET /api/workstreams/:id/tasks/:nn       TaskDoc
// GET /api/workstreams/:id/activity?before=<at>&limit=100  FeedItem[] (the same, for all its agents)
// GET /api/agents/:id/output?before=<cursor>&limit=50  OutputPage (newest first, limit up to 100)
// GET /api/agents/:id/output/:entryId      OutputEntry with its whole text, up to 400,000 characters
// GET /api/story?before=<at>&limit=50      StoryStep[] (newest first, all workstreams); also /api/workstreams/:id/story and
//                                          /api/agents/:id/story. On /api/live, `story` carries new or changed steps; the same id is the same step.
// GET /api/shots/:id                       the image
// An error answers with its status and { error }, a sentence that the page can show. The output addresses add `code`.
// `ok` is false for a failed tool call and null while it runs. `entryId` is the id of its OutputEntry, for the output address.
export type Stale = { since: string }; // the time of the last data that was read
export type FeedItem = Activity & { agentId: string; shotId: string | null; ok: boolean | null; entryId: string | null };
export type Docs = { version: string; docs: { name: string; markdown: string }[] };
export type TaskDoc = { markdown: string | null; file: string | null };

// One prompt, message or tool call. The text is masked, and `cut` is true when a part of it was left out.
export type OutputEntry = {
  id: string;
  at: string;
  kind: "prompt" | "text" | "tool";
  title: string;
  text: string | null;
  input: string | null;
  output: string | null;
  ok: boolean | null; // null for a prompt or message, and while a tool runs
  cut: boolean;
  shotId: string | null;
};
// deleted: the agent, transcript or place in it is gone. away: its computer does not answer. ended: its cloud session is over.
export type OutputError = { error: string; code: "deleted" | "unreadable" | "away" | "ended" };
export type OutputPage = {
  entries: OutputEntry[];
  next: string | null; // the `before` of the next, older page
  gap: boolean; // a record on this page could not be read
};
