import { expect, test } from "vitest";
import { isFolded } from "../src/data/model.ts";
import { accountOf, fullPlace, placeOf } from "../src/parts/who.tsx";
import { goalOf, jobOf, tone } from "../src/data/words.ts";
import { agent, lane, task } from "./make.ts";

test("the account called default shows its email, cut short where space is tight", () => {
  const a = agent("a", { account: { name: "default", email: "ada@example.com" } }), b = agent("b", { account: { name: "personal", email: "ada@example.com" } });
  expect([accountOf(a), placeOf(a), fullPlace(a)]).toEqual(["ada@example.com", "ada, desktop", "ada@example.com, desktop"]);
  expect([placeOf(b), fullPlace(b), placeOf(agent("c"))]).toEqual(["personal, desktop", "personal, desktop", "default, desktop"]);
});
test("only a session leads the whole workstream", () => {
  const l = lane([task("01")]);
  expect([jobOf(agent("a"), l), jobOf(agent("b", { kind: "subagent" }), l)]).toEqual(["Runs the whole workstream", ""]);
  expect(jobOf(agent("b", { kind: "subagent", taskId: "ws/01" }), l)).toBe("Task 01");
});
test("a goal that only repeats a name is left out", () => {
  expect(["Fix the login.", " fix the login ", "", "Fix the login page."].map((g) => goalOf(g, "Fix the login"))).toEqual(["", "", "", "Fix the login page."]);
});
test("orange only when the person must act", () => {
  const story = { ...agent("a").story, blocked: "Waits for a key." };
  expect(tone(agent("a", { story }))).toBe("stuck");
  expect(tone(agent("a", { status: "idle", story: { ...story, needsYou: true } }))).toBe("waiting");
  expect(tone(agent("a", { status: "done", story: { ...story, needsYou: true } }))).toBe("done");
});
test("a finished task with an agent at work does not fold away", () => {
  const l = lane([task("01", "done", { agentIds: ["a"] }), task("02", "done", { agentIds: ["b"] }), task("03", "building"), task("04", "review")], {}, [agent("a", { taskId: "ws/01" }), agent("b", { taskId: "ws/02", status: "done" })]);
  expect(l.tasks.filter(isFolded).map((t) => t.nn)).toEqual(["02"]);
});
