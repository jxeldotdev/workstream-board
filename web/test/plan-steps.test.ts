import { expect, test } from "vitest";
import type { TaskState } from "../../server/types.ts";
import { numbersOf, planOf, quietOf, withoutLoops, type Plan } from "../src/map/plan-steps.ts";
import { agent, lane, task } from "./make.ts";

const WIDE = 636;
const plan = (lines: [string, TaskState?][], opened: string[] = [], wide = WIDE): Plan => {
  const l = lane(lines.map(([line, state]) => task(line, state)));
  return planOf(l.tasks, l.edges, wide, quietOf(l.tasks, l.edges), new Set(opened));
};
const shown = (p: Plan) => p.steps.map((s) => s.lines.flat().map((c) => c.key).join(" "));
const pad = (n: number) => String(n).padStart(2, "0");
const many = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i + 1));

test("each step stands under the step it waits for", () => {
  expect(shown(plan([["01"], ["02 < 01"], ["03 < 01"], ["04 < 02 03"]]))).toEqual(["01", "02 03", "04"]);
});

test("a finished stretch folds, but the last finished step before open work stays", () => {
  const lines: [string, TaskState][] = [["01", "done"], ["02 < 01", "done"], ["03 < 02", "main"], ["04 < 03", "stage"], ["05 < 04", "building"]];
  const closed = plan(lines);
  expect(shown(closed)).toEqual(["fold:01", "04", "05"]);
  expect(closed.at.get("02")).toBe("fold:01");
  expect(shown(plan(lines, ["01"]))).toEqual(["fold:01", "01", "02", "03", "04", "05"]);
});

test("what runs, waits or is blocked never folds, and two tasks are not a stretch", () => {
  const states: TaskState[] = ["building", "review", "blocked", "ready", "waiting"];
  const p = plan([...states.map((s, i): [string, TaskState] => [pad(i + 1), s]), ["06", "done"], ["07", "done"]]);
  expect(shown(p).join(" ").split(" ").sort()).toEqual(["01", "02", "03", "04", "05", "06", "07"]);
});

test("a finished task with an agent at work does not fold", () => {
  const l = lane([task("01", "done"), task("02", "done"), task("03", "done"), task("04", "done", { agentIds: ["a"] }), task("05", "ready")], {}, [agent("a", { taskId: "ws/04" })]);
  expect([...quietOf(l.tasks, l.edges)]).toEqual(["01", "02", "03"]);
});

test("a finished stretch in the middle of open work folds without a loop", () => {
  const p = plan([["01", "building"], ["02 < 01", "done"], ["03 < 02", "done"], ["04 < 03", "done"], ["05 < 04", "done"], ["06 < 05 01", "waiting"]]);
  expect(shown(p)).toEqual(["01", "fold:02", "05", "06"]);
});

test("a plan that is all finished still shows its last step", () => {
  expect(shown(plan([["01", "done"], ["02 < 01", "done"], ["03 < 02", "done"], ["04 < 03", "done"]]))).toEqual(["fold:01", "04"]);
});

test("a step with many tasks goes on in more lines, all in the same step", () => {
  const p = plan([["01"], ...many(14, (i): [string] => [`${pad(i + 1)} < 01`])]), step = p.steps[1]!;
  expect(p.steps.length).toBe(2);
  expect(step.lines.map((l) => l.length)).toEqual([4, 4, 4, 2]);
  expect(step.width * 4 + step.gap * 3).toBeLessThanOrEqual(WIDE);
  expect(plan([["01"], ...many(5, (i): [string] => [`${pad(i + 1)} < 01`])]).steps[1]!.lines.length).toBe(1);
});

test("a step that waits for the whole step before meets in one point", () => {
  const p = plan(many(60, (i) => { const s = Math.floor((i - 1) / 10); return [s ? `${pad(i)} < ${many(10, (j) => pad((s - 1) * 10 + j)).join(" ")}` : pad(i)]; }));
  expect(p.steps.length).toBe(6);
  expect(p.links).toEqual([]);
  expect(p.hubs.map((h) => [h.from.length, h.to.length, h.after])).toEqual(many(5, (i) => [10, 10, i - 1]));
});

test("a loop, a task that needs itself and a dependency that does not exist still draw", () => {
  const p = plan([["01 < 03"], ["02 < 01"], ["03 < 02"], ["04 < 04 99"]]);
  expect(shown(p)).toEqual(["01", "02", "03", "04"]);
  expect(p.links.filter((l) => l.back).map((l) => `${l.from}>${l.to}`)).toEqual(["03>01"]);
  expect(p.steps.at(-1)!.loose).toBe(true);
  const two = [{ from: "a", to: "b" }, { from: "b", to: "a" }];
  expect(withoutLoops(["a", "b"], two)).toEqual({ down: [two[0]], back: [two[1]] });
});

test("one task, no tasks, no links and a chain of 60", () => {
  expect(shown(plan([["01"]]))).toEqual(["01"]);
  expect(plan([]).steps).toEqual([]);
  expect(plan(many(60, (i) => [pad(i)])).steps.length).toBe(1);
  expect(plan(many(60, (i) => [i > 1 ? `${pad(i)} < ${pad(i - 1)}` : "01"])).steps.length).toBe(60);
});

test("the plan opens at what waits on the person, then at what runs", () => {
  expect(plan([["01", "done"], ["02 < 01", "blocked"], ["03 < 01", "building"]]).first).toBe("03");
  expect(plan([["01", "done"]]).first).toBe(null);
});

test("numbers in a row are short", () => {
  expect(numbersOf(["01", "02", "03", "07", "09", "10"].map((nn) => ({ nn })))).toBe("01-03, 07, 09, 10");
});
