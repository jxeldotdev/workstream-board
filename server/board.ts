import { EventEmitter } from "node:events";
import { basename } from "node:path";
import { Changes } from "./changes.ts";
import { Claude } from "./transcripts.ts";
import { News } from "./feed.ts";
import { GitHub } from "./github.ts";
import { Names } from "./names.ts";
import type { Options } from "./args.ts";
import type { Here } from "./share.ts";
import { Plans } from "./plans.ts";
import { keep } from "./same.ts";
import { build, type Built } from "./snapshot.ts";
import { StoryNews } from "./story.ts";
import { Summaries } from "./summary.ts";
import type { Pictures } from "./sync/pictures.ts";
import type { SyncStatus } from "./sync/types.ts";
import { Tmux } from "./tmux.ts";
import type { Stale, TaskState } from "./types.ts";

const DEBOUNCE = 250;
const LONGEST = 1500;
const SHARE = 25; // a refresh takes at most one part in this many of the time
const POLL = 5000; // tmux, processes that ended, and STATE.md files behind a link
const FRESH = 2000;
const RECENT = 10_000; // how long one request counts as somebody who looks
const TIMES = 30_000; // spans and the status "stale" change with the clock alone
// Finds what no file event told. Without all the watchers that it wants, the board looks more often.
const CHECK = (Number(process.env.WORKSTREAM_BOARD_CHECK_SECONDS) || 300) * 1000;
const CHECK_BLIND = Math.min(CHECK, 30_000);

// Keeps one snapshot current. File events say what to read again. With nobody connected it reads only the plans, to know when a task changed.
export class Board extends EventEmitter {
  plans: Plans;
  claude: Claude;
  tmux = new Tmux();
  github: GitHub;
  changes: Changes;
  here: Here;
  summaries: Summaries;
  names: Names;
  #news = new News();
  #storyNews = new StoryNews();
  built: Built | null = null;
  stale: Stale | null = null; // set while the board cannot read its sources
  #readSync: () => SyncStatus | null = () => null;
  #readPictures: () => Pictures | null = () => null;
  #viewers = 0;
  #askedAt = 0;
  #unread = true; // a file event came since the last scan
  #due = true; // something else that the snapshot shows has changed, such as an answer from GitHub
  #builtAt = 0;
  #polledAt = 0;
  #checkedAt = 0;
  #plansCheckedAt = 0;
  #running: Promise<Built> | null = null;
  #looking: Promise<void> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #cost = 0;

