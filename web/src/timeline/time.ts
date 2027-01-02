// Time, rows and marks of the timeline. No drawing here, so all of it can be tested.
import type { Agent, Shot, Span, TaskSpan } from "../../../server/types.ts";
import { isFinished, type Lane, type Look, type TaskView } from "../data/model.ts";
import { clock, doing, LOOK, plural, stopped, subline } from "../data/words.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export type Zoom = "1h" | "6h" | "1d" | "3d";
type Scale = { span: number; tick: number; anchor: number; label: string; words: string };
export const ZOOMS: Record<Zoom, Scale> = {
  "1h": { span: HOUR, tick: 10 * MIN, anchor: 5 * MIN, label: "1 h", words: "hour" },
  "6h": { span: 6 * HOUR, tick: HOUR, anchor: 15 * MIN, label: "6 h", words: "6 hours" },
  "1d": { span: DAY, tick: 3 * HOUR, anchor: HOUR, label: "Day", words: "day" },
  "3d": { span: 3 * DAY, tick: 12 * HOUR, anchor: 3 * HOUR, label: "3 days", words: "3 days" },
};
export const zoomFrom = (q: URLSearchParams): Zoom => (Object.hasOwn(ZOOMS, q.get("zoom") ?? "") ? (q.get("zoom") as Zoom) : "6h");

export type Win = { from: number; to: number };
const offset = (at: number) => new Date(at).getTimezoneOffset() * MIN;

// The window ends on a round time a little after now, so the paper can stay still while the line moves.
export function windowAt(now: number, zoom: Zoom, back = 0): Win {
  const { span, anchor } = ZOOMS[zoom];
  if (back) return { from: now - back - span, to: now - back };
  const off = offset(now), room = Math.max(anchor * 0.15, span * 0.045);
  const to = Math.ceil((now + room - off) / anchor) * anchor + off;
  return { from: to - span - anchor - room, to };
}
export const placeAt = (at: number, w: Win) => ((at - w.from) / (w.to - w.from)) * 100;
export const clamp = (x: number) => Math.max(0, Math.min(100, x));
export const within = (at: number, w: Win) => at >= w.from && at <= w.to;

export type Tick = { at: number; label: string; day: boolean };
const dayName = (at: number) => new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
// Labels are 62px apart or more, whatever the width of the chart.
export function ticksOf(w: Win, zoom: Zoom, px: number): Tick[] {
  let step = ZOOMS[zoom].tick;
  while ((px * step) / (w.to - w.from) < 62 && step < DAY) step *= step === 3 * HOUR ? 4 : 2;
  const off = offset(w.from), out: Tick[] = [];
  for (let at = Math.ceil((w.from - off) / step) * step + off; at < w.to; at += step) {
    const day = clock(at) === "00:00";
    out.push({ at, label: day ? dayName(at) : clock(at), day });
  }
  return out;
}
export const when = (at: number, now: number) => (new Date(at).toDateString() === new Date(now).toDateString() ? clock(at) : `${dayName(at)}, ${clock(at)}`);
export function long(ms: number): string {
  const m = Math.floor(ms / MIN), h = Math.floor(m / 60);
  if (m < 1) return "under 1 min";
  if (h < 1) return `${m} min`;
  return h >= 10 || m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}

/* Bars. `to` is null for a bar that still grows. */
type Run = { from: number; to: number | null; who: string[] };
export type Bar = { from: number; to: number | null; kind: "work" | "idle" | "waits" | "waited" | "block" | "review" | "unread"; tip: string[] };
export type Mark = { at: number; look: Look | "tick"; tip: string[] };
export type Drawn = { bars: Bar[]; marks: Mark[]; live: boolean; first: number | null; last: number | null };
const ms = (iso: string) => Date.parse(iso);
type Named = Span & { who: string };

// Joins runs that touch or lie closer than `gap`.
export function joined(spans: Named[], now: number, gap = 0): Run[] {
  const out: Run[] = [];
  for (const s of [...spans].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = out.at(-1), from = ms(s.from), to = s.to ? ms(s.to) : null;
    if (!last || from > (last.to ?? now) + gap) { out.push({ from, to, who: [s.who] }); continue; }
    last.to = last.to === null || to === null ? null : Math.max(last.to, to);
    if (!last.who.includes(s.who)) last.who.push(s.who);
  }
  return out;
}
export const workedMs = (spans: Span[], now: number) =>
  joined(spans.filter((s) => s.kind === "working").map((s) => ({ ...s, who: "" })), now).reduce((n, r) => n + Math.max(0, (r.to ?? now) - r.from), 0);

const stretch = (from: number, to: number | null, now: number) => `${when(from, now)} to ${to ? when(to, now) : "now"}, ${long((to ?? now) - from)}`;

