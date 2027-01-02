import { isFinished, isOpen, isRunning, isStopped, laneIdOf, type Edge, type Lane, type TaskView } from "../data/model.ts";
import { quietOf } from "./plan-steps.ts";

/* A large plan in pages: one page for each stage, and more for a stage that is too long. No React here */
export type PlanPage = { key: string; plan: string | null; name: string; tasks: TaskView[]; done: number; state: "you" | "running" | "stopped" | "open" | "done" };
export type Beyond = Map<string, { before: TaskView[]; after: TaskView[] }>; // for a task: the ones it is linked to on other pages

export const WHOLE = "all"; // the key of the view with all tasks
const SMALL = 20; // a plan with at most this many tasks stays one view
const NO_FOLD = 12; // a page with at most this many tasks shows each finished one
const LEAST = 10, MOST = 28, A_PART = 3; // tasks on a part of a long stage, and what one more part costs in cut links
const byNumber = new Intl.Collator("en", { numeric: true }).compare;

// Cuts a long stage where the fewest links lead from one part to the next. The tasks stay in the order of their numbers.
export function partsOf(tasks: TaskView[], edges: Edge[]): TaskView[][] {
  const list = [...tasks].sort((a, b) => byNumber(a.nn, b.nn)), n = list.length;
  if (n <= MOST) return [list];
  const at = new Map(list.map((t, i) => [t.key, i])), cuts = new Array<number>(n + 1).fill(0);
  for (const e of edges) {
    const a = at.get(e.from), b = at.get(e.to);
    if (a !== undefined && b !== undefined) for (let i = Math.min(a, b) + 1; i <= Math.max(a, b); i++) cuts[i]!++;
  }
  const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
  for (let end = 1; end <= n; end++) {
    best[end] = { cost: Infinity, from: 0 };
    for (let from = Math.max(0, end - MOST); from <= end - LEAST; from++) {
      const cost = best[from]!.cost + A_PART + (from ? cuts[from]! : 0) + ((end - from) / MOST) ** 2 / 10; // the last bit prefers equal parts
      if (cost < best[end]!.cost) best[end] = { cost, from };
    }
  }
  const parts: TaskView[][] = [];
  for (let end = n; end > 0; end = best[end]!.from) parts.unshift(list.slice(best[end]!.from, end));
  return parts;
}

const stateOf = (tasks: TaskView[]): PlanPage["state"] => (tasks.some((t) => t.look === "you") ? "you" : tasks.some(isRunning) ? "running" : tasks.some(isOpen) ? "open" : tasks.some(isStopped) ? "stopped" : tasks.every(isFinished) ? "done" : "open");
const range = (tasks: TaskView[]) => `Tasks ${tasks[0]!.nn} to ${tasks.at(-1)!.nn}`;

// The pages of a plan, or none when it is short. `was` are the pages the reader has now: each task keeps its page,
// and a new one goes to the last part of its stage, so new data never deals the cards again.
export function pagesOf(lane: Lane, was: PlanPage[] = []): PlanPage[] {
  if (lane.tasks.length <= SMALL && !was.length) return [];
  if (lane.plans.length) return pagesOfPlans(lane, was);
  const stages = [...Map.groupBy(lane.tasks, (t) => t.stage)].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity)), names = new Map(lane.stages.map((s) => [s.n, s.name])), had = new Map(was.flatMap((p) => p.tasks.map((t) => [t.key, p.key] as const)));
  const pages = stages.flatMap(([stage, tasks]) => {
    const first = stage === null ? "none" : String(stage), keys = was.map((p) => p.key).filter((k) => k === first || k.startsWith(`${first}.`));
    const home = (t: TaskView) => { const key = had.get(t.key); return key && keys.includes(key) ? key : keys.at(-1)!; };
    const parts = keys.length ? [...Map.groupBy([...tasks].sort((a, b) => byNumber(a.nn, b.nn)), home)] : partsOf(tasks, lane.edges).map((list, i) => [i ? `${first}.${i + 1}` : first, list] as const);
    const name = stage === null ? "No stage" : names.get(stage) || `Stage ${stage}`;
    return parts.sort(([a], [b]) => byNumber(a, b)).map(([key, list], i): PlanPage => ({
      key, plan: null, name: parts.length < 2 ? name : stages.length < 2 && stage === null ? range(list) : `${name}, part ${i + 1} of ${parts.length}`,
      tasks: list, done: list.filter(isFinished).length, state: stateOf(list),
    }));
  });
  return pages.length > 1 ? pages : [];
}

