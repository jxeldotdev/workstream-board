import { isFinished, isFolded, laneIdOf, type Edge, type TaskView } from "../data/model.ts";

// The plan as steps from top to bottom. Pure sums: no page, no pixels except the width.
export type Fold = { key: string; tasks: TaskView[]; open: boolean };
export type Item = { key: string; task: TaskView; fold?: undefined } | { key: string; fold: Fold; task?: undefined };
export type Step = { lines: Item[][]; width: number; gap: number; loose: boolean; title?: string }; // title: of the plan that starts here, when several are drawn together
export type Link = { from: string; to: string; partial: boolean; stop: boolean; hot: boolean; back: boolean };
export type Hub = { key: string; from: string[]; to: { key: string; hot: boolean; stop: boolean }[]; after: number }; // after: the step that it stands under
export type Plan = { steps: Step[]; links: Link[]; hubs: Hub[]; at: Map<string, string>; first: string | null }; // at: the card that shows a task

const FOLD_FROM = 3, SMALLEST = 118, SMALLEST_WRAPPED = 128, WIDEST = 270;
const byNumber = new Intl.Collator("en", { numeric: true }).compare;
const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => void (map.get(key)?.push(value) ?? map.set(key, [value]));

// Finished tasks that nothing open waits for directly. The last finished step stays in sight, so you see what the work now stands on.
export function quietOf(tasks: TaskView[], edges: Edge[]): Set<string> {
  const byKey = new Map(tasks.map((t) => [t.key, t])), next = Map.groupBy(edges, (e) => e.from), over = tasks.every(isFinished);
  return new Set(tasks.filter((t) => {
    const after = next.get(t.key) ?? [];
    return isFolded(t) && (after.length ? after.every((e) => isFinished(byKey.get(e.to)!)) : !over);
  }).map((t) => t.key));
}

// Splits the links of a loop off, so the rest always runs from top to bottom.
export function withoutLoops<E extends { from: string; to: string }>(keys: string[], edges: E[]): { down: E[]; back: E[] } {
  const next = Map.groupBy(edges, (e) => e.from), state = new Map<string, "open" | "done">(), back = new Set<E>();
  const walk = (key: string) => {
    state.set(key, "open");
    for (const e of next.get(key) ?? []) {
      const seen = state.get(e.to);
      if (seen === "open") back.add(e);
      else if (!seen) walk(e.to);
    }
    state.set(key, "done");
  };
  for (const k of keys) if (!state.has(k)) walk(k);
  return { down: edges.filter((e) => !back.has(e)), back: [...back] };
}

// The longest way to each key, where a link counts as `cost`. The links have no loop.
function longest(keys: string[], links: { from: string; to: string }[], cost: (from: string) => number): Map<string, number> {
  const before = Map.groupBy(links, (l) => l.to), known = new Map<string, number>();
  const of = (key: string): number => {
    const had = known.get(key);
    if (had !== undefined) return had;
    const n = (before.get(key) ?? []).reduce((most, l) => Math.max(most, of(l.from) + cost(l.from)), 0);
    known.set(key, n);
    return n;
  };
  for (const k of keys) of(k);
  return known;
}

// Quiet tasks with the same number of loud tasks before them share a card. A link never leads out of
// such a group and back into it, so a folded group can never make a loop.
function foldsOf(tasks: TaskView[], down: Edge[], quiet: Set<string>, opened: Set<string>): Fold[] {
  const level = longest(tasks.map((t) => t.key), down, (nn) => (quiet.has(nn) ? 0 : 1));
  return [...Map.groupBy(tasks.filter((t) => quiet.has(t.key)), (t) => level.get(t.key)!).values()]
    .filter((list) => list.length >= FOLD_FROM)
    .map((list) => {
      const sorted = [...list].sort((a, b) => byNumber(a.nn, b.nn));
      return { key: `fold:${sorted[0]!.key}`, tasks: sorted, open: sorted.some((t) => opened.has(t.key)) };
    });
}