  constructor(o: Options) {
    super();
    this.here = o.here;
    const event = () => ((this.#unread = true), this.#schedule());
    const changed = () => ((this.#due = true), this.#schedule());
    this.plans = new Plans(o.plans, event);
    this.claude = new Claude(o.claude, o.days, basename(o.plans), o.state, event, changed);
    this.changes = new Changes(o.state, o.plans);
    const seconds = Number(process.env.WORKSTREAM_BOARD_SUMMARY_SECONDS) || 60;
    this.summaries = new Summaries(o.summaries, o.state, changed, { daily: o.summaryLimit, seconds });
    this.names = new Names(o.state);
    this.claude.ignore = this.summaries.folder;
    this.github = new GitHub(o.state, () => this.#viewers > 0 || Date.now() - this.#askedAt < RECENT, changed);
  }

  // How many pages and other boards are connected. The first one brings the board up to date.
  get viewers(): number {
    return this.#viewers;
  }

  set viewers(n: number) {
    const first = !this.#viewers && n > 0;
    this.#viewers = n;
    if (first) this.#schedule();
  }

  // Null in local mode.
  get syncStatus(): SyncStatus | null {
    return this.#readSync();
  }

  // The pictures of other computers. Null in local mode and when pictures are left out.
  get farPictures(): Pictures | null {
    return this.#readPictures();
  }

  // Takes what gives the status of the sync, and its pictures. Call the result after each change, so that the board builds a new snapshot.
  followSync(read: () => SyncStatus, pictures: () => Pictures | null = () => null): () => void {
    this.#readSync = read;
    this.#readPictures = pictures;
    return () => ((this.#due = true), this.#schedule());
  }

  start(): void {
    this.github.probe();
    this.refresh().catch(report);
    setInterval(() => (this.#viewers ? this.refresh() : this.#look()).catch(report), POLL).unref();
  }

  // With nobody connected: the plans only.
  async #look(): Promise<void> {
    if (this.#running || this.#looking) return;
    this.#looking = this.#readPlans().then((changed) => void (changed && (this.#due = true)));
    try {
      await this.#looking;
    } finally {
      this.#looking = null;
    }
  }

  async #readPlans(): Promise<boolean> {
    if (Date.now() - this.#plansCheckedAt >= (this.plans.watches?.missed ? CHECK_BLIND : CHECK)) {
      this.#plansCheckedAt = Date.now();
      this.plans.recheck();
    }
    try {
      const changed = await this.plans.scan();
      this.#note();
      return changed;
    } catch (error) {
      this.#plansCheckedAt = 0; // what this scan did not finish is read again
      throw error;
    }
  }

  #note(): void {
    const states = new Map<string, TaskState>();
    for (const p of this.plans.plans.values()) for (const t of p.state.tickets) states.set(`${p.id}/${t.nn}`, t.state as TaskState);
    this.changes.look(states, Date.now());
  }

  // Reads what changed and builds the snapshot. Calls that overlap share one run.
  async refresh(): Promise<Built> {
    if (this.#running) {
      await this.#running;
      return this.#unread || this.#due ? this.refresh() : (this.built as Built);
    }
    this.#running = this.#run();
    try {
      const built = await this.#running;
      this.stale = null;
      return built;
    } catch (error) {
      this.#due = true;
      this.#checkedAt = 0;
      if (!this.stale) this.emit("stale", (this.stale = { since: this.built?.snapshot.at ?? new Date().toISOString() }));
      throw error;
    } finally {
      this.#running = null;
    }
  }

  // The snapshot for a single request, at most two seconds old, or the last good one when a refresh fails.
  async current(): Promise<Built> {
    this.#askedAt = Date.now();
    const old = !this.#viewers && Date.now() - this.#polledAt > FRESH; // with a page open, the poll keeps it fresh
    return this.built && !this.#unread && !this.#due && !old ? this.built : this.refresh().catch((error) => {
      if (!this.built) throw error;
      return this.built;
    });
  }

  async #run(): Promise<Built> {
    await this.#looking?.catch(() => {});
    const started = performance.now();
    const now = Date.now();
    let due = this.#due || !this.built || this.stale !== null || now - this.#builtAt >= TIMES;
    this.#due = this.#unread = false; // an event from here on counts for the next run
    const poll = now - this.#polledAt >= Math.min(FRESH, POLL);
    if (poll) this.#polledAt = now;
    if (now - this.#checkedAt >= (this.claude.watches.missed ? CHECK_BLIND : CHECK)) {
      this.#checkedAt = now;
      this.claude.recheck();
    }
    const changed = await Promise.all([this.#readPlans(), this.claude.scan(), poll && this.tmux.scan()]);
    due ||= changed.some(Boolean);
    if (due) this.#build(started);
    const built = this.built as Built;
    this.github.want(built.snapshot.workstreams.flatMap((w) => w.prs));
    this.summarise();
    return built;
  }

  #build(started: number): void {
    const old = this.built?.snapshot;
    const built = build(this, Date.now());
    const { at, ...rest } = built.snapshot;
    const { at: _, ...was } = old ?? { at: "" };
    const now = keep(was, rest);
    const same = Object.is(now, was);
    built.snapshot = { at, ...now };
    this.built = built;
    this.#builtAt = Date.now();
    if (!same || this.stale) this.emit("change");
    const news = this.#news.take(built);
    if (news.length) this.emit("activity", news);
    const steps = this.#storyNews.take(built);
    if (steps.length) this.emit("story", steps);
    this.#cost = performance.now() - started; // with the sending
  }

  // Only while somebody watches, so an open server alone costs nothing.
  summarise(): void {
    if (this.viewers && this.built) this.summaries.look(this.built, this.built.files, this.claude.logins);
  }

  // Waits longer when a refresh is slow, so refreshing takes only a small part of the time.
  #schedule(): void {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      (this.#viewers ? this.refresh() : this.#look()).catch(report);
    }, Math.min(LONGEST, Math.max(DEBOUNCE, this.#cost * SHARE)));
  }
}

function report(error: unknown): void {
  console.error(`Workstream board: refresh failed: ${error instanceof Error ? error.message : "unknown error"}`);
}
