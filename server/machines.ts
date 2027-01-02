import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Options } from "./args.ts";
import type { Board } from "./board.ts";
import { cleanDocs, cleanEntry, cleanFeed, cleanOutput, cleanSteps, cleanTask } from "./clean.ts";
import { newest } from "./feed.ts";
import { merge, type Merged, type Part, type Where } from "./merge.ts";
import { wholeOf, type Here, type Whole } from "./share.ts";
import { ask, bootOf, MAX_HEALTH, Peer, type Item } from "./peer.ts";
import type { Built } from "./snapshot.ts";
import { devices } from "./tailnet.ts";
import type { OutputError, Snapshot } from "./types.ts";

const LOOK = 60_000;
const TIMES = 30_000; // whether a plan of another machine is fresh changes with the clock alone
const PROBE = 4000;
const ANSWER = 6000;
const TRY = 2000; // for a machine that is already silent
const PICTURE = 15_000;
const GATHER = 200;
const RECENT = 120_000;
const MAX_CHECKS = 100; // pull requests that only cloud machines name
const DAY = 24 * 3_600_000;

type Mine = (kind: "activity" | "story", agentIds: string[] | null) => Item[]; // what this computer has
export type Answer = { json: unknown } | { image: Buffer } | { status: number; error: string; code?: OutputError["code"] };

// Joins this computer's board with the boards of other machines, and asks them for what only they have.
export class Machines extends EventEmitter {
  boot: string = randomUUID();
  viewers = 0; // pages, not other boards
  #board: Board;
  #here: Here;
  #o: Options;
  #peers: Peer[] = [];
  #merged: { of: Built; result: Merged } | null = null;
  #hidden = new Set<string>(); // agents of a peer that another machine shows
  #own: { of: Built; whole: Whole } | null = null;
  #timer: NodeJS.Timeout | null = null;
  #askedAt = 0;
  #lookedAt = 0;
  #note = "";

  constructor(board: Board, o: Options) {
    super();
    this.#board = board;
    this.#here = o.here;
    this.#o = o;
    board.on("change", () => this.emit("change"));
    for (const kind of ["activity", "story"]) board.on(kind, (items: Item[]) => this.emit(kind, items));
  }

