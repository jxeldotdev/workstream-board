import { readdirSync, readFileSync, readlinkSync, realpathSync, type Dirent } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { accountOf } from "./accounts.ts";
import { running, type Process } from "./alive.ts";
import { Gaps, thin, type Gap } from "./gaps.ts";
import { brief } from "./mask.ts";
import { Tail, times } from "./tail.ts";
import { Transcript, type Named } from "./transcript.ts";
import type { Account } from "./types.ts";
import { statOf, Watches } from "./watch.ts";

const HOT_TAIL = 8 * 1024 * 1024;
const COLD_TAIL = 512 * 1024;
const HOUR = 3_600_000;
const PARALLEL = 8;
const FILL_AFTER = 1000; // the first answer goes before the parts that were left out
const SAVE_EVERY = 30_000;

type Root = { dir: string; account: Account };
type Skipped = { entry: Entry; from: number; to: number; known: Gap | null };
type Found = { path: string; account: Account; id: string; sessionId: string; sub: boolean; mtime: number; size: number; ino: number; born: number };
// One folder of <claude>/projects, with its transcripts of the last days and the folders to watch.
type Project = { account: Account; stale: boolean; found: Found[]; folders: Set<string> };
type Meta = { name: string; type: string; toolUseId: string };
// `alive` is null when the process runs where its number means nothing here, such as in a container.
export type Live = { status: string; at: number; process: Process; alive: boolean | null };
export type Entry = Found & { tail: Tail; log: Transcript; meta: Meta | null; failed: boolean };

// True when nothing in the transcript could be read.
export const isBroken = (e: Entry) => !e.log.good && (e.failed || e.log.bad > 0);

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function eachLimit<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Finds the transcripts of every Claude folder and keeps them read up to their last byte.
export class Claude {
  dirs: string[];
  days: number;
  plansName: string;
  files = new Map<string, Entry>(); // by path
  live = new Map<string, Live>(); // by session id, from <claude>/sessions
  logins = new Map<string, string>(); // login folder by account name
  ignore = ""; // a working folder whose sessions stay off the board
  note = "";
  ok = true;
  watches: Watches;
  onChange: () => void; // a part that was left out is read now
  #gaps: Gaps;
  #skipped: Skipped[] = [];
  #filling = false;
  #roots = ""; // the real folders at the last full scan
  #projectRoots: Root[] = [];
  #sessionRoots: Root[] = [];
  #projects = new Map<string, Project>(); // by path
  // What the next scan has to read.
  #all = true;
  #listDue = true;
  #sessionsDue = true;
  #grown = new Set<string>(); // transcripts
  #named = new Set<string>(); // transcripts whose .meta.json is new

  constructor(dirs: string[], days: number, plansName: string, stateDir: string, onEvent: () => void, onChange: () => void) {
    this.dirs = dirs;
    this.days = days;
    this.plansName = plansName;
    this.#gaps = new Gaps(stateDir, plansName);
    this.onChange = onChange;
    this.watches = new Watches((path, renamed) => this.mark(path, renamed) && onEvent());
  }

  // Makes the next scan look at every file, for what no event told and for transcripts that got too old.
  recheck(): void {
    this.#all = true;
  }

