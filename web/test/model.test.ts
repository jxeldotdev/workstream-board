import { describe, expect, test } from "vitest";
import { agentTree, orderLanes, viewOf } from "../src/data/model.ts";
import { share } from "../src/data/share.ts";
import { agent, lane, snapshot, task } from "./make.ts";

const lines = (l: ReturnType<typeof lane>) => l.edges.map((e) => `${e.from}>${e.to}`).join(" ");

describe("lines", () => {
  test("a line that another line implies is left out", () => {
    expect(lines(lane([task("01"), task("02 < 01"), task("03 < 01 02")]))).toBe("01>02 02>03");
  });
  test("a blocker outside the plan's list still gets a line, and it stops", () => {
    const l = lane([task("01", "building"), task("02", "blocked", { blockedBy: ["01"] })]);
    expect(l.edges).toEqual([{ from: "01", to: "02", partial: false, stop: true }]);
  });
  test("an unknown task number gets no line", () => expect(lane([task("01 < 99")]).edges).toEqual([]));
});

test("subagents follow their parent, also when parents form a loop", () => {
  expect(agentTree([agent("kid", { parentId: "boss" }), agent("boss"), agent("x", { parentId: "y" }), agent("y", { parentId: "x" })]).map((r) => r.agent.id)).toEqual(["boss", "kid", "x", "y"]);
});
test("a new workstream goes last and the others keep their place", () => {
  const one = (id: string) => ({ ...lane([]), id });
  expect(orderLanes([one("new"), one("a"), one("b")], ["b", "a"]).map((l) => l.id)).toEqual(["b", "a", "new"]);
});
test("a new snapshot keeps the parts that did not change", () => {
  const make = (state: "ready" | "building") => viewOf(snapshot([task("01", state), task("02")]));
  const a = make("ready"), b = share(a, make("building"));
  expect(b.lanes[0]!.tasks[1]).toBe(a.lanes[0]!.tasks[1]);
  expect(b.lanes[0]!.tasks[0]).not.toBe(a.lanes[0]!.tasks[0]);
  expect(share(a, make("ready"))).toBe(a);
});

// Every task waits for the whole stage before it. The paths through such a plan grow without end, so none may be walked twice.
describe.each([[60, 5], [100, 5], [100, 10]])("a plan of %i tasks in full stages of %i", (count, wide) => {
  const nn = (i: number) => String(i + 1).padStart(2, "0"), stage = (i: number) => Math.floor(i / wide);
  const tasks = Array.from({ length: count }, (_, i) => {
    const before = Array.from({ length: count }, (_, k) => k).filter((k) => stage(k) === stage(i) - 1).map(nn);
    return task(`${nn(i)} < ${before.join(" ")}`, "waiting", { blockedBy: before });
  });
  test("is ready to draw in under 50 ms", () => {
    lane(tasks);
    const from = performance.now(), l = lane(tasks);
    expect(performance.now() - from).toBeLessThan(50);
    expect(l.edges).toHaveLength((count / wide - 1) * wide * wide);
  });
  test("a loop in it does not hang the page", () => {
    const loop = tasks.map((t, i) => (i < wide ? { ...t, deps: tasks.slice(-wide).map((d) => ({ nn: d.nn, partial: false })), blockedBy: tasks.slice(-wide).map((d) => d.nn) } : t));
    const from = performance.now();
    expect(lane(loop).tasks).toHaveLength(count);
    expect(performance.now() - from).toBeLessThan(50);
  });
});