function spanBars(spans: Named[], now: number, gap: number): Bar[] {
  if (!spans.length) return [];
  const work = joined(spans.filter((s) => s.kind === "working"), now, gap), waits = spans.filter((s) => s.kind === "waiting");
  const ends = spans.map((s) => (s.to ? ms(s.to) : null)), first = Math.min(...spans.map((s) => ms(s.from)));
  return [
    { from: first, to: ends.includes(null) ? null : Math.max(...(ends as number[])), kind: "idle", tip: ["Not at work"] },
    ...work.map((r): Bar => ({ from: r.from, to: r.to, kind: "work", tip: [r.who.join(", "), stretch(r.from, r.to, now)] })),
    ...waits.map((s): Bar => {
      const from = ms(s.from), to = s.to ? ms(s.to) : null;
      return { from, to, kind: to ? "waited" : "waits", tip: [`${s.who} ${to ? "waited" : "waits"} on you`, stretch(from, to, now)] };
    }),
  ];
}
function drawn(bars: Bar[], marks: Mark[], live: boolean, now: number): Drawn {
  const starts = [...bars.map((b) => b.from), ...marks.map((m) => m.at)], ends = [...bars.map((b) => b.to ?? now), ...marks.map((m) => m.at)];
  return { bars, marks, live, first: starts.length ? Math.min(...starts) : null, last: ends.length ? Math.max(...ends) : null };
}
// Nothing is known after the last news from a machine that is away, so its open spans stop there.
export type Away = ReadonlySet<string>;
const cutOff = (a: Agent | undefined, away: Away) => (a && a.status !== "done" && away.has(a.machine) ? a.lastAt : null);
export function known<S extends Span>(spans: S[], who: (s: S) => Agent | undefined, away: Away): S[] {
  if (!away.size) return spans;
  return spans.map((s) => { const last = s.to ? null : cutOff(who(s), away); return last ? { ...s, to: last > s.from ? last : s.from } : s; });
}
// Parts that nobody could read: the skipped middle of a long transcript, and the time since a machine went away.
function gaps(agents: Agent[], away: Away, now: number): Bar[] {
  return agents.flatMap((a): Bar[] => {
    const last = cutOff(a, away), out: Bar[] = [];
    if (a.unread) out.push({ from: ms(a.unread.from), to: ms(a.unread.to), kind: "unread", tip: [`Not read, ${a.name}`, stretch(ms(a.unread.from), ms(a.unread.to), now), "The transcript is too long to read all of it."] });
    if (last) out.push({ from: ms(last), to: null, kind: "unread", tip: [`Not known since ${when(ms(last), now)}`, `${a.machine} stopped sending.`] });
    return out;
  });
}
const NONE: Away = new Set();
export function agentDrawn(a: Agent, now: number, gap = 0, away = NONE): Drawn {
  const spans = known(a.spans, () => a, away).map((s) => ({ ...s, who: a.name }));
  const [idle, ...rest] = spanBars(spans, now, gap);
  return drawn([...(idle ? [idle] : []), ...gaps([a], away, now), ...rest], [], a.status === "working", now);
}

// All that is known about the times of a task. A task with no known time gets no bar at all.
export function taskDrawn(t: TaskView, now: number, gap = 0, away = NONE): Drawn {
  const by = new Map([...t.agents, ...t.before].map((a) => [a.id, a])), bars: Bar[] = [], marks: Mark[] = [];
  const add = (from: number, to: number | null, kind: Bar["kind"], ...tip: string[]) => void bars.push({ from, to, kind, tip: [...tip, stretch(from, to, now)] });
  const mark = (at: number, look: Mark["look"], title: string) => void marks.push({ at, look, tip: [title, when(at, now)] });
  const asked = t.asks.flatMap((a) => (a.since ? [ms(a.since)] : [])).sort((a, b) => a - b)[0];
  const opened = t.prs.some((p) => p.createdAt), merged = t.prs.some((p) => p.mergedAt);

  for (const p of t.prs) {
    if (!p.createdAt) continue;
    const from = ms(p.createdAt), end = p.mergedAt ?? (p.state === "closed" ? p.updatedAt : null);
    if (p.state !== "draft") add(from, end ? ms(end) : null, "review", `#${p.number} in review`);
    mark(from, "review", `#${p.number} opened`);
    if (p.mergedAt) mark(ms(p.mergedAt), "main", `#${p.number} merged`);
  }
  t.changes.forEach((c, i) => {
    const from = ms(c.at), next = t.changes[i + 1], end = next ? ms(next.at) : null;
    if (c.state === "blocked") return add(from, end ?? (asked && asked > from ? asked : null), "block", !next && t.blockedBy.length ? `Blocked by ${t.blockedBy.join(", ")}` : "Blocked");
    if (c.state === "review" && !opened) add(from, end, "review", "In review");
    else if (isFinished(c)) { if (!merged) mark(from, c.state, LOOK[c.state]); }
    else mark(from, "tick", `Changed to ${c.state === "building" ? "building" : LOOK[c.state].toLowerCase()}`);
  });
  if (asked) add(asked, null, "waits", "Waits on you", t.asks[0]!.text);
  const spans = known(t.spans, (s: TaskSpan) => by.get(s.agentId), away).map((s) => ({ ...s, who: by.get(s.agentId)?.name ?? "An agent" }));
  // An idle hairline must not run over a part that is not known, so that part comes after it.
  const [idle, ...rest] = spanBars(spans, now, gap);
  bars.push(...(idle ? [idle] : []), ...gaps(t.agents, away, now), ...rest);
  return drawn(bars, marks, t.agents.some((a) => a.status === "working"), now);
}

