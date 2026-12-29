// Lets a small model write the stories and the sentence of each workstream, within its limits.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Entry } from "./transcripts.ts";
import { outputEntry, outputPage } from "./output.ts";
import { saveJson } from "./save.ts";
import { LoggedOut, Missing, SmallModel, type Prompt } from "./small-model.ts";
import type { Built } from "./snapshot.ts";
import type { Summary } from "./story.ts";
import { question, readAnswer, RULES, SCHEMA } from "./summary-ask.ts";
import { readWork, WORK_RULES, WORK_SCHEMA, workQuestion } from "./summary-work.ts";
import type { Agent, OutputEntry } from "./types.ts";
import { isRepeat } from "./words.ts";
import { reportOf, type Report, type SavedNow } from "./workstream-now.ts";

const MINUTE = 60_000;
const EVERY = 2 * MINUTE;
const AT_ONCE = 2;
const RECENT = 30 * MINUTE;
const LONGEST_PAUSE = 60 * MINUTE;
const MAX_ENTRIES = 100;
const MAX_STEPS = 60;
const KEEP = 7 * 24 * 60 * MINUTE;

type Saved = Summary & { offset: number }; // where the last line that it covers starts
type File = { day: string; used: number; dollars: number; agents: Record<string, Saved>; works: Record<string, SavedNow> };
type Pause = { until: number; times: number; why: string };
type Limits = { daily: number; seconds: number };
type Job = { key: string; last: string; login: string | undefined; run: (login: string) => Promise<void> };

const today = () => new Date().toISOString().slice(0, 10);
const time = (at: number) => new Date(at).toTimeString().slice(0, 5);
const isRecent = (at: string | null, now: number) => now - (Date.parse(at ?? "") || 0) < RECENT;
const startOf = (e: OutputEntry) => Number(e.id.split("-")[0]);

export class Summaries {
  on: boolean;
  stories = new Map<string, Summary>();
  works = new Map<string, SavedNow>(); // by workstream id
  limits: Limits;
  folder: string;
  #model: SmallModel;
  #file: string;
  #saved: File;
  #running = new Set<string>();
  #tried = new Map<string, number>(); // by agent or workstream
  #nothing = new Map<string, string>(); // the last time of an agent that had too little to tell
  #pauses = new Map<string, Pause>(); // by login folder
  #onChange: () => void;

