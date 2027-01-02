import { doing, type Deed } from "./doing.ts";
import { imageSize, type Size } from "./image.ts";
import { brief } from "./mask.ts";
import { mentions, type Mention } from "./mentions.ts";
import { blocks, imageId, NOTICE, promptIn, promptText, toolDetail, toolLabel, type Rec } from "./records.ts";
import { Spans } from "./spans.ts";
import type { Activity, StoryStep } from "./types.ts";
import { askedIn, goalIn, isChat, isIntent, isRepeat, pictureLook, say, sayWhole } from "./words.ts";

const MAX_ACTIVITY = 300;
const MAX_TOLD = 200;
const LOOK_BACK = 12; // steps in which the same words count as a repeat
const CAPTION_REACH = 3; // tool calls between a message and the picture that it is about
const NAME = 40;
const MAX_IMAGES = 40;
const MAX_MENTIONS = 400;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const ASKING = new Set(["AskUserQuestion", "ExitPlanMode"]);
const LAUNCHERS = new Set(["Agent", "Task"]);

export type Logged = Activity & { shotId: string | null; ok: boolean | null; entryId: string | null };
export type Image = Size & { id: string; caption: string; look: string[]; at: string; offset: number; length: number; index: number };
// A prompt that names plans or tickets, and where it is in the file.
export type Named = { offset: number; at: string; named: Mention[] };
// The same for the reader of a transcript. `sure` is true when nothing unread is newer.
export type Order = { at: string; named: Mention[]; sure: boolean };
export type Told = Pick<StoryStep, "id" | "at" | "kind" | "text">;
type Child = { name: string; type: string; doneAt: string | null; failedAt: string | null };
type Pending = { name: string; caption: string; file: string; purpose: string; whole: string; stops: string; entry: Logged };
// What one transcript file says about its agent. It holds no file contents.
export class Transcript {
  id: string;
  sub: boolean;
  plansName: string;
  title = "";
  firstPrompt = "";
  model: string | null = null;
  cwd: string | null = null;
  branch: string | null = null;
  startedAt: string | null = null;
  lastAt: string | null = null;
  ended = false;
  handedBack = false;
  lastText = "";
  #orders: Named[] = []; // each prompt that names a plan or ticket
  #gaps = new Set<number>(); // where each part that is not read yet ends
  touched = new Map<string, Mention & { count: number; last: number }>();
  runs = new Set<string>(); // plan folders whose STATE.md it changes
  delegates = new Set<string>(); // plan folders whose tickets it hands to agents
  made = new Set<string>(); // branches it created
  prs = new Map<string, string>(); // url to the time it first came up
  activity: Logged[] = []; // oldest first
  images: Image[] = [];
  children = new Map<string, Child>(); // by agent id
  calls = new Map<string, Pending>(); // open tool calls by id
  launches = new Map<string, { name: string; type: string; failedAt: string | null }>(); // Agent calls by id
  spans = new Spans();
  told: Told[] = []; // what it said and was asked, in plain sentences, oldest first
  deeds: Deed[] = []; // what its tool calls amount to, oldest first
  goal = ""; // from its prompts, "" when none says what to deliver
  latest: { text: string; at: string } | null = null; // its last message
  stopped = ""; // the error from Claude that ended its turn
  #heard = { text: "", age: 0 }; // its latest message, and the tool calls since
  failed = 0; // tool calls
  unread: { from: string; to: string } | null = null;
  #skipped = false;
  good = 0; // lines that hold a record
  bad = 0;
  #step = 0;

  constructor(id: string, sub: boolean, plansName: string) {
    this.id = id;
    this.sub = sub;
    this.plansName = plansName;
  }

  // True while a question tool is open.
  get asking(): boolean {
    return this.#asks() !== null;
  }

  // The newest tool call that has no result yet: the one that a permission prompt is about.
  get openCall(): Pending | null {
    return [...this.calls.values()].at(-1) ?? null;
  }

