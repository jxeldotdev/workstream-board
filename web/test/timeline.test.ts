import { expect, test } from "vitest";
import type { Shot, TaskSpan } from "../../server/types.ts";
import { agentDrawn, itemsOf, joined, known, linkPath, long, noBar, placeAt, restWords, rowsOf, sectionsOf, shotMarks, shotsBy, taskDrawn, taskSays, ticksOf, windowAt, workedMs, zoomFrom, zoomWithWork, ZOOMS, type Zoom } from "../src/timeline/time.ts";
import { taskAt } from "../src/data/model.ts";
import { agent, lane, nns, task } from "./make.ts";

const NOW = new Date(2026, 0, 5, 14, 32).getTime(), MIN = 60_000;
const ago = (min: number) => new Date(NOW - min * MIN).toISOString();
const work = (from: number, to: number | null, agentId = "a"): TaskSpan => ({ from: ago(from), to: to === null ? null : ago(to), kind: "working", agentId });
const wait = (from: number, to: number | null): TaskSpan => ({ ...work(from, to), kind: "waiting" });
const story = (now: string, blocked: string | null = null) => ({ goal: "", now, blocked, needsYou: false, at: null, from: "board" as const });
const win = windowAt(NOW, "6h");
const one = (...args: Parameters<typeof lane>) => lane(...args).tasks[0]!;

test("the zoom comes from the address, and an unknown one means 6 hours", () => {
  expect(zoomFrom(new URLSearchParams("zoom=3d"))).toBe("3d");
  for (const bad of ["", "zoom=9y", "zoom=toString"]) expect(zoomFrom(new URLSearchParams(bad))).toBe("6h");
});

test("the window holds the whole zoom, ends after now, and stays still for some time", () => {
  for (const z of Object.keys(ZOOMS) as Zoom[]) {
    const w = windowAt(NOW, z);
    expect(w.from).toBeLessThanOrEqual(NOW - ZOOMS[z].span);
    expect(w.to).toBeGreaterThan(NOW);
    expect(placeAt(NOW, w)).toBeGreaterThan(75);
  }
  expect(windowAt(NOW + 1000, "6h")).toEqual(win);
  expect(windowAt(NOW, "1h", 30 * MIN).to).toBe(NOW - 30 * MIN);
});

test("ticks lie on round times, give way in a narrow chart and name the day at midnight", () => {
  expect(ticksOf(win, "6h", 700).map((t) => t.label)).toContain("12:00");
  expect(ticksOf(win, "6h", 200).length).toBeLessThan(ticksOf(win, "6h", 700).length);
  expect(ticksOf(windowAt(NOW, "3d"), "3d", 700).filter((t) => t.day)).toHaveLength(3);
});

test("work of several agents counts once, and small pauses draw as one bar", () => {
  expect(workedMs([work(60, 30), work(45, 15, "b"), work(5, null), wait(15, 5)], NOW)).toBe(50 * MIN);
  const spans = [work(60, 40), work(39, 20)].map((s) => ({ ...s, who: "a" }));
  expect(joined(spans, NOW)).toHaveLength(2);
  expect(joined(spans, NOW, 2 * MIN)).toHaveLength(1);
  expect([0.5, 5, 60, 95, 660].map((m) => long(m * MIN))).toEqual(["under 1 min", "5 min", "1 h", "1 h 35 min", "11 h"]);
});

test("an agent that asks has an open bar", () => {
  expect(agentDrawn(agent("a", { spans: [work(60, 30), wait(30, null)] }), NOW).bars.map((b) => [b.kind, b.to === null])).toEqual([["idle", true], ["work", false], ["waits", true]]);
});

test("on a machine that is away the work stops at the last news, and the rest is not known", () => {
  const a = agent("a", { status: "stale", machine: "Mac", lastAt: ago(120), spans: [work(180, null)] }), away = new Set(["Mac"]);
  expect(workedMs(known(a.spans, () => a, away), NOW)).toBe(60 * MIN);
  expect(agentDrawn(a, NOW, 0, away).bars.map((b) => [b.kind, b.to === null])).toEqual([["idle", false], ["unread", true], ["work", false]]);
  const l = lane([task("01", "building", { agentIds: ["a"], spans: a.spans as TaskSpan[] })], {}, [a]);
  expect(itemsOf(l, rowsOf(l.tasks, l.own, win), win, NOW, away)[0]!.to).toBe(NOW - 120 * MIN);
});

test("a task with no known time has words and no bar", () => {
  const words = (state: Parameters<typeof task>[1]) => { const t = one([task("01", state)]), d = taskDrawn(t, NOW); return [d.bars.length, noBar(t, d, win, NOW)]; };
  expect(words("done")).toEqual([0, "Time not known"]);
  expect(words("blocked")).toEqual([0, "Time not known"]);
  expect(words("ready")).toEqual([0, "Not started"]);
  const old = one([task("01", "done", { spans: [work(700, 600)] })]);
  expect(noBar(old, taskDrawn(old, NOW), win, NOW)).toBe("Before, 04:32");
  const now = one([task("01", "building", { spans: [work(10, null)] })]);
  expect(noBar(now, taskDrawn(now, NOW), win, NOW)).toBeNull();
});