  constructor(on: boolean, stateDir: string, onChange: () => void, limits: Limits) {
    this.on = on;
    this.limits = limits;
    this.#onChange = onChange;
    this.#file = join(stateDir, "summaries.json");
    this.folder = join(stateDir, "summaries");
    this.#model = new SmallModel(this.folder, limits.seconds);
    this.#saved = load(this.#file);
    if (!on) return;
    for (const [id, s] of Object.entries(this.#saved.works)) this.works.set(id, s);
    for (const [id, s] of Object.entries(this.#saved.agents)) this.stories.set(id, s);
  }

  // One line for a person. It holds no count, so the snapshot does not change with every update.
  get note(): string {
    if (!this.on) return "Summaries are off, so the board works out the stories itself.";
    if (this.#left() <= 0) return `Summaries reached the limit of ${this.limits.daily} for today, so the board works out the stories itself.`;
    const pause = [...this.#pauses.values()].find((p) => p.until > Date.now());
    return pause ? `${pause.why}, so the board works out the stories itself. It tries again at ${time(pause.until)}.` : "Summaries are written by a small Claude model.";
  }

  get health(): object {
    this.#left();
    return { on: this.on, note: this.note, today: this.#saved.used, limit: this.limits.daily, dollars: Number(this.#saved.dollars.toFixed(4)) };
  }

  // Starts updates for what changed, those that waited longest first.
  look(built: Built, files: Map<string, Entry>, logins: Map<string, string>, now = Date.now()): void {
    if (!this.on) return;
    const free = (key: string) => !this.#running.has(key) && now - (this.#tried.get(key) ?? 0) >= EVERY;
    const due = [...this.#agentJobs(built, files, logins, now), ...this.#workJobs(built, logins, now)].filter((j) => free(j.key));
    due.sort((a, b) => (this.#tried.get(a.key) ?? 0) - (this.#tried.get(b.key) ?? 0) || b.last.localeCompare(a.last));
    for (const { key, login, run } of due) {
      if (this.#running.size >= AT_ONCE || this.#left() <= 0) return;
      if (!login || (this.#pauses.get(login)?.until ?? 0) > now) continue;
      this.#running.add(key);
      this.#tried.set(key, now);
      this.#attempt(login, () => run(login)).finally(() => {
        this.#running.delete(key);
        this.#onChange();
      });
    }
  }

  // The agents that did something new.
  #agentJobs(built: Built, files: Map<string, Entry>, logins: Map<string, string>, now: number): Job[] {
    return built.snapshot.agents
      .filter((a) => files.has(a.id) && isRecent(a.lastAt, now) && a.lastAt! > (this.stories.get(a.id)?.at ?? "") && this.#nothing.get(a.id) !== a.lastAt)
      .map((a) => ({ key: a.id, last: a.lastAt!, login: logins.get(a.account.name), run: (login) => this.#update(a, built, files.get(a.id)!, login) }));
  }

  // The workstreams whose tasks or agents say something new. Each agent has its first summary before that.
  #workJobs(built: Built, logins: Map<string, string>, now: number): Job[] {
    const byId = new Map(built.snapshot.agents.map((a) => [a.id, a]));
    return built.snapshot.workstreams.flatMap((w): Job[] => {
      const own = w.agentIds.flatMap((id) => byId.get(id) ?? []);
      const recent = own.filter((a) => isRecent(a.lastAt, now)).sort((a, b) => b.lastAt!.localeCompare(a.lastAt!));
      const early = recent.some((a) => !this.stories.has(a.id) && !this.#nothing.has(a.id) && (this.#running.has(a.id) || !this.#tried.has(a.id)));
      const report = recent.length && !early ? reportOf(w, own) : null;
      if (!report || report.of === this.works.get(w.id)?.of) return [];
      const login = recent.map((a) => logins.get(a.account.name)).find((l) => l && !((this.#pauses.get(l)?.until ?? 0) > now));
      return [{ key: `workstream ${w.id}`, last: report.at, login, run: (l) => this.#tellWork(w.id, report, l) }];
    });
  }

  #left(): number {
    if (this.#saved.day !== today()) Object.assign(this.#saved, { day: today(), used: 0, dollars: 0 });
    return this.limits.daily - this.#saved.used;
  }

  // Counted and saved before the call, so a crash or a second copy of the board cannot go past the limit.
  #count(): void {
    this.#merge();
    if (this.#left() <= 0) throw new Error("limit");
    this.#saved.used++;
    this.#save();
  }

  async #attempt(login: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.#pause(login, error);
    }
    this.#save();
  }

  async #ask(prompt: Prompt, login: string): Promise<unknown> {
    this.#count();
    const reply = await this.#model.ask(prompt, login);
    this.#saved.dollars += reply.dollars;
    return reply.value;
  }

  async #update(a: Agent, built: Built, e: Entry, login: string): Promise<void> {
    const old = this.#saved.agents[a.id];
    const source = { ...built.transcripts.get(a.id)!, agentId: a.id, hasShot: () => false };
    const { entries } = await outputPage({ ...source, before: null, limit: MAX_ENTRIES });
    const fresh = entries.filter((x) => startOf(x) > (old?.offset ?? -1)).reverse();
    const small = fresh.length < 3 && fresh.every((x) => x.kind === "tool");
    if (!fresh.length || (old && small && a.status === "working")) return void this.#nothing.set(a.id, a.lastAt!);
    const brief = old ? "" : await firstPrompt(source, e, fresh);
    const told = (built.story.get(a.id) ?? []).filter((s) => !["shot", "start"].includes(s.kind)).slice(-6).map((s) => s.text);
    const others = built.snapshot.agents.filter((x) => x.workstreamId === a.workstreamId && x.id !== a.id).map((x) => x.short).slice(-40);
    const known = { name: a.name, status: a.status, goal: old?.goal ?? a.story.goal, now: old?.now ?? "", told, role: old?.role ?? "", others };
    const answer = readAnswer(await this.#ask({ text: question(known, brief, fresh), schema: SCHEMA, rules: RULES }, login));
    if (!answer) throw new Error("no answer");
    this.#keep(a, fresh, answer, old, told);
    this.#pauses.delete(login);
  }

  async #tellWork(id: string, report: Report, login: string): Promise<void> {
    const now = readWork(await this.#ask({ text: workQuestion(report), schema: WORK_SCHEMA, rules: WORK_RULES }, login));
    if (!now) throw new Error("no answer");
    this.works.set(id, (this.#saved.works[id] = { at: report.at, now, of: report.of }));
    this.#pauses.delete(login);
  }

  #keep(a: Agent, fresh: OutputEntry[], answer: NonNullable<ReturnType<typeof readAnswer>>, old: Saved | undefined, told: string[]): void {
    const { id } = a;
    const last = fresh.at(-1)!;
    const steps = answer.steps.map((s, i) => {
      const e = fresh[s.n] ?? last;
      return { id: `${id}:told:${e.id}:${i}`, agentId: id, at: e.at, kind: s.kind, text: s.text, shotId: null, url: null };
    }).filter((s) => !isRepeat(s.text, told));
    const saved: Saved = {
      at: last.at > a.lastAt! ? last.at : a.lastAt!, role: old?.role || answer.role, goal: answer.goal, now: answer.now, blocked: answer.blocked, steps: [...(old?.steps ?? []), ...steps].slice(-MAX_STEPS), offset: startOf(last),
    };
    this.#saved.agents[id] = saved;
    this.stories.set(id, saved);
  }

  // One failure can be chance. More of them make the wait double, up to an hour.
  #pause(login: string, error: unknown): void {
    const times = (this.#pauses.get(login)?.times ?? 0) + 1;
    const [why, minutes] = error instanceof Missing ? (["The claude command was not found", 10] as const)
      : error instanceof LoggedOut ? (["Claude is not logged in", 10] as const) : (["The last summary failed", 1] as const);
    this.#pauses.set(login, { until: Date.now() + Math.min(LONGEST_PAUSE, minutes * MINUTE * 2 ** (times - 1)), times, why });
  }

  // Another copy of the board can write the same file, so the newest summary of each agent counts.
  #merge(): void {
    const disk = load(this.#file);
    this.#left();
    if (disk.day === this.#saved.day) {
      this.#saved.used = Math.max(this.#saved.used, disk.used);
      this.#saved.dollars = Math.max(this.#saved.dollars, disk.dollars);
    }
    for (const [id, s] of Object.entries(disk.agents)) {
      if (s.at <= (this.#saved.agents[id]?.at ?? "")) continue;
      this.#saved.agents[id] = s;
      this.stories.set(id, s);
    }
    for (const [id, s] of Object.entries(disk.works)) {
      if (s.at > (this.#saved.works[id]?.at ?? "")) this.works.set(id, (this.#saved.works[id] = s));
    }
  }

  #save(): void {
    this.#merge();
    const from = new Date(Date.now() - KEEP).toISOString();
    const young = <T extends { at: string }>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([, s]) => s.at > from));
    Object.assign(this.#saved, { agents: young(this.#saved.agents), works: young(this.#saved.works) });
    saveJson(this.#file, this.#saved);
  }
}

// The words that started the agent, when they are older than the entries it gets.
async function firstPrompt(source: Parameters<typeof outputEntry>[0], e: Entry, fresh: OutputEntry[]): Promise<string> {
  const id = e.log.told.find((t) => t.kind === "start")?.id;
  if (!id || fresh.some((x) => x.id === id)) return "";
  const [offset, index] = id.split("-").map(Number);
  return (await outputEntry(source, offset, index).catch(() => null))?.text ?? "";
}

function load(path: string): File {
  try {
    const f = JSON.parse(readFileSync(path, "utf8"));
    const good = (s: Saved) => typeof s?.goal === "string" && typeof s.now === "string" && Array.isArray(s.steps) && Number.isInteger(s.offset);
    const agents = Object.fromEntries(Object.entries(f.agents as Record<string, Saved>).filter(([, s]) => good(s)));
    const whole = (s: SavedNow) => [s?.at, s?.now, s?.of].every((x) => typeof x === "string");
    const works = Object.fromEntries(Object.entries((f.works ?? {}) as Record<string, SavedNow>).filter(([, s]) => whole(s)));
    return { day: String(f.day), used: Number(f.used) || 0, dollars: Number(f.dollars) || 0, agents, works };
  } catch {
    return { day: today(), used: 0, dollars: 0, agents: {}, works: {} };
  }
}