// Each plan of a workstream has pages of its own, and a short one is a single page.
function pagesOfPlans(lane: Lane, was: PlanPage[]): PlanPage[] {
  const pages = lane.plans.flatMap((plan): PlanPage[] => {
    const tasks = lane.tasks.filter((t) => laneIdOf(t.id) === plan.id), whole = `${plan.id}/${WHOLE}`, had = was.filter((p) => p.key !== whole && p.key.startsWith(`${plan.id}/`)).map((p) => ({ ...p, key: p.key.slice(plan.id.length + 1) }));
    if (!tasks.length) return [];
    const own = pagesOf({ ...plan, tasks, edges: lane.edges }, had);
    return own.length ? own.map((p) => ({ ...p, key: `${plan.id}/${p.key}`, plan: plan.title })) : [{ key: whole, plan: null, name: plan.title, tasks, done: tasks.filter(isFinished).length, state: stateOf(tasks) }];
  });
  return pages.length > 1 ? pages : [];
}

export const pageWith = (pages: PlanPage[], taskId: string | null) => pages.find((p) => p.tasks.some((t) => t.id === taskId))?.key ?? null;
// Where a plan opens: what needs the person, then what runs, then what stopped, then what is not finished.
export const openingPage = (pages: PlanPage[]) => (["you", "running", "stopped", "open"] as const).reduce<PlanPage | undefined>((found, s) => found ?? pages.find((p) => p.state === s), undefined)?.key ?? pages[0]?.key ?? null;

export type Here = { asked: string | null; task: string | null; key: string | null }; // the address, the open task and the page shown
// The page to show. The reader's page stays until the address names another one, or a task opens that is not on it.
export function pageNow(pages: PlanPage[], now: Omit<Here, "key">, last: Here | null): { key: string; moved: boolean } {
  const there = (key: string | null | undefined) => (key && (key === WHOLE || pages.some((p) => p.key === key)) ? key : null);
  const key = there(now.asked) ?? there(last?.key), home = pageWith(pages, now.task);
  const opened = home && now.task !== last?.task && (last ? !now.asked || now.asked === last.asked : !key);
  if (opened && key !== WHOLE && key !== home) return { key: home, moved: !!last };
  return { key: key ?? openingPage(pages) ?? WHOLE, moved: false };
}

// The links that leave a page, by the task on the page.
export function beyondOf(tasks: TaskView[], all: TaskView[], edges: Edge[]): Beyond {
  const here = new Set(tasks.map((t) => t.key)), byKey = new Map(all.map((t) => [t.key, t])), out: Beyond = new Map();
  const add = (key: string, side: "before" | "after", other: string) => {
    if (!out.has(key)) out.set(key, { before: [], after: [] });
    out.get(key)![side].push(byKey.get(other)!);
  };
  for (const e of edges) {
    if (here.has(e.to) && !here.has(e.from)) add(e.to, "before", e.from);
    if (here.has(e.from) && !here.has(e.to)) add(e.from, "after", e.to);
  }
  return out;
}

// One page as a plan of its own. A short or finished page shows all its cards, because nothing needs the room.
export function pagePlan(lane: Lane, page: PlanPage): { lane: Lane; beyond: Beyond; quiet: Set<string> } {
  const here = new Set(page.tasks.map((t) => t.key));
  return {
    lane: { ...lane, tasks: page.tasks, edges: lane.edges.filter((e) => here.has(e.from) && here.has(e.to)) },
    beyond: beyondOf(page.tasks, lane.tasks, lane.edges),
    quiet: page.state === "done" || page.tasks.length <= NO_FOLD ? new Set() : quietOf(lane.tasks, lane.edges),
  };
}