// What stands in the chart when no bar can: never a made up bar.
export function noBar(t: { look: Look; state: Look } | null, d: Drawn, w: Win, now: number): string | null {
  if (d.last !== null && d.last < w.from) return `Before, ${when(d.last, now)}`;
  if (d.first !== null && d.first > w.to) return `After, ${when(d.first, now)}`;
  if (d.first !== null) return null;
  if (!t) return "Time not known";
  return isFinished(t) || STUCK[t.look] !== undefined ? "Time not known" : "Not started";
}

/* Rows */
const STUCK: Partial<Record<Look, number>> = { you: 0, building: 1, stopped: 2, unknown: 3, review: 4, blocked: 5 };
const lastWork = (t: TaskView) => Math.max(0, ...t.spans.map((s) => (s.to ? ms(s.to) : Infinity)));
const inWindow = (spans: Span[], w: Win) => spans.some((s) => ms(s.from) < w.to && (!s.to || ms(s.to) > w.from));
export type Rows = { tasks: TaskView[]; rest: TaskView[]; own: Agent[]; ownRest: Agent[] };

// What needs a look, then what worked in this window. The rest folds into one line.
export function rowsOf(tasks: TaskView[], own: Agent[], w: Win): Rows {
  const ended = (t: TaskView) => t.changes.some((c) => isFinished(c) && within(ms(c.at), w)) || t.prs.some((p) => p.mergedAt && within(ms(p.mergedAt), w));
  const shows = (t: TaskView) => STUCK[t.look] !== undefined || inWindow(t.spans, w) || ended(t);
  const active = (a: Agent) => a.status === "working" || a.status === "waiting" || inWindow(a.spans, w);
  return {
    tasks: tasks.filter(shows).sort((a, b) => (STUCK[a.look] ?? 9) - (STUCK[b.look] ?? 9) || (lastWork(b) - lastWork(a) || 0) || a.nn.localeCompare(b.nn, "en", { numeric: true })),
    rest: tasks.filter((t) => !shows(t)), own: own.filter(active), ownRest: own.filter((a) => !active(a)),
  };
}
export function restWords({ rest, ownRest }: Rows): string {
  const n = (f: (t: TaskView) => boolean) => rest.filter(f).length;
  const timed = (t: TaskView) => t.spans.length > 0 || t.changes.length > 0 || t.prs.some((p) => p.createdAt);
  const old = n((t) => isFinished(t) && timed(t)), gone = n((t) => isFinished(t) && !timed(t));
  const parts: [number, string][] = [[old, "finished at another time"], [gone, "done at an unknown time"], [n((t) => t.look === "ready"), "ready to start"], [n((t) => t.look === "waiting"), "later"]];
  return [...parts.filter(([c]) => c).map(([c, s]) => `${c} ${s}`), ...(ownRest.length ? [plural(ownRest.length, "quiet agent")] : [])].join(", ");
}
export const restName = ({ rest, ownRest }: Rows) => (rest.length ? plural(rest.length, "more task") : plural(ownRest.length, "more agent"));

// The first zoom, wider than this one, that has work in it.
export function zoomWithWork(lanes: Lane[], zoom: Zoom, now: number): Zoom | null {
  const all = Object.keys(ZOOMS) as Zoom[];
  return all.slice(all.indexOf(zoom) + 1).find((z) => lanes.some((l) => l.agents.some((a) => inWindow(a.spans, windowAt(now, z))) || l.tasks.some((t) => inWindow(t.spans, windowAt(now, z))))) ?? null;
}