// A fold links to all that its tasks link to. What another of those already leads to is left out.
function thin(links: Link[]): Link[] {
  const next = Map.groupBy(links, (l) => l.from), known = new Map<string, Set<string>>();
  const reach = (key: string): Set<string> => {
    const had = known.get(key);
    if (had) return had;
    const all = new Set<string>();
    for (const l of next.get(key) ?? []) for (const k of reach(l.to).add(l.to)) all.add(k);
    known.set(key, all);
    return all;
  };
  return links.filter((l) => !l.from.startsWith("fold:") || !next.get(l.from)!.some((o) => o !== l && reach(o.to).has(l.to)));
}

// When some tasks all wait for the same tasks, the lines meet in one point: 10 and 10 lines in place of 100.
function hubsOf(links: Link[], rank: Map<string, number>): { rest: Link[]; hubs: Hub[] } {
  const full = links.filter((l) => !l.partial && !l.back), groups = new Map<string, string[]>();
  for (const [to, list] of Map.groupBy(full, (l) => l.to)) push(groups, list.map((l) => l.from).sort().join("\n"), to);
  const hubs: Hub[] = [], taken = new Set<string>();
  for (const [names, to] of groups) {
    const from = names.split("\n");
    if (from.length * to.length <= from.length + to.length) continue;
    for (const t of to) taken.add(t);
    const ends = to.map((key) => { const mine = full.filter((l) => l.to === key); return { key, hot: mine.some((l) => l.hot), stop: mine.some((l) => l.stop) }; });
    hubs.push({ key: `hub:${to[0]}`, from, to: ends, after: Math.max(...from.map((f) => rank.get(f)!)) });
  }
  return { rest: links.filter((l) => l.partial || l.back || !taken.has(l.to)), hubs };
}

// Puts each card under the cards it is linked to, so few lines cross.
function untangle(steps: Item[][], links: { from: string; to: string }[]): void {
  const before = Map.groupBy(links, (l) => l.to), after = Map.groupBy(links, (l) => l.from), at = new Map<string, number>();
  const place = (step: Item[]) => step.forEach((c, i) => at.set(c.key, (i + 0.5) / step.length));
  steps.forEach(place);
  for (const up of [false, true, false, true, false]) {
    for (const step of up ? steps.toReversed() : steps) {
      const want = new Map(step.map((c) => {
        const near = up ? (after.get(c.key) ?? []).map((l) => at.get(l.to)!) : (before.get(c.key) ?? []).map((l) => at.get(l.from)!);
        return [c.key, near.length ? near.reduce((a, b) => a + b) / near.length : at.get(c.key)!];
      }));
      step.sort((a, b) => want.get(a.key)! - want.get(b.key)!);
      place(step);
    }
  }
}

// A step with more cards than fit beside each other goes on in the next line, in lines of the same length.
export function wrap(items: Item[], wide: number, loose = false): Step {
  const n = items.length, one = Math.floor((wide + 9) / (SMALLEST + 9)), many = Math.max(1, Math.floor((wide + 20) / (SMALLEST_WRAPPED + 20)));
  const rows = n <= one ? 1 : Math.ceil(n / many), each = Math.ceil(n / rows), gap = rows === 1 && each > 3 ? 9 : 20;
  return { lines: Array.from({ length: rows }, (_, i) => items.slice(i * each, (i + 1) * each)), width: Math.floor(Math.min(WIDEST, (wide - gap * (each - 1)) / each)), gap, loose };
}