test("a blocked stretch ends at the next change, and pull requests give review and merge marks", () => {
  const t = one([task("01", "main", { prKeys: ["o/r#7"], changes: [{ at: ago(200), state: "blocked" }, { at: ago(150), state: "building" }, { at: ago(20), state: "main" }] })], {
    prs: [{ key: "o/r#7", number: 7, repo: "o/r", url: "", title: "", state: "merged", checks: "passing", review: "approved", branch: null, createdAt: ago(60), updatedAt: ago(20), mergedAt: ago(20) }],
  });
  const d = taskDrawn(t, NOW);
  expect(d.bars.map((b) => [b.kind, b.to && (NOW - b.to) / MIN])).toEqual([["review", 20], ["block", 150]]);
  expect(d.marks.map((m) => m.look)).toEqual(["review", "main", "tick"]);
});

test("rows: what needs a look first, then the latest work, and the rest folds with a reason", () => {
  const l = lane([
    task("01", "done"), task("02", "done", { spans: [work(900, 800)] }), task("03", "done", { spans: [work(90, 80)] }), task("04", "main", { spans: [work(50, 40)] }),
    task("05", "blocked"), task("06", "building", { spans: [work(5, null)] }), task("07", "ready"), task("08", "waiting"),
  ], {}, [agent("lead", { spans: [work(9, null)] }), agent("old", { status: "done" })]);
  const rows = rowsOf(l.tasks, l.own, win);
  expect(nns(rows.tasks)).toBe("06 05 04 03");
  expect(rows.own.map((a) => a.id)).toEqual(["lead"]);
  expect(restWords(rows)).toBe("1 finished at another time, 1 done at an unknown time, 1 ready to start, 1 later, 1 quiet agent");
});

test("a row says what happens now or what blocks it, never a command", () => {
  const now = { at: ago(0), kind: "tool" as const, label: "Bash", detail: "npm test" };
  const t = (s: ReturnType<typeof story>) => one([task("01", "building", { agentIds: ["a"] })], {}, [agent("a", { now, story: s })]);
  expect(taskSays(t(story("Building the map.")), NOW)).toBe("Building the map.");
  expect(taskSays(t(story("")), NOW)).toBe("At work");
  expect(taskSays(t(story("Building the map.", "Waits for the new key.")), NOW)).toBe("Blocked: Waits for the new key.");
});

test("screenshots belong to their agent and their task, and close ones share a mark", () => {
  const shot = (id: string, min: number): Shot => ({ id, workstreamId: "ws", taskId: "ws/01", agentId: "a", caption: "", at: ago(min), width: null, height: null });
  const l = { ...lane([task("01", "building", { agentIds: ["a"] })], {}, [agent("a")]), shots: [shot("old", 900), shot("x", 60), shot("y", 58), shot("z", 10)] };
  expect([...shotsBy(l).keys()]).toEqual(["task:ws/01", "agent:a"]);
  expect(shotMarks(l.shots, win, 5 * MIN).map((m) => m.shots.map((s) => s.id))).toEqual([["z"], ["y", "x"]]);
});

test("offers the first wider zoom that has work", () => {
  expect(zoomWithWork([lane([task("01", "done", { spans: [work(900, 800)] })])], "1h", NOW)).toBe("1d");
  expect(zoomWithWork([lane([task("01")])], "1h", NOW)).toBeNull();
});

test("a line goes into the bar from its left, also when the first task ended later", () => {
  expect(linkPath({ start: 0, end: 50, y: 16 }, { start: 100, end: 150, y: 80 })).toBe("M53 16H82Q88 16 88 22V74Q88 80 94 80H97");
  expect(linkPath({ start: 0, end: 200, y: 80 }, { start: 100, end: 150, y: 16 })).toMatch(/^M199 73V.*H97$/);
});

test("the phone lists one item for each stretch of work, under the hour it ended in", () => {
  const l = lane([task("01", "building", { agentIds: ["a"], spans: [work(200, 150), work(145, 100), work(20, null)] })], {}, [agent("a")]);
  const items = itemsOf(l, rowsOf(l.tasks, l.own, win), win, NOW);
  expect(items.map((i) => [(NOW - i.from) / MIN, i.to === null])).toEqual([[20, true], [200, false]]);
  expect(sectionsOf(items, "6h", NOW).map((s) => [s.title, s.day, s.items.length])).toEqual([["12:00", "", 1]]);
});

test("a task keeps the work of an agent that has another task now", () => {
  const turns = [{ from: ago(200), taskId: "ws/01" }, { from: ago(60), taskId: "ws/02" }], a = agent("a", { taskId: "ws/02", turns });
  const l = lane([task("01", "done", { spans: [{ ...work(200, 60), agentId: "a" }] }), task("02", "building", { agentIds: ["a"] })], {}, [a]);
  expect(l.tasks.map((t) => [t.agents.length, t.before.length])).toEqual([[0, 1], [1, 0]]);
  expect(taskDrawn(l.tasks[0]!, NOW).live).toBe(false);
  expect([taskAt(a, ago(300)), taskAt(a, ago(100)), taskAt(a, ago(60))]).toEqual(["ws/01", "ws/01", "ws/02"]);
});