  start(): void {
    for (const p of this.#o.peers) this.#add(p.name, p.url, false);
    setInterval(() => this.viewers && this.#peers.length && this.#changed(), TIMES).unref();
    if (!this.#o.discover) return;
    void this.#look();
    setInterval(() => (this.#watched() || Date.now() - this.#lookedAt > 5 * LOOK) && void this.#look(), LOOK).unref();
  }

  // A page is open, or was a moment ago.
  seen(): void {
    const idle = !this.#watched();
    this.#askedAt = Date.now();
    if (!idle) return;
    for (const p of this.#peers) p.wake();
    if (this.#o.discover && Date.now() - this.#lookedAt > PROBE) void this.#look();
  }

  #watched = () => this.viewers > 0 || Date.now() - this.#askedAt < RECENT;

  // This computer only, for other boards.
  own(built: Built): Whole {
    if (this.#own?.of !== built) this.#own = { of: built, whole: wholeOf(built, this.#board.plans, this.#here) };
    return this.#own.whole;
  }

  all(built: Built): Snapshot {
    if (!this.#peers.length && !this.#note) return built.snapshot;
    return { ...this.#merge(built).snapshot, sync: built.snapshot.sync }; // each board shows only its own sync
  }

  // What a page asked for and another machine has. Null means that this computer has the answer.
  async answer(built: Built, parts: string[], query: URLSearchParams, limit: number, mine: Mine): Promise<Answer | null> {
    if (!this.#peers.length) return null;
    const [, kind, id = "", more, last] = parts;
    const merged = this.#merge(built);
    const join = (which: "activity" | "story", only: string[] | null) => this.#join(which, only, limit, query.get("before"), mine);
    if ((kind === "activity" || kind === "story") && !id) return { json: await join(kind, null) };
    if (kind === "workstreams") {
      const w = merged.snapshot.workstreams.find((x) => x.id === id);
      if (!w) return null;
      if ((more === "activity" || more === "story") && !last) return { json: await join(more, w.agentIds) };
      if (w.kind === "unplanned") return more === "docs" && !last ? { json: { version: "", docs: [] } } : null;
      const at = merged.plans.get(id);
      const peer = this.#peer(at);
      if (!peer || !at) return null;
      const path = `/api/workstreams/${encodeURIComponent(at.id)}`;
      if (more === "docs" && !last) return this.#ask(peer, `${path}/docs?own=1`, cleanDocs);
      return more === "tasks" && last ? this.#ask(peer, `${path}/tasks/${encodeURIComponent(last)}?own=1`, cleanTask) : null;
    }
    const at = (kind === "agents" ? merged.agents : kind === "shots" ? merged.shots : new Map<string, Where>()).get(id);
    const peer = this.#peer(at);
    if (!peer || !at) return null;
    const near = (shotId: string | null) => shotId && `${peer.name}~${shotId}`;
    if (kind === "shots") return more ? null : this.#picture(peer, `/api/shots/${encodeURIComponent(at.id)}?own=1`);
    const path = `/api/agents/${encodeURIComponent(at.id)}`;
    if (more === "story" && !last) return { json: await join("story", [id]) };
    if (more !== "output") return null;
    if (last) return this.#ask(peer, `${path}/output/${encodeURIComponent(last)}?own=1`, (v) => ((e) => ({ ...e, shotId: near(e.shotId) }))(cleanEntry(v)), true);
    const params = new URLSearchParams({ own: "1" });
    for (const k of ["before", "limit"]) if (query.has(k)) params.set(k, query.get(k) as string);
    return this.#ask(peer, `${path}/output?${params}`, (v) => {
      const page = cleanOutput(v);
      return { ...page, entries: page.entries.map((e) => ({ ...e, shotId: near(e.shotId) })) };
    }, true);
  }

  #peer = (at: Where | undefined) => at && this.#peers.find((p) => p.name === at.machine);

  #merge(built: Built): Merged {
    if (this.#merged?.of === built) return this.#merged.result;
    this.#forget();
    const here = { ...built.snapshot.machines[0], note: this.#note };
    const { github } = this.#board;
    const parts: Part[] = [{ machine: here, whole: { ...this.own(built), shots: built.snapshot.shots } }];
    for (const p of this.#peers) if (p.whole) parts.push({ machine: p.machine, whole: p.whole });
    const result = merge(parts, [here, ...this.#peers.map((p) => p.machine)], (p) => github.get(p));
    if (result.unsure.length) github.want(result.unsure.slice(0, MAX_CHECKS));
    this.#hidden = result.hidden;
    this.#merged = { of: built, result };
    return result;
  }

  // A machine that was found by itself leaves the board when it was silent for as long as agents are shown.
  #forget(): void {
    const old = Date.now() - this.#o.days * DAY;
    for (const p of this.#peers) p.gone = p.found && !p.listed && !p.ok && p.heard < old;
    this.#peers = this.#peers.filter((p) => !p.gone);
  }

  #changed = () => {
    this.#merged = null;
    this.#timer ??= setTimeout(() => {
      this.#timer = null;
      this.emit("change");
    }, GATHER);
  };

  #near = (p: Peer, items: Item[]): Item[] =>
    items.map((x) => ({ ...x, ...("text" in x && { id: `${p.name}~${x.id}` }), agentId: `${p.name}~${x.agentId}`, shotId: x.shotId && `${p.name}~${x.shotId}` })).filter((x) => !this.#hidden.has(x.agentId));

  // A machine that does not answer in time gives the items that it already sent.
  async #join(kind: "activity" | "story", only: string[] | null, limit: number, before: string | null, mine: Mine): Promise<Item[]> {
    const wanted = only && new Set(only);
    const lists = await Promise.all(this.#peers.map(async (p) => {
      const ids = only?.filter((id) => id.startsWith(`${p.name}~`)).map((id) => id.slice(p.name.length + 1)).slice(-200);
      if (ids && !ids.length) return [];
      let items = p[kind];
      if (p.ok && (before || ids)) {
        const params = new URLSearchParams({ own: "1", limit: String(limit), ...(before && { before }), ...(ids && { agents: ids.join(",") }) });
        const got = await this.#ask(p, `/api/${kind}?${params}`, kind === "story" ? cleanSteps : cleanFeed);
        if ("json" in got) items = got.json as Item[];
      }
      return this.#near(p, items).filter((x) => (!before || x.at < before) && (!wanted || wanted.has(x.agentId)));
    }));
    return newest([mine(kind, only), ...lists].flat(), limit);
  }

  async #ask(p: Peer, path: string, clean: (value: unknown) => unknown, coded = false): Promise<Answer> {
    const got = await p.get(path, p.ok ? ANSWER : TRY).catch(() => null);
    if (!got) return this.#away(p, coded);
    try {
      const value = JSON.parse(got.body.toString());
      if (got.status === 200) return { json: clean(value) };
      if (![400, 404, 410, 422, 500].includes(got.status) || typeof value?.error !== "string") return this.#away(p, coded);
      const code = coded ? (value.code === "deleted" ? "deleted" : "unreadable") : undefined;
      return { status: got.status, error: value.error.slice(0, 300), code };
    } catch {
      return { status: 502, error: `${p.name} sent an answer that is not valid.`, ...(coded && { code: "unreadable" as const }) };
    }
  }

  async #picture(p: Peer, path: string): Promise<Answer> {
    const got = await p.get(path, p.ok ? PICTURE : TRY).catch(() => null);
    if (!got) return this.#away(p, false);
    return got.status === 200 ? { image: got.body } : { status: 404, error: "Not found" };
  }

  #away(p: Peer, coded: boolean): Answer {
    const over = p.machine.kind === "cloud" && !p.ok;
    const code = coded ? (over ? ("ended" as const) : ("away" as const)) : undefined;
    const error = over
      ? `The cloud session on ${p.name} is paused or over. Its page on claude.ai has the whole session.`
      : `${p.name} does not answer. Last heard ${ago(p.heard)}.`;
    return { status: 503, error, code };
  }

  #add(name: string, base: string, found: boolean, cloud = false): void {
    const taken = (n: string) => n === this.#here.name || this.#peers.some((p) => p.name === n);
    let own = name;
    for (let i = 2; taken(own); i++) own = `${name}-${i}`;
    const peer = new Peer(own, base, found, this.#o.quiet * 1000, {
      change: this.#changed, watched: this.#watched, news: (p, kind, items) => ((near) => near.length && this.emit(kind, near))(this.#near(p, items)),
      twin: (p) => p.boot === this.boot || this.#peers.some((x, i) => x !== p && x.boot === p.boot && (x.ok || i < this.#peers.indexOf(p))),
    });
    peer.cloud = cloud;
    this.#peers.push(peer);
    this.#changed();
  }

  async #look(): Promise<void> {
    this.#lookedAt = Date.now();
    const list = await devices();
    const note = list ? "" : "Tailscale does not answer, so other machines cannot be found";
    if (note !== this.#note) this.#changed();
    this.#note = note;
    if (!list) return;
    const bases = (host: string) => [`https://${host}`, `http://${host}`];
    for (const p of this.#peers) {
      if (!p.found) continue;
      const device = list.find((d) => bases(d.host).includes(p.base));
      const listed = !!device;
      const back = listed && !p.listed;
      p.listed = listed;
      if (device && device.cloud !== p.cloud) {
        p.cloud = device.cloud;
        this.#changed();
      }
      if (back || !listed) p.wake();
    }
    await Promise.all(list.map(async ({ name, host, cloud }) => {
      if (this.#peers.some((p) => bases(host).includes(p.base))) return;
      for (const base of bases(host)) {
        const boot = await probe(base);
        if (!boot) continue;
        const known = boot === this.boot || this.#peers.some((p) => p.boot === boot || bases(host).includes(p.base));
        if (!known) this.#add(name, base, true, cloud);
        return;
      }
    }));
  }
}

async function probe(base: string): Promise<string | null> {
  try {
    const { status, body } = await ask(`${base}/api/health`, PROBE, MAX_HEALTH);
    return status === 200 ? bootOf(body) : null;
  } catch {
    return null;
  }
}

function ago(at: number): string {
  if (!at) return "never";
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}