// `beyond` has the tasks with a link to another page. They have an order, though no line here shows it.
export function planOf(tasks: TaskView[], edges: Edge[], wide: number, quiet: Set<string>, opened: Set<string>, beyond: { has: (key: string) => boolean } = new Set(), plans: { id: string; title: string }[] = []): Plan {
  const some = plans.map(({ id, title }) => ({ title, tasks: tasks.filter((t) => laneIdOf(t.id) === id) })).filter((p) => p.tasks.length);
  if (some.length > 1) return under(some.map(({ title, tasks: own }) => {
    const mine = new Set(own.map((t) => t.key));
    return { title, plan: planOf(own, edges.filter((e) => mine.has(e.to)), wide, quiet, opened, beyond) };
  }), firstOf(tasks));
  const byKey = new Map(tasks.map((t) => [t.key, t])), loops = withoutLoops([...byKey.keys()], edges);
  const folds = foldsOf(tasks, loops.down, quiet, opened), at = new Map(tasks.map((t) => [t.key, t.key]));
  for (const f of folds) if (!f.open) for (const t of f.tasks) at.set(t.key, f.key);

  const joined = new Map<string, Link>();
  const join = (e: Edge, back: boolean) => {
    const from = at.get(e.from)!, to = at.get(e.to)!, key = `${from}\n${to}`, had = joined.get(key), look = byKey.get(e.to)!.look;
    if (from === to) return;
    joined.set(key, { from, to, back, partial: e.partial && (had?.partial ?? true), stop: e.stop || !!had?.stop, hot: look === "building" || look === "you" });
  };
  for (const e of loops.down) join(e, false);
  for (const e of loops.back) join(e, true);
  const links = thin([...joined.values()]), down = links.filter((l) => !l.back);

  // The card of an open group stays above its tasks. These links only give it that place.
  const order: { from: string; to: string }[] = [...down];
  for (const f of folds.filter((f) => f.open)) {
    const mine = new Set(f.tasks.map((t) => t.key));
    for (const t of f.tasks) if (!down.some((l) => l.to === t.key && mine.has(l.from))) order.push({ from: f.key, to: t.key });
    for (const l of down) if (mine.has(l.to) && !mine.has(l.from)) order.push({ from: l.from, to: f.key });
  }
  const items: Item[] = [...folds.map((fold): Item => ({ key: fold.key, fold })), ...[...byKey.values()].filter((t) => at.get(t.key) === t.key).sort((a, b) => byNumber(a.nn, b.nn)).map((task): Item => ({ key: task.key, task }))];
  const linked = new Set([...order, ...links].flatMap((l) => [l.from, l.to])), rank = longest(items.map((c) => c.key), order, () => 1);
  const ranks: Item[][] = [], loose: Item[] = [];
  for (const c of items) c.fold || linked.has(c.key) || beyond.has(c.key) ? (ranks[rank.get(c.key)!] ??= []).push(c) : loose.push(c);
  untangle(ranks, order);
  const { rest, hubs } = hubsOf(links, rank), steps = ranks.map((r) => wrap(r, wide));
  if (loose.length) steps.push(wrap(loose, wide, ranks.length > 0));
  return { steps, links: rest, hubs, at, first: firstOf(tasks) };
}

// Several plans, one under the other. No line leads from one to the next.
function under(parts: { title: string; plan: Plan }[], first: string | null): Plan {
  const out: Plan = { steps: [], links: [], hubs: [], at: new Map(), first };
  for (const { title, plan } of parts) {
    const above = out.steps.length;
    out.steps.push(...plan.steps.map((s, i) => (i ? s : { ...s, title })));
    out.links.push(...plan.links);
    out.hubs.push(...plan.hubs.map((h) => ({ ...h, after: h.after + above })));
    for (const [task, card] of plan.at) out.at.set(task, card);
  }
  return out;
}

const URGENT = ["you", "building", "stopped", "unknown", "blocked", "review", "ready", "waiting"];
// The task to start at: what waits on you or runs. Null when all is finished.
function firstOf(tasks: TaskView[]): string | null {
  const open = tasks.filter((t) => URGENT.includes(t.look)).sort((a, b) => URGENT.indexOf(a.look) - URGENT.indexOf(b.look) || byNumber(a.nn, b.nn));
  return open[0]?.key ?? null;
}

// "01-08, 11 and 14": the numbers of a fold, short enough for its card.
export function numbersOf(tasks: { nn: string }[]): string {
  const runs: string[][] = [];
  for (const { nn } of tasks) {
    const run = runs.at(-1);
    if (run && Number(nn) === Number(run.at(-1)) + 1) run.push(nn);
    else runs.push([nn]);
  }
  return runs.map((r) => (r.length > 2 ? `${r[0]}-${r.at(-1)}` : r.join(", "))).join(", ");
}
