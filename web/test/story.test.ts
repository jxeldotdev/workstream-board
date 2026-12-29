import { expect, test } from "vitest";
import type { Shot, StoryStep } from "../../server/types.ts";
import { leadOf, linkOf, mergeSteps, pairOf, tellFrom } from "../src/story/story-text.ts";

const step = (id: string, more: Partial<StoryStep> = {}): StoryStep => ({ id, agentId: "a", at: `2026-01-01T00:0${id}:00Z`, kind: "progress", text: `Step ${id}`, shotId: null, url: null, ...more });
const shot = (at: string, caption: string, width = 1440): Shot => ({ id: at, workstreamId: "ws", taskId: null, agentId: "a", caption, at, width, height: 900 });

test("the same step again replaces the old one, and the newest is first", () => {
  expect(mergeSteps([step("2"), step("1")], [step("3"), step("2", { text: "Changed" })]).map((s) => s.text)).toEqual(["Step 3", "Changed", "Step 1"]);
});
test("a finished agent has its last word as the result, and screenshots are not steps", () => {
  const steps = [step("4", { kind: "finished" }), step("3", { kind: "shot" }), step("2"), step("1", { kind: "finished" })];
  expect(tellFrom(steps, true).result?.id).toBe("4");
  expect(tellFrom(steps, true).steps.map((s) => s.id)).toEqual(["2", "1"]);
  expect(tellFrom(steps, false).steps.map((s) => s.id)).toEqual(["4", "2", "1"]);
});
test("a lead word is not said twice, and links have short names", () => {
  expect(leadOf(step("1", { kind: "blocked", text: "It needs a key." }))).toBe("Blocked.");
  expect(leadOf(step("1", { kind: "blocked", text: "Blocked by a missing key." }))).toBe("");
  expect(linkOf("https://github.com/a/b/pull/12/files")).toBe("#12");
  expect(linkOf("https://example.com/x")).toBe("Open");
});
test("an earlier screenshot of the same page at the same width is found", () => {
  const all = [shot("4", "cart after.png"), shot("3", "cart 390.png", 390), shot("2", "shots/02-cart-before.png"), shot("1", "home.png")];
  expect(pairOf(all[0]!, all)?.id).toBe("2");
  expect(pairOf(all[3]!, all)).toBeUndefined();
});