  // From an open question tool, or from the end of its last message.
  get question(): string | null {
    const text = this.asked;
    if (this.#asks()) return questionOf(text) || "Waiting for an answer";
    return text ? askedIn(text) || brief(text.split("\n").at(-1)) : null;
  }

  // The open question with the text before it, which can name a pull request or a gate. "" when none is open.
  get asked(): string {
    const open = this.#asks();
    if (open) return open.whole;
    const text = this.ended ? withoutCloser(this.lastText.trim()) : "";
    return /\?["')*_`]*$/.test(text) ? text.slice(-1200) : "";
  }

  #asks(): Pending | null {
    for (const call of this.calls.values()) if (ASKING.has(call.name)) return call;
    return null;
  }

  // Called where a part of the file is left out. The answers to open calls can be in that part.
  skip(to: number): void {
    this.#gaps.add(to);
    this.calls.clear();
    this.spans.skip();
    this.#skipped = true;
  }

  // A line of a part that was left out. Only a prompt that names a plan or ticket counts, and it is returned.
  late(line: string, offset: number): Named | null {
    if (!line.includes("tickets/") && !line.includes(`${this.plansName}/`)) return null;
    if (!/"type": ?"(?:user|queued_command)"/.test(line) || /"type": ?"tool_result"/.test(line)) return null;
    try {
      const r: Rec = JSON.parse(Buffer.from(line, "latin1").toString("utf8"));
      const text = promptIn(r);
      const named = text ? mentions(promptText(text), this.plansName) : [];
      return named.length ? { offset, at: typeof r.timestamp === "string" ? r.timestamp : "", named } : null;
    } catch {
      return null;
    }
  }

  filled(to: number): void {
    this.#gaps.delete(to);
  }

  // True while a part of the file is not read yet.
  get unsure(): boolean {
    return this.#gaps.size > 0;
  }

  // The prompts that name a plan or ticket, oldest first.
  get orders(): Order[] {
    const last = Math.max(...this.#gaps);
    return this.#orders.map(({ offset, at, named }) => ({ at, named, sure: offset >= last }));
  }

  #order(clean: string, offset: number, at: string): void {
    this.order({ offset, at, named: mentions(clean, this.plansName) });
  }

  order(o: Named): void {
    if (!o.named.length) return;
    this.#orders.push(o);
    this.#orders = this.#orders.sort((a, b) => a.offset - b.offset).slice(-MAX_MENTIONS);
  }

  line(raw: Buffer, offset: number): void {
    let r: Rec;
    try {
      r = JSON.parse(raw.toString("utf8"));
    } catch {
      this.bad++;
      return;
    }
    if (!r || typeof r !== "object") return;
    try {
      this.#record(r, offset, raw.length);
      this.good++;
    } catch {
      this.bad++; // a record of another shape, which must not stop the ones after it
    }
  }

  #record(r: Rec, offset: number, length: number): void {
    this.#meta(r);
    const at = typeof r.timestamp === "string" ? r.timestamp : (this.lastAt ?? "");
    if (r.type === "user") this.#user(r, at, offset, length);
    else if (r.type === "assistant") this.#assistant(r, at, offset);
    else if (r.type === "attachment") this.#queued(r, at, offset);
    else if (r.type === "queue-operation") this.#notice(r.content, at);
    else if (r.type === "system" && (r.subtype === "stop_hook_summary" || r.subtype === "turn_duration")) this.ended = true;
    if (this.startedAt && (r.type === "user" || r.type === "assistant")) this.#mark(Date.parse(r.timestamp));
  }

  #mark(at: number): void {
    // A subagent that ends with a question has finished, so only an open question tool counts for it.
    if (at) this.spans.mark(at, Boolean(this.sub ? this.#asks() : this.question));
  }

  #meta(r: Rec): void {
    if (r.type === "custom-title" && r.customTitle) this.title = brief(r.customTitle, 80);
    else if (r.type === "ai-title" && r.aiTitle && !this.title) this.title = brief(r.aiTitle, 80);
    else if (r.type === "pr-link" && typeof r.prUrl === "string" && !this.prs.has(r.prUrl)) this.prs.set(r.prUrl, r.timestamp ?? "");
    if (typeof r.cwd === "string") this.cwd = r.cwd;
    if (typeof r.gitBranch === "string" && r.gitBranch) this.branch = r.gitBranch;
    if (typeof r.timestamp !== "string" || !["user", "assistant", "attachment"].includes(r.type)) return;
    if (this.#skipped && this.lastAt) this.unread = { from: this.unread?.from ?? this.lastAt, to: r.timestamp };
    this.#skipped = false;
    // A subagent file opens with copies of the parent's prompt, so its own start is its first user record.
    if (!this.startedAt && (!this.sub || r.type === "user")) this.startedAt = r.timestamp;
    if (r.type !== "attachment" && (!this.lastAt || r.timestamp > this.lastAt)) this.lastAt = r.timestamp;
  }

  #log(at: string, kind: Activity["kind"], label: string, detail: string, entryId: string | null = null): Logged {
    const entry: Logged = { at, kind, label, detail, shotId: null, ok: null, entryId };
    this.activity.push(entry);
    if (this.activity.length > MAX_ACTIVITY * 1.5) this.activity = this.activity.slice(-MAX_ACTIVITY);
    return entry;
  }

