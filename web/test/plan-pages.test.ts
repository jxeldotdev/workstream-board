import { expect, test } from "vitest";
import type { Task } from "../../server/types.ts";
import { beyondOf, openingPage, pageNow, pagePlan, pagesOf, partsOf, WHOLE } from "../src/map/plan-pages.ts";
import { planOf } from "../src/map/plan-steps.ts";
import { newAddress } from "../src/old-address.ts";
import { agent, lane, nns, task } from "./make.ts";

const many = (from: number, to: number, stage: number | null, state: Task["state"] = "done", more: Partial<Task> = {}) => Array.from({ length: to - from + 1 }, (_, i) => task(String(from + i).padStart(2, "0"), state, { stage, ...more }));
const stages = [{ n: 1, name: "Engine", state: "", links: [] }, { n: 2, name: "Emails", state: "", links: [] }];
const plan = (tasks: Task[], ...more: [Parameters<typeof lane>[1]?, Parameters<typeof lane>[2]?]) => lane(tasks, { stages, ...more[0] }, more[1]);
const keys = (tasks: Task[]) => pagesOf(plan(tasks)).map((p) => `${p.key} ${p.name} ${p.done}/${p.tasks.length}`);

test("a large plan has one page for each stage, and a small one has none", () => {
  expect(keys([...many(1, 10, 1), ...many(11, 20, 2)])).toEqual([]);
  expect(keys([...many(1, 10, 1), ...many(11, 22, 2, "ready")])).toEqual(["1 Engine 10/10", "2 Emails 0/12"]);
});

test("tasks with no stage come last, and a stage that the plan does not name keeps its number", () => {
  expect(keys([...many(1, 3, null), ...many(4, 20, 1), ...many(21, 22, 7)])).toEqual(["1 Engine 17/17", "7 Stage 7 2/2", "none No stage 3/3"]);
});

test("a stage that is too long has parts, and a long plan with no stages is cut by its numbers", () => {
  expect(keys([...many(1, 40, 1), ...many(41, 42, 2)])).toEqual(["1 Engine, part 1 of 2 20/20", "1.2 Engine, part 2 of 2 20/20", "2 Emails 2/2"]);
  const cut = pagesOf(plan(many(1, 40, null)));
  expect(cut.map((p) => p.key)).toEqual(["none", "none.2"]);
  expect(cut[0]!.name).toBe(`Tasks 01 to ${cut[0]!.tasks.at(-1)!.nn}`);
  expect(pagesOf(plan(many(1, 25, null)))).toEqual([]); // one page is no pager
});

test("a long stage is cut where few links lead from one part to the next", () => {
  const list = many(1, 32, 1).map((t) => (Number(t.nn) > 1 && Number(t.nn) !== 15 ? task(`${t.nn} < ${String(Number(t.nn) - 1).padStart(2, "0")}`, "done", { stage: 1 }) : t)), l = plan(list);
  expect(partsOf(l.tasks, l.edges).map((p) => p.length)).toEqual([14, 18]);
});

test("new data keeps each task on its page, and a new task goes to the last part of its stage", () => {
  const old = pagesOf(plan([...many(1, 40, 1), ...many(41, 42, 2)])), had = old.map((p) => nns(p.tasks));
  const now = pagesOf(plan([...many(1, 40, 1, "building"), ...many(41, 42, 2), task("43", "ready", { stage: 1 })]), old);
  expect(now.map((p) => nns(p.tasks))).toEqual([had[0], `${had[1]} 43`, had[2]]);
  expect(pagesOf(plan([...many(1, 3, 1), ...many(41, 42, 2)]), old).map((p) => p.key)).toEqual(["1", "2"]); // still in pages
});

test("it opens on what needs the person, then on what runs, then on what is not finished", () => {
  const first = (...args: Parameters<typeof plan>) => openingPage(pagesOf(plan(...args))), rest = [...many(1, 15, 1), ...many(16, 25, 2, "ready"), ...many(26, 28, 3, "building")];
  expect(first(rest, { needsYou: [{ text: "Which?", who: "", url: null, agentId: null, taskId: "ws/20", gate: null } as never] })).toBe("2");
  expect(first(rest)).toBe("3");
  expect(first(rest.map((t) => (t.stage === 3 ? { ...t, state: "ready" as const } : t)))).toBe("2");
  expect(first(rest.map((t) => (t.nn === "03" ? { ...t, agentIds: ["a"] } : { ...t, state: "done" as const })), {}, [agent("a", { taskId: "ws/03" })])).toBe("1");
  expect(first(rest.map((t) => ({ ...t, state: "done" as const })))).toBe("1");
});

test("the page stays until the address or an opened task asks for another", () => {
  const pages = pagesOf(plan([...many(1, 15, 1), ...many(16, 25, 2, "building")])), last = { asked: "1", task: null, key: "1" };
  expect(pageNow(pages, { asked: null, task: null }, null).key).toBe("2");
  expect(pageNow(pages, { asked: "1", task: null }, null).key).toBe("1");
  expect(pageNow(pages, { asked: "9", task: null }, null).key).toBe("2");
  expect(pageNow(pages, { asked: null, task: null }, last).key).toBe("1"); // the bare link of the same plan
  expect(pageNow(pages, { asked: null, task: "ws/03" }, null)).toEqual({ key: "1", moved: false }); // a link to a task
  expect(pageNow(pages, { asked: "2", task: "ws/03" }, null).key).toBe("2"); // a reload after the reader turned the page
  expect(pageNow(pages, { asked: "1", task: "ws/16" }, last)).toEqual({ key: "2", moved: true });
  expect(pageNow(pages, { asked: "1", task: "ws/16" }, { ...last, task: "ws/16" }).key).toBe("1"); // open since before
  expect(pageNow(pages, { asked: WHOLE, task: "ws/16" }, { asked: WHOLE, task: null, key: WHOLE }).key).toBe(WHOLE);
  expect(pageNow(pages, { asked: null, task: null }, { asked: null, task: null, key: WHOLE }).key).toBe(WHOLE); // a small plan that grew
});

test("a link to another page is kept with both of its tasks", () => {
  const l = plan([...many(1, 12, 1), task("13 < 02", "building", { stage: 2 }), task("14 < 13", "waiting", { stage: 2 }), ...many(15, 22, 2)]), [one, two] = pagesOf(l);
  expect([...beyondOf(two!.tasks, l.tasks, l.edges)].map(([nn, e]) => [nn, nns(e.before), nns(e.after)])).toEqual([["13", "02", ""]]);
  expect([...pagePlan(l, one!).beyond].map(([nn, e]) => [nn, nns(e.before), nns(e.after)])).toEqual([["02", "", "13"]]);
  const p = pagePlan(l, one!), graph = planOf(p.lane.tasks, p.lane.edges, 636, new Set(), new Set(), p.beyond);
  expect(graph.steps.filter((s) => !s.loose).flatMap((s) => s.lines.flat().map((c) => c.key))).toEqual(["02"]); // it has an order
});

test("the page in an address survives a reload", () => {
  expect(newAddress("/w/shop", "?stage=1.2&full=plan")).toBe(null);
});
