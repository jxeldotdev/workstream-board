import { expect, test } from "vitest";
import type { StoryStep } from "../../server/types.ts";
import { viewOf } from "../src/data/model.ts";
import { between, eventsOf, isKind, kindFrom, MAX_LINES, merge, mergeRead, NOTHING, whoIs } from "../src/live/feed-lines.ts";
import { startOf, tellsMore } from "../src/story/story-text.ts";
import { agent, snapshot, task } from "./make.ts";

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, s)).toISOString();
const step = (s: number, agentId = "a", more: Partial<StoryStep> = {}): StoryStep => ({ id: `s${s}`, agentId, at: at(s), kind: "progress", text: `Step ${s}.`, shotId: null, url: null, ...more });
const newestFirst = (...items: StoryStep[]) => merge([], items);

test("a step that comes again brings its new words and screenshot, and does not repeat", () => {
  const old = newestFirst(step(1), step(2)), next = merge(old, [step(2, "a", { shotId: "s", text: "Better words." }), step(3)]);
  expect(next.map((i) => [i.text, i.shotId])).toEqual([["Step 3.", null], ["Better words.", "s"], ["Step 1.", null]]);
  expect(next[2]).toBe(old[1]); // the same object, so its row is not drawn again
  expect(merge(next, [step(2, "a", { text: "Better words." })])[1]).toBe(next[1]);
});
test("only the newest steps are kept", () => {
  const many = merge([], Array.from({ length: MAX_LINES + 5 }, (_, i) => step(i)));
  expect([many.length, many.at(-1)!.text]).toEqual([MAX_LINES, "Step 5."]);
});
test("a read that does not reach the known steps leaves a hole", () => {
  const feed = mergeRead(NOTHING, [step(1)], 2);
  expect(feed.holes).toEqual([]);
  expect(mergeRead(feed, [step(9), step(8)], 2).holes).toEqual([{ from: at(1), to: at(8) }]);
  expect(mergeRead(feed, [step(9), step(1)], 2).holes).toEqual([]);
});
test("an event is one agent without a long pause, and keeps its id when old steps go", () => {
  const items = newestFirst(step(0), step(10), step(20, "b"), step(25), step(60), step(125), step(130)), events = eventsOf(items);
  expect(events.map((e) => `${e.agentId}${e.steps.length}`)).toEqual(["a2", "a1", "b1", "a3"]);
  expect(eventsOf(items.slice(0, -1)).slice(0, 3).map((e) => e.id)).toEqual(events.slice(0, 3).map((e) => e.id));
});
test("an event ends when the agent goes to another task", () => {
  const turns = [{ taskId: "ws/01", from: at(0) }, { taskId: "ws/02", from: at(5) }];
  const who = whoIs(viewOf(snapshot([task("01"), task("02")], {}, [agent("a", { turns: turns as never })])));
  expect(eventsOf(newestFirst(step(1), step(2), step(6)), who).map((e) => e.steps.length)).toEqual([1, 2]);
});
test("a hole and a long silence show between two events", () => {
  const [newer, older] = eventsOf(newestFirst(step(0), step(3600)));
  expect(between(undefined, older!, [])).toBeNull();
  expect(between(newer, older!, [])).toEqual({ quiet: 3_600_000 });
  const hole = { from: at(5), to: at(3000) };
  expect(between(newer, older!, [hole])).toEqual({ hole });
});
test("the tabs show screenshots and questions", () => {
  const items = [step(1, "a", { kind: "asked" }), step(2, "a", { kind: "finished", shotId: "x" }), step(3)];
  expect((["", "shot", "asked"] as const).map((k) => items.filter((i) => isKind(i, k)).length)).toEqual([3, 1, 1]);
  expect(["kind=shot", "kind=run", ""].map((q) => kindFrom(new URLSearchParams(q)))).toEqual(["shot", "", ""]);
});
test("a long message shows how it starts", () => {
  expect(startOf("Done. The map works. It also zooms.")).toBe("Done. The map works.");
  expect(startOf("Version 1.2 is out.")).toBe("Version 1.2 is out.");
  const long = `${"word ".repeat(100).trim()}. More.`;
  expect(startOf(long).length).toBeLessThan(310);
  expect(startOf(long).endsWith("word…")).toBe(true);
});
test("a caption that is only a file name is left out", () => {
  expect(["Loop page", "03-cart.png", "The cart with two tickets"].map(tellsMore)).toEqual([false, false, true]);
});
