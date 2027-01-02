import type { Activity, Agent, Ask, PullRequest } from "../../../server/types.ts";
import { outWord } from "../../../server/work.ts";
import { isFinished, isRunning, type Lane, type Look, type TaskView } from "./model.ts";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SMALL = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
export const count = (n: number) => SMALL[n] ?? String(n);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export const LOOK: Record<Look, string> = {
  you: "Needs you", building: "Running", stopped: "Stopped", unknown: "Not known", review: "In review", blocked: "Blocked", ready: "Ready",
  waiting: "Later", done: "Done", stage: "On stage", main: "On main",
};
const STATUS: Record<Agent["status"], string> = { working: "Working", waiting: "Needs you", idle: "Idle", done: "Finished", stale: "No news" };

export function duration(ms: number): string {
  const m = Math.max(0, ms) / 60_000;
  if (m < 1) return "seconds";
  if (m < 60) return `${Math.floor(m)} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h`;
  return plural(Math.floor(m / 1440), "day");
}
export const ago = (iso: string, now: number) => {
  const ms = now - Date.parse(iso);
  return ms < 60_000 ? "just now" : `${duration(ms)} ago`;
};
export const day = (at: string | number) => new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
export const clock = (at: string | number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

// "claude-opus-5-6" reads as "opus-5.6".
export const model = (id: string | null) => (id ?? "").replace(/^claude-/, "").replace(/-\d{8}$/, "").replace(/-(\d+)-(\d+)$/, "-$1.$2");

// The words beside a square are short: the window and the queue show the full request.
function shortAsk(text: string): string {
  const s = text
    .replace(/^((?:Review|Merge) #\d+):.*$/s, "$1")
    .replace(/^Decide for task \d+:\s*/, "decide ")
    .replace(/^(Answer .+?): .*$/s, "$1")
    .replace(/\s+(?:for|in|on) (?:task \d+|#\d+)\.?$/i, "");
  return lower(s);
}

const prTrouble = (p?: PullRequest) => (!p || p.state === "merged" ? "" : p.checks === "failing" ? "checks fail" : p.review === "changes" ? "changes asked" : "");

// The state of a task in a few words. Work that the plan leaves out has the word of the plan, such as "Deferred".
export const wordOf = (t: TaskView): string => `${(t.look === "done" && outWord(t.stateText)) || LOOK[t.look]}${isFinished({ state: t.look }) && isRunning(t) ? ", agent at work" : ""}`;
const PLAIN = /^(?:not started|building|in progress|planned|ready|in review|merged to (?:stage|main)|done)\.?$/i;
// What the plan says in its own words, when they say more than the state does.
const planSays = (t: TaskView): string => (t.stateText && !PLAIN.test(t.stateText) ? t.stateText : "");

// How a task stands when nobody is known to be at work on it.
function unsure({ work, ...t }: TaskView): string {
  if (work?.by === "words") return upper(t.stateText);
  return work?.by === "away" ? `Not known, ${work.machine ?? "its machine"} is away` : "Not known who has it";
}
const since = (t: TaskView, now: number) => (t.work?.since ? ago(t.work.since, now) : "");
// Since when nobody is at work: from its last agent, else from the last change of the plan.
export const halted = (t: TaskView, now: number): string => `${LOOK.stopped} ${since(t, now)}`.trim();

export function subline(t: TaskView, now: number): string {
  const pr = t.prs[0], which = pr ? `, #${pr.number}${prTrouble(pr) && ` ${prTrouble(pr)}`}` : "";
  if (t.asks[0]) return `You: ${shortAsk(t.asks[0].text)}`;
  if (t.look === "you") return "Waits on you";
  if (t.stands === "building") return `Running${which}`;
  if (t.stands === "stopped") return `${halted(t, now)}${which}`;
  if (t.stands === "unknown") return unsure(t);
  if (t.state === "review") return `In review${which}`;
  if (t.state === "blocked") return t.blockedBy.length ? `Blocked by ${t.blockedBy.join(", ")}` : upper(t.stateText) || "Blocked";
  if (t.state === "ready") return "Ready to start";
  if (t.state === "waiting") return t.blockedBy.length ? `After ${t.blockedBy.join(", ")}` : "Not started";
  return wordOf(t);
}

// What the board knows about who is at work on a task, in full sentences. Null when the agent at work already shows it.
// `others` is true when somebody is at work on the plan, and the board does not know on which task.
export function workWords(t: TaskView, others: boolean, now: number): string | null {
  const { work } = t, said = planSays(t), says = `The plan says “${said || t.stateText || "building"}”`, at = since(t, now);
  if (work?.is === "stopped") {
    if (work.by === "agent") return `Nobody is at work on it now. ${says}.`;
    return `Nobody is at work on it now, as far as the board can see. ${says}${at && `, and it last changed ${at}`}.`;
  }
  if (work?.by === "words") return `${says}. That does not tell whether somebody is at work on it.`;
  if (work?.by === "away") return `${says}, but ${work.machine ?? "the machine that has it"} stopped sending. So the board does not know whether somebody is at work on it.`;
  if (work?.by === "others") return `${says}, but ${t.agents.length || t.before.length ? "its own agents stopped" : "it has no agent that the board knows"}. ${others ? "Somebody is at work on the plan, and the board cannot tell on which task." : "Somebody changed the plan a moment ago, and the board cannot see who."}`;
  if (isRunning(t) && isFinished(t)) return `The plan says “${t.stateText || LOOK[t.state].toLowerCase()}”, and an agent is still at work on it.`;
  return outWord(t.stateText) || (isRunning(t) && t.state !== "building") ? `${says}.` : null;
}

// Tool names become plain verbs. A tool that is not here keeps its own name.
const VERBS: Record<string, [now: string, past: string]> = {
  Edit: ["Editing", "Edited"], MultiEdit: ["Editing", "Edited"], NotebookEdit: ["Editing", "Edited"], Write: ["Writing", "Wrote"],
  Read: ["Reading", "Read"], Bash: ["Running", "Ran"], Grep: ["Searching for", "Searched for"], Glob: ["Looking for", "Looked for"],
  WebFetch: ["Reading", "Read"], WebSearch: ["Searching the web for", "Searched the web for"], Agent: ["Starting", "Started"], Task: ["Starting", "Started"],
  Skill: ["Using the skill", "Used the skill"], TodoWrite: ["Updating its list", "Updated its list"],
  AskUserQuestion: ["Asks", "Asked"], ExitPlanMode: ["Asks", "Asked"], SubagentHandback: ["Handing in its report", "Handed in its report"],
};
const SAID: Record<string, string> = { Says: "Said", Prompt: "Was asked", Brief: "Was asked", Screenshot: "Took a screenshot" };

// A long path in a sentence reads as its file name.
const short = (s: string) => s.replace(/(?<![\w:/])~?(?:\/[^\s/]+){2,}\/([^\s/]+)/g, "$1");

// For the Commands log only.
export function act({ detail, ...a }: Activity, tense: "now" | "past"): { verb: string; rest: string; code: boolean } {
  // What an agent says is markdown. In one line its marks are only noise.
  if (a.kind !== "tool") return { verb: tense === "now" && a.label === "Says" ? "" : (SAID[a.label] ?? a.label), rest: short(detail.replace(/\*\*|`/g, "")), code: false };
  // A command arrives as its description ("Run the unit tests"), which is already a sentence.
  if (a.label === "Bash" && detail.includes(" ")) return { verb: "", rest: short(detail), code: false };
  const verb = VERBS[a.label]?.[tense === "now" ? 0 : 1] ?? a.label;
  return { verb, rest: short(detail), code: /^[\w./~@#-]+$/.test(detail) };
}
// The server starts with "It asks you:". The mark beside it already says that.
export const bare = (why: string) => { const s = why.replace(/^(it )?(asks( you)?|waits (for|on) you): */i, ""); return upper(s); };
// What stops an agent, in one sentence. The word comes first, so the shape or colour is never the only sign.
export function stopped(a: Agent): string {
  const why = (a.story.blocked ?? (a.story.needsYou ? a.question : null));
  if (!why || a.status === "done") return "";
  if (a.story.needsYou) return `${a.status === "waiting" ? "Asks" : "Waits on you"}: ${bare(why)}`;
  return /^blocked/i.test(why) ? why : `Blocked: ${why}`;
}

// One line in plain words: what stops the agent, what it does now, or why it does nothing. Never a command.
export function doing(a: Agent, now: number): string {
  const since = a.lastAt ? duration(now - Date.parse(a.lastAt)) : "some time";
  if (stopped(a)) return stopped(a);
  if (a.story.needsYou && a.status !== "done") return "Waits on you";
  if (a.status === "waiting") return "Waits";
  if (a.status === "idle") return `Idle for ${since}`;
  if (a.status === "stale") return `No news for ${since}`;
  if (a.status === "done") return since === "seconds" ? "Finished just now" : `Finished ${since} ago`;
  return a.story.now || "At work";
}

// The mark beside an agent: orange only when the person must act, hatched when something else stops it.
export type Tone = Agent["status"] | "stuck";
export const tone = (a: Agent): Tone =>
  a.status === "done" ? "done" : a.story.needsYou ? "waiting" : a.story.blocked ? "stuck" : a.status === "waiting" ? "idle" : a.status;
export const toneWord = (a: Agent): string => { const t = tone(a); return t === "stuck" ? "Blocked" : STATUS[t]; };

// The plain name of what an agent works on. A helper with no task gets none: only a session leads the workstream.
export const LEADS = "Runs the whole workstream";
export const jobOf = (a: Agent, lane: Lane): string =>
  lane.tasks.find((t) => t.id === a.taskId)?.title ?? (a.kind === "subagent" ? "" : lane.kind === "plan" ? LEADS : "No plan");

// The goal, without a name that is already on the screen.
const plain = (s: string) => s.trim().replace(/[.!\s]+$/, "").toLowerCase();
export const goalOf = (goal: string, ...names: string[]): string => {
  const text = goal.trim(), name = names.find((n) => n && text.toLowerCase().startsWith(`${n.toLowerCase()}: `));
  if (names.some((n) => plain(n) === plain(text))) return "";
  return name ? text.charAt(name.length + 2).toUpperCase() + text.slice(name.length + 3) : text;
};
// The caption of a screenshot without a name that already stands beside it: "Open a task, phone width, dark" says "Phone width, dark".
export function captionOf(caption: string, known: string[]): string {
  const name = known.find((n) => n && (plain(caption) === plain(n) || caption.toLowerCase().startsWith(`${n.toLowerCase()}, `)));
  return name ? upper(caption.slice(name.length + 1).trim()) : caption;
}

export function askLink(a: Ask): string {
  const pr = a.url?.match(/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)/)?.[1];
  return pr ? `Open #${pr} on GitHub` : "Open the link";
}
