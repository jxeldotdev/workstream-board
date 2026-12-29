import { expect, test } from "vitest";
import { goalOfLane } from "../src/data/brief.ts";
import { captionOf, goalOf } from "../src/data/words.ts";

test("the goal is whole sentences that fit", () => {
  expect(goalOfLane("One. Two is longer. Three.", 20)).toBe("One. Two is longer.");
  expect(goalOfLane("A first sentence is never cut.", 5)).toBe("A first sentence is never cut.");
  expect(goalOfLane("")).toBe("");
});
test("a name that is already there is not said again", () => {
  expect(goalOf("Open a task: the window moves.", "Open a task")).toBe("The window moves.");
  expect(goalOf("Open a task.", "Open a task")).toBe("");
  expect(captionOf("Open a task", ["Open a task"])).toBe("");
  expect(captionOf("Open a task, phone width, dark", ["Open a task"])).toBe("Phone width, dark");
  expect(captionOf("The map at night", ["Open a task", ""])).toBe("The map at night");
});