  // Notes what a file event says. False when the board shows nothing of it.
  mark(path: string, renamed: boolean): boolean {
    if (this.#sessionRoots.some((r) => path === r.dir || dirname(path) === r.dir)) {
      if (/\.json$/.test(path) || !basename(path).includes(".")) this.#sessionsDue = true;
      return this.#sessionsDue;
    }
    const root = this.#projectRoots.find((r) => path === r.dir || path.startsWith(r.dir + sep));
    if (!root || (!/\.jsonl$|\.meta\.json$/.test(path) && basename(path).includes(".") && dirname(path) !== root.dir)) return false;
    const log = path.replace(/\.meta\.json$/, ".jsonl");
    if (this.files.has(log)) {
      (log === path ? this.#grown : this.#named).add(log);
      return true;
    }
    const name = relative(root.dir, path).split(sep)[0];
    if (name === this.#own) return false;
    const dir = join(root.dir, name);
    const project = this.#projects.get(dir);
    if (path !== dir && project) return (project.stale = true);
    if (path === dir && name && !renamed) return false;
    this.#projects.delete(path); // a folder of the same name can be another one
    return (this.#listDue = true);
  }

  // Reads what is new since the last scan. True when something changed.
  async scan(): Promise<boolean> {
    const real = this.#real();
    const all = this.#all || real !== this.#roots;
    this.#roots = real;
    this.#all = false;
    if (all) {
      this.#projectRoots = await this.#rootsOf("projects");
      this.#sessionRoots = await this.#rootsOf("sessions");
      for (const { dir } of [...this.#projectRoots, ...this.#sessionRoots]) this.watches.add(dir);
      for (const p of this.#projects.values()) p.stale = true;
      this.#listDue = this.#sessionsDue = true;
    }
    if (this.#listDue) this.#list();
    let changed = all;
    const grown = this.#grown;
    const named = this.#named;
    this.#grown = new Set();
    this.#named = new Set();
    for (const path of named) {
      const entry = this.files.get(path);
      if (entry && !entry.meta && (entry.meta = await readMeta(path))) changed = true;
    }
    await eachLimit([...grown], PARALLEL, async (path) => {
      const entry = this.files.get(path);
      const s = entry && statOf(path);
      if (entry && s) changed = (await this.#update({ ...entry, mtime: s.mtimeMs, size: s.size, ino: s.ino, born: s.birthtimeMs })) || changed;
      else this.#gone(path);
    });
    changed = (await this.#readProjects()) || changed;
    changed = (await this.#sessions()) || changed;
    this.#fill().catch(() => {});
    if (changed) this.#tell();
    return changed;
  }

  get #own(): string {
    return this.ignore.replace(/[^A-Za-z0-9]/g, "-");
  }

  #gone(path: string): void {
    for (const [dir, p] of this.#projects) if (path.startsWith(dir + sep)) p.stale = true;
  }

  // The folders of the logins that are there now, without a look inside.
  #real(): string {
    const all = this.dirs.flatMap((d) => ["projects", "sessions"].map((name) => join(d, name)));
    return all.map((d) => `${realOf(d) ?? ""} ${statOf(d)?.ino}`).join("\n");
  }

  // Two logins can share one folder through a link. Each real folder is read once, for the first login that has it.
  async #rootsOf(name: string): Promise<Root[]> {
    const roots = new Map<string, Root>();
    for (const login of this.dirs) {
      const dir = realOf(join(login, name));
      if (!dir || roots.has(dir)) continue;
      const account = await accountOf(login);
      roots.set(dir, { dir, account });
      if (!this.logins.has(account.name)) this.logins.set(account.name, login);
    }
    return [...roots.values()];
  }

  #list(): void {
    this.#listDue = false;
    const old = this.#projects;
    this.#projects = new Map();
    for (const { dir, account } of this.#projectRoots) {
      this.watches.add(dir);
      for (const e of entries(dir)) {
        if (!e.isDirectory() || e.name === this.#own) continue;
        const path = join(dir, e.name);
        this.#projects.set(path, Object.assign(old.get(path) ?? { stale: true, found: [], folders: new Set<string>() }, { account }));
      }
    }
    for (const path of old.keys()) if (!this.#projects.has(path)) this.#drop(new Set(), path);
    this.#keepWatches();
  }

  #keepWatches(): void {
    const roots = [...this.#projectRoots, ...this.#sessionRoots].map((r) => r.dir);
    this.watches.keep(new Set([...roots, ...[...this.#projects].flatMap(([dir, p]) => [dir, ...p.folders])]));
  }

  // Forgets the transcripts of a project that are not there any more.
  #drop(found: Set<string>, dir: string): boolean {
    const gone = [...this.files.keys()].filter((path) => path.startsWith(dir + sep) && !found.has(path));
    for (const path of gone) this.files.delete(path);
    return gone.length > 0;
  }

  async #readProjects(): Promise<boolean> {
    const stale = [...this.#projects].filter(([, p]) => p.stale);
    if (!stale.length) return false;
    let changed = false;
    for (const [dir, p] of stale) {
      p.stale = false;
      p.folders = new Set();
      p.found = this.#project(dir, p.account, p.folders);
      changed = this.#drop(new Set(p.found.map((f) => f.path)), dir) || changed;
    }
    this.#keepWatches();
    const newest = stale.flatMap(([, p]) => p.found).sort((a, b) => b.mtime - a.mtime);
    await eachLimit(newest, PARALLEL, async (f) => {
      changed = (await this.#update(f)) || changed;
    });
    return changed;
  }

  #tell(): void {
    const all = [...this.files.values()];
    this.ok = this.#projectRoots.length > 0;
    const count = all.filter((f) => !f.sub).length;
    const broken = all.filter((e) => e.failed || isBroken(e)).length;
    const but = broken ? `. ${broken} ${broken === 1 ? "transcript" : "transcripts"} could not be read` : "";
    this.note = this.ok
      ? `${count} ${count === 1 ? "session" : "sessions"} from the last ${this.days} ${this.days === 1 ? "day" : "days"}${but}`
      : "No Claude Code transcripts found on this computer";
  }

  #project(dir: string, account: Account, folders: Set<string>): Found[] {
    const since = Date.now() - this.days * 24 * HOUR;
    const follow = (path: string) => {
      this.watches.add(path);
      folders.add(path);
    };
    this.watches.add(dir);
    const all = entries(dir);
    const sessions = new Map<string, Found>();
    for (const e of all) {
      if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
      const id = e.name.slice(0, -6);
      const f = found(join(dir, e.name), id, id, false, account);
      if (f) sessions.set(id, f);
    }
    const out: Found[] = [];
    for (const e of all) {
      if (!e.isDirectory()) continue;
      const own = sessions.get(e.name);
      const path = join(dir, e.name);
      const recent = own !== undefined && own.mtime >= since;
      // A new session gets its folder first and its subagents later, so both are watched before they are read.
      if (recent) follow(path);
      const seen: string[] = [];
      const visit = recent ? follow : (d: string) => void seen.push(d);
      const subs = this.#subagents(join(path, "subagents"), e.name, 0, account, visit).filter((f) => f.mtime >= since);
      if (subs.length && !recent) for (const d of [path, ...seen]) follow(d);
      if (subs.length && own && !recent) out.push(own);
      out.push(...subs);
    }
    for (const f of sessions.values()) if (f.mtime >= since) out.push(f);
    return out;
  }

  #subagents(dir: string, sessionId: string, depth: number, account: Account, visit: (dir: string) => void): Found[] {
    visit(dir);
    return entries(dir).flatMap((e) => {
      if (e.isDirectory() && depth < 3) return this.#subagents(join(dir, e.name), sessionId, depth + 1, account, visit);
      if (!e.isFile() || !/^agent-.+\.jsonl$/.test(e.name)) return [];
      return found(join(dir, e.name), e.name.slice(6, -6), sessionId, true, account) ?? [];
    });
  }

  // Reads the new bytes of one transcript. True when it changed.
  async #update(f: Found): Promise<boolean> {
    let entry = this.files.get(f.path);
    if (entry && (entry.ino !== f.ino || f.size < entry.tail.offset)) entry = undefined;
    if (entry) entry.account = f.account;
    if (entry && entry.size === f.size && entry.mtime === f.mtime) return false;
    entry ??= { ...f, size: -1, tail: new Tail(f.path), log: new Transcript(f.id, f.sub, this.plansName), meta: null, failed: false };
    this.files.set(f.path, entry);
    const known = entry;
    const { log } = known;
    if (f.sub && !entry.meta) entry.meta = await readMeta(f.path);
    const tail = Date.now() - f.mtime < HOUR ? HOT_TAIL : COLD_TAIL;
    const skipped: Skipped[] = [];
    try {
      if (entry.size !== f.size) {
        await entry.tail.read(tail, (line, offset) => log.line(line, offset), (from, to) => {
          log.skip(to);
          skipped.push({ entry: known, from, to, known: null });
        });
      }
      Object.assign(entry, { mtime: f.mtime, size: f.size, born: f.born, failed: false });
    } catch {
      Object.assign(entry, { size: -1, failed: true });
    }
    for (const s of skipped) this.#recall(s);
    return true;
  }

  // Takes what an earlier start of the board found in a part that was left out. Only the rest is read.
  #recall(s: Skipped): void {
    const { log } = s.entry;
    s.known = this.#gaps.get(s.entry, s.from);
    if (s.known) {
      for (const [at, offset] of s.known.times) if (offset >= s.from && offset < s.to) log.spans.work(at);
      for (const o of s.known.orders) if (o.offset >= s.from && o.offset < s.to) log.order(o);
    }
    if (s.known && s.known.to >= s.to) log.filled(s.to);
    else this.#skipped.push(s);
  }

  // Reads the parts that were left out, one file at a time: the record times, so the timeline has no false pause,
  // and the prompts, so the newest one that names a ticket decides the task.
  async #fill(): Promise<void> {
    if (this.#filling || !this.#skipped.length) return;
    this.#filling = true;
    try {
      await sleep(FILL_AFTER, undefined, { ref: false });
      let saved = Date.now();
      for (let s = this.#skipped.shift(); s; s = this.#skipped.shift()) {
        const { entry: { log, path, ino, born, size, mtime }, known, to } = s;
        const from = known?.to ?? s.from;
        const orders: Named[] = [];
        const late = (line: string, offset: number) => {
          const o = log.late(line, offset);
          if (o) orders.push(o);
        };
        const all = await times(path, from, to, known?.times.at(-1)?.[0] ?? 0, Date.parse(log.lastAt ?? "") || 0, late).catch(() => null);
        if (!all) continue;
        const few = thin(all);
        for (const { at } of few) log.spans.work(at);
        for (const o of orders) log.order(o);
        log.filled(to);
        if (size >= to) this.#gaps.set({
          path, ino, born, size, mtime, from: known?.from ?? s.from, to,
          times: [...(known?.times ?? []), ...few.map((t): [number, number] => [t.at, t.offset])], orders: [...(known?.orders ?? []), ...orders],
        });
        if (Date.now() - saved > SAVE_EVERY) {
          this.#gaps.save(this.files);
          saved = Date.now();
        }
        this.onChange();
      }
      this.#gaps.save(this.files);
    } finally {
      this.#filling = false;
    }
  }

  // Claude Code writes one small status file per running process. The .key files beside them are never read.
  // A process can end without a file event, so each call checks those that ran. True when something changed.
  async #sessions(): Promise<boolean> {
    let found: (Live & { id: string })[] = [];
    if (this.#sessionsDue) {
      this.#sessionsDue = false;
      const pids = new Set<number>();
      const here = pidSpace();
      for (const { dir } of this.#sessionRoots) {
        for (const e of entries(dir)) {
          if (!e.isFile() || !/^\d+\.json$/.test(e.name)) continue;
          try {
            const s = JSON.parse(readFileSync(join(dir, e.name), "utf8"));
            if (typeof s.sessionId === "string" && typeof s.status === "string") {
              const pid = Number.parseInt(e.name, 10);
              const place = String(s.pidDomain ?? "").match(/pid:\[\d+\]$/)?.[0];
              pids.add(pid);
              const process = { pid, procStart: String(s.procStart ?? ""), startedAt: Number(s.startedAt) || 0 };
              found.push({ id: s.sessionId, status: s.status, at: Number(s.statusUpdatedAt) || 0, process, alive: here && place && place !== here ? null : true });
            }
          } catch {}
        }
      }
      // A session that ends cleanly takes its file away, and /clear gives the same process a new session.
      const known = new Set(found.map((f) => f.id));
      for (const [id, old] of this.live) if (!known.has(id)) found.push({ ...old, id, alive: old.alive && !pids.has(old.process.pid) });
    } else found = [...this.live].map(([id, l]) => ({ ...l, id }));
    const alive = await running(found.filter((f) => f.alive).map((f) => f.process));
    const live = new Map<string, Live>();
    for (const { id, ...f } of found) if (!live.get(id)?.alive) live.set(id, { ...f, alive: f.alive && alive.has(f.process) });
    const changed = JSON.stringify([...live]) !== JSON.stringify([...this.live]);
    this.live = live;
    return changed;
  }
}

function found(path: string, id: string, sessionId: string, sub: boolean, account: Account): Found | null {
  const s = statOf(path);
  return s && { path, account, id, sessionId, sub, mtime: s.mtimeMs, size: s.size, ino: s.ino, born: s.birthtimeMs };
}

function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function pidSpace(): string {
  if (process.platform !== "linux") return "not Linux"; // so a session with a Linux name is elsewhere
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return "";
  }
}

async function readMeta(path: string): Promise<Meta | null> {
  try {
    const m = JSON.parse(await readFile(path.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    return { name: brief(m.description, 80), type: brief(m.agentType, 60), toolUseId: String(m.toolUseId ?? "") };
  } catch {
    return null;
  }
}