/* Words: what a row says about itself, in plain English. Never a command or a file name. */
export const byNews = (a: Agent, b: Agent) => +(b.status === "working") - +(a.status === "working") || (b.lastAt ?? "").localeCompare(a.lastAt ?? "");
export function taskSays(t: TaskView, now: number): string {
  const agents = [...t.agents].sort(byNews), stuck = agents.find(stopped), busy = agents.find((a) => a.status === "working");
  if (t.look === "you" || t.away || (isFinished(t) && !busy)) return subline(t, now);
  if (stuck) return stopped(stuck);
  return busy && (t.look === "building" || isFinished(t)) ? doing(busy, now) : subline(t, now);
}

/* Screenshots. Those that would lie on top of each other share one mark. */
export type ShotMark = { at: number; shots: Shot[] }; // newest first
export function shotMarks(shots: Shot[], w: Win, gap: number): ShotMark[] {
  const out: ShotMark[] = [];
  for (const shot of [...shots].sort((a, b) => b.at.localeCompare(a.at))) {
    const at = ms(shot.at), last = out.at(-1);
    if (!within(at, w)) continue;
    if (last && last.at - at < gap) last.shots.push(shot);
    else out.push({ at, shots: [shot] });
  }
  return out;
}
export function shotsBy(lane: Lane): Map<string, Shot[]> {
  const out = new Map<string, Shot[]>(), add = (key: string, s: Shot) => void (out.get(key)?.push(s) ?? out.set(key, [s]));
  for (const s of lane.shots) {
    if (s.taskId) add(`task:${s.taskId}`, s);
    if (s.agentId) add(`agent:${s.agentId}`, s);
  }
  return out;
}

/* Lines between tasks. `x` is where the bars of a row start and end, `y` is its middle, in pixels. */
export type Row = { start: number; end: number; y: number };
// The line always reaches the bar from its left. If the first task ended later, it steps back first.
export function linkPath(a: Row, b: Row): string {
  const s = b.y > a.y ? 1 : -1, m = b.start - 12;
  const into = `V${b.y - 6 * s}Q${m} ${b.y} ${m + 6} ${b.y}H${b.start - 3}`;
  if (a.end < m - 10) return `M${a.end + 3} ${a.y}H${m - 6}Q${m} ${a.y} ${m} ${a.y + 6 * s}${into}`;
  const g = a.y + 16 * s;
  return `M${a.end - 1} ${a.y + 7 * s}V${g - 5 * s}Q${a.end - 1} ${g} ${a.end - 6} ${g}H${m + 6}Q${m} ${g} ${m} ${g + 6 * s}${into}`;
}

/* The phone: time runs down, one item for each stretch of work. */
const NEAR = 12 * MIN;
export type Item = { key: `task:${string}` | `agent:${string}`; task: TaskView | null; agents: Agent[]; lane: Lane; from: number; to: number | null; kind: Span["kind"] };
export function itemsOf(lane: Lane, { tasks, own }: Rows, w: Win, now: number, away = NONE): Item[] {
  const split = (key: Item["key"], task: TaskView | null, agents: Agent[], spans: Named[]) =>
    (["working", "waiting"] as const).flatMap((kind) => joined(spans.filter((s) => s.kind === kind), now, NEAR).map((r): Item => (
      { key, task, lane, kind, from: r.from, to: r.to, agents: agents.filter((a) => r.who.includes(a.id)) })));
  return [
    ...tasks.flatMap((t) => split(`task:${t.id}`, t, [...t.agents, ...t.before], known(t.spans, (s) => t.agents.find((a) => a.id === s.agentId), away).map((s) => ({ ...s, who: s.agentId })))),
    ...own.flatMap((a) => split(`agent:${a.id}`, null, [a], known(a.spans, () => a, away).map((s) => ({ ...s, who: a.id })))),
  ].filter((i) => (i.to ?? now) > w.from && i.from < w.to).sort((a, b) => (b.to ?? now) - (a.to ?? now) || b.from - a.from);
}
export type Section = { title: string; day: string; items: Item[] };
// Work that ended, under the hour it ended in, or the day when three days show.
export function sectionsOf(items: Item[], zoom: Zoom, now: number): Section[] {
  const out: (Section & { at: number })[] = [];
  for (const i of items) {
    if (i.to === null) continue;
    const d = new Date(i.to);
    zoom === "3d" ? d.setHours(0, 0, 0, 0) : d.setMinutes(zoom === "1h" ? Math.floor(d.getMinutes() / 30) * 30 : 0, 0, 0);
    const at = d.getTime(), last = out.at(-1), today = d.toDateString() === new Date(now).toDateString();
    if (last?.at === at) last.items.push(i);
    else out.push({ at, title: zoom === "3d" ? dayName(at) : clock(at), day: zoom === "3d" || today ? "" : dayName(at), items: [i] });
  }
  return out;
}
export const barHeight = (length: number) => Math.round(Math.min(148, 40 + Math.sqrt(length / MIN) * 7));