  #prompt(text: string, at: string, offset: number): void {
    const entryId = `${offset}-0`;
    const clean = promptText(text);
    if (!clean) return;
    this.ended = false;
    this.handedBack = false;
    if (/^\[Request interrupted/.test(clean)) {
      this.ended = true;
      this.lastText = "";
      this.#dropCalls(at);
      this.#log(at, "result", "Interrupted", "", entryId);
      return;
    }
    const goal = goalIn(clean);
    if (!this.sub || !this.firstPrompt) this.goal = goal || this.goal;
    this.stopped = "";
    this.#tell(at, "start", this.firstPrompt ? goal && `Got new instructions: ${goal}` : goal || say(clean), entryId);
    this.#order(clean, offset, this.firstPrompt ? at : (this.startedAt ?? at)); // the first prompt holds from the start
    this.firstPrompt ||= firstSentence(clean);
    this.#log(at, "prompt", this.sub ? "Brief" : "Prompt", brief(clean, 200), entryId);
  }

  #notice(text: unknown, at: string): boolean {
    if (typeof text !== "string" || !NOTICE.test(text)) return false;
    const id = text.match(/<task-id>([\w-]+)<\/task-id>/)?.[1];
    const status = text.match(/<status>(\w+)<\/status>/)?.[1];
    if (id && status) this.#childDone(id, status === "completed", at);
    return true;
  }

  // The open calls get no result any more. A subagent that one of them started has stopped too.
  #dropCalls(at: string): void {
    for (const id of this.calls.keys()) this.#launchFailed(id, at);
    this.calls.clear();
  }

  #launchFailed(callId: string, at: string): void {
    const launch = this.launches.get(callId);
    if (launch) launch.failedAt = at;
  }

  #childDone(id: string, well: boolean, at: string): void {
    const child = this.children.get(id);
    if (child) Object.assign(child, well ? { doneAt: at, failedAt: null } : { doneAt: null, failedAt: at });
  }

  #queued(r: Rec, at: string, offset: number): void {
    const text = promptIn(r);
    if (text && !this.#notice(text, at)) this.#prompt(text, at, offset);
  }

  #user(r: Rec, at: string, offset: number, length: number): void {
    const parts = blocks(r.message?.content);
    let index = 0;
    for (const p of parts) {
      if (p.type !== "tool_result") continue;
      const call = this.calls.get(p.tool_use_id);
      this.calls.delete(p.tool_use_id);
      this.ended = false;
      if (call) call.entry.ok = !p.is_error;
      if (p.is_error) this.failed++;
      if (p.is_error) this.#launchFailed(p.tool_use_id, at);
      else if (call?.stops) this.#childDone(call.stops, false, at); // a notice does not always come
      if (p.is_error) this.#log(at, "result", "Failed", call?.caption ?? "");
      for (const b of blocks(p.content)) {
        if (b.type !== "image") continue;
        const id = this.#image(b, this.#heard.age <= CAPTION_REACH ? this.#heard.text : "", pictureLook(call?.file ?? ""), at, offset, length, index++);
        if (id) (call?.entry ?? this.#log(at, "result", "Screenshot", "")).shotId ??= id;
      }
      this.#launched(r.toolUseResult, p.tool_use_id, at);
    }
    const text = promptIn(r);
    if (!text || this.#notice(text, at)) return;
    // A prompt that a person types ends every open call. After a kill and a resume, no result comes for them.
    if (!r.isMeta && !parts.some((p) => p.type === "tool_result") && promptText(text)) this.#dropCalls(at);
    this.#prompt(text, at, offset);
  }

  #launched(result: unknown, callId: string, at: string): void {
    const agentId = (result as Rec)?.agentId;
    if (typeof agentId !== "string") return;
    const launch = this.launches.get(callId);
    const type = launch?.type ?? "agent";
    const known = this.children.get(agentId) ?? { name: launch?.name ?? "", type, doneAt: null, failedAt: null };
    this.children.set(agentId, known);
    if ((result as Rec).status === "completed") known.doneAt = at;
  }

  #image(b: Rec, caption: string, look: string[], at: string, offset: number, length: number, index: number): string | null {
    const s = b.source;
    if (s?.type !== "base64" || typeof s.data !== "string" || !IMAGE_TYPES.has(s.media_type)) return null;
    const id = imageId(this.id, s.data);
    this.images = this.images.filter((i) => i.id !== id).slice(-MAX_IMAGES + 1);
    const size = imageSize(Buffer.from(s.data.slice(0, 160_000), "base64"));
    this.images.push({ id, caption, look, at, offset, length, index, ...size });
    return id;
  }

  #tell(at: string, kind: Told["kind"], text: string, id: string): void {
    if (!text) return;
    const back = kind === "asked" || kind === "blocked" ? 1 : LOOK_BACK;
    if (isRepeat(text, this.told.slice(-back).filter((t) => t.kind !== "start").map((t) => t.text))) return;
    this.told.push({ id, at, kind, text });
    if (this.told.length > MAX_TOLD * 1.5) this.told = this.told.slice(-MAX_TOLD);
  }

  #said(at: string, text: string, error: boolean, last: boolean, id: string): void {
    const asked = error ? "" : askedIn(text);
    const words = error ? sayWhole(text) : say(text);
    this.stopped = error ? words : "";
    // What it says right after a picture is usually about that picture.
    const shows = isIntent(words) || isChat(words) ? "" : words;
    if (this.#heard.age <= CAPTION_REACH) for (const i of this.images.slice(-CAPTION_REACH)) if (i.at <= at) i.caption ||= shows;
    this.#heard = { text: shows, age: 0 };
    this.latest = words || asked ? { text: words || asked, at } : null;
    if (!error && !asked && !last && isIntent(words)) return;
    this.#tell(at, error ? "blocked" : asked ? "asked" : kindOf(words), asked || (last ? say(text, 420, 3) : words), id);
  }

  #did(at: string, name: string, input: Rec, id: string): void {
    this.#heard.age++;
    const deed = doing(name, input);
    if (deed) this.deeds.push({ at, ...deed });
    if (this.deeds.length > MAX_ACTIVITY) this.deeds = this.deeds.slice(-MAX_ACTIVITY / 2);
    if (ASKING.has(name)) this.#tell(at, "asked", questionOf(wholeQuestion(input)), id);
    if (name === "SubagentHandback") {
      const report = String(input.message ?? "");
      const result = say(report);
      this.latest = result ? { text: result, at } : null;
      this.#tell(at, "finished", say(report, 420, 3), id);
    }
  }

  #assistant(r: Rec, at: string, offset: number): void {
    const m = r.message ?? {};
    if (typeof m.model === "string" && !m.model.startsWith("<")) this.model = m.model;
    for (const [i, b] of blocks(m.content).entries()) {
      if (b.type === "text" && b.text?.trim()) {
        this.lastText = b.text.slice(-2000);
        this.#said(at, b.text, Boolean(r.isApiErrorMessage), m.stop_reason === "end_turn", `${offset}-${i}`);
        this.#log(at, "text", r.isApiErrorMessage ? "Error" : "Says", brief(b.text.trim().split(/\n\s*\n/)[0], 240), `${offset}-${i}`);
      } else if (b.type === "tool_use") {
        this.#call(b, at, `${offset}-${i}`);
      }
    }
    this.ended = Boolean(r.isApiErrorMessage) || ["end_turn", "stop_sequence", "refusal"].includes(m.stop_reason);
  }

  #call(b: Rec, at: string, entryId: string): void {
    const name = String(b.name ?? "Tool");
    const input: Rec = b.input && typeof b.input === "object" ? b.input : {};
    const detail = toolDetail(name, input);
    const whole = ASKING.has(name) ? wholeQuestion(input) : "";
    const entry = this.#log(at, "tool", toolLabel(name), brief(whole, 200) || detail, entryId);
    this.#did(at, name, input, entryId);
    this.calls.set(b.id, { name, caption: detail || toolLabel(name), whole, entry,
      file: typeof input.file_path === "string" ? input.file_path : "", purpose: typeof input.description === "string" ? input.description : "",
      stops: name === "TaskStop" ? String(input.task_id ?? "") : "",
    });
    if (this.calls.size > 200) this.calls.delete(this.calls.keys().next().value as string);
    this.handedBack = name === "SubagentHandback";
    if (LAUNCHERS.has(name)) {
      this.launches.set(b.id, { name: brief(input.description, 80), type: brief(input.subagent_type ?? "general-purpose", 60), failedAt: null });
      for (const m of mentions(String(input.prompt ?? "").slice(0, 20_000), this.plansName)) {
        if (m.slug && m.nn) this.delegates.add(m.slug);
        this.#touch({ ...m, nn: null, file: null });
      }
      return;
    }
    this.#evidence(name, input);
  }

  #evidence(name: string, input: Rec): void {
    const command = typeof input.command === "string" ? input.command.slice(0, 20_000) : "";
    const text = [input.file_path, input.path, input.notebook_path, command].filter((s) => typeof s === "string").join("\n");
    if (!text) return;
    const named = mentions(text, this.plansName);
    for (const m of named) this.#touch(m);
    const writes = ["Edit", "Write", "MultiEdit"].includes(name)
      ? /\/STATE\.md$/.test(input.file_path ?? "")
      : /(>|\btee\b|\bsed\s+-i|\bperl\s+-\w*i)[^\n|]*STATE\.md/.test(command);
    if (writes) for (const m of named) if (m.slug) this.runs.add(m.slug);
    for (const m of command.matchAll(/\bgit\s+(?:-C\s+\S+\s+)?(?:switch\s+(?:-c|-C|--create)|checkout\s+-[bB]|worktree\s+add\s+(?:\S+\s+)?-[bB])\s+["']?([\w./@+-]+)/g)) {
      this.made.add(m[1]);
    }
  }

  #touch(m: Mention): void {
    const key = `${m.slug}|${m.nn}|${m.file}`;
    const old = this.touched.get(key);
    if (!old && this.touched.size >= MAX_MENTIONS) return;
    this.touched.set(key, { ...m, count: (old?.count ?? 0) + 1, last: ++this.#step });
  }
}

const wholeQuestion = (input: Rec) => String(input.questions?.[0]?.question ?? "Is this plan right?").slice(0, 4000);
// A question tool can also hold an order, such as "Pick a colour".
const questionOf = (text: string) => askedIn(text) || sayWhole(text, 400, 6);

const LAST_QUESTION = /(?:^|[.!?:;]["')*_`]*\s+|\n\s*)([^.!?\n]+\?["')*_`]*)$/;
const CLOSER = /\banything else\b|\bany (?:other |more |further )?questions\b|\bhow (?:else )?can i help\b|\bwhat (?:else )?can i (?:do|help)\b|\bdoes (?:that|this) help\b|\bwhat(?:'s| is|\u2019s| should (?:i|we) \w+(?: on)?) next\b|\bwhat (?:would you like|do you want)(?: me)? to \w+(?: on)?(?: next)?\W*$/i;

// A polite last question, such as "Anything else?", waits for nobody.
function withoutCloser(text: string): string {
  for (;;) {
    const last = text.match(LAST_QUESTION)?.[1];
    if (!last || !CLOSER.test(last)) return text;
    text = text.slice(0, -last.length).trimEnd();
  }
}

const STUCK = /\b(?:blocked|stuck|cannot (?:continue|go on|proceed)|can't (?:continue|go on|proceed)|needs? your )/i;
const FREE = /(?:\b(?:not|no longer|never)|n['\u2019]t)\s+(?:(?:yet|currently|really|actually|any ?more)\s+)?(?:blocked|stuck|needs? your )/gi;
const FOUND = /\b(?:found|turns? out|discovered|the (?:real )?(?:cause|problem|reason|bug) is|real (?:bug|fault|problem)s?|root cause)\b/i;
const ENDED = /^(?:done|finished|fixed|complete[d.]?)\b|\b(?:is|are|all|now) (?:done|finished|complete|fixed|ready|merged)\b/i;

function kindOf(text: string): Told["kind"] {
  return STUCK.test(text.replace(FREE, "")) ? "blocked" : FOUND.test(text) ? "found" : ENDED.test(text) ? "finished" : "progress";
}

// The first sentence of a prompt, cut at a word.
function firstSentence(text: string): string {
  const line = brief(text.split("\n").find((l) => l.trim()) ?? "", 200).split(/(?<=[^.\s])[.!?:](?:\s|$)/)[0];
  if (line.length <= NAME) return line;
  const cut = line.slice(0, NAME);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 20)).replace(/[\s,;:-]+$/, "")}…`;
}
