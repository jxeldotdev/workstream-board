// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Snapshot } from "../../server/types.ts";
import { App } from "../src/app.tsx";
import { connect } from "../src/data/live.ts";
import { nowOf, statusOf } from "../src/data/status.ts";
import { readSplit } from "../src/shell/split.tsx";
import { drop, mount, pass, send, serve } from "./dom.ts";
import { agent, lane, snapshot, task } from "./make.ts";

const ask = { text: "Answer Designer: Blue or green?", agentId: "a", taskId: "ws/01", gate: null, url: null, since: null };
const board = (more: Partial<Snapshot["workstreams"][number]> = {}) => snapshot([task("01", "building", { agentIds: ["a"] }), task("02", "main", { title: "Paint the door" })], { summary: "People pay on one page.", ...more }, [agent("a", { name: "Pick the colours", short: "Designer", taskId: "ws/01" })]);
const find = (selector: string) => document.querySelector<HTMLElement>(selector), text = (selector: string) => find(selector)?.textContent ?? "";
const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
async function show(address: string, data: Snapshot | null = board()) {
  history.replaceState(null, "", address);
  act(() => void dispatchEvent(new PopStateEvent("popstate")));
  await mount(createElement(App));
  act(connect);
  if (data) await send("snapshot", data);
  await pass(400);
}
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  serve(() => []);
  localStorage.clear();
});

test("before the first data it waits, and it says when the board does not answer", async () => {
  await show("/", null);
  expect(document.querySelector("main [aria-busy]")).not.toBeNull();
  await drop();
  expect(text("main .msg")).toContain("The board does not answer");
  expect(text(".conn")).toContain("Not connected");
  await show("/", { ...board(), workstreams: [], agents: [] });
  expect(text("main .msg")).toContain("No plans yet");
});
test("a workstream shows its progress, its plan and its feed, and the sidebar marks it", async () => {
  await show("/w/ws");
  expect([text("h1"), text(".far"), text(".plan-goal")]).toEqual(["Checkout", "1 of 2 done", "People pay on one page."]);
  expect(text(".side [aria-current]")).toContain("Checkout");
  expect(text(".lane.b")).toContain("Nothing has happened yet");
});
test("a question stands under the header in the words of the agent, and opens where it belongs", async () => {
  await show("/w/ws", board({ needsYou: [ask] as never }));
  expect(text(".ask-t")).toBe("Designer asks Blue or green?");
  expect([text(".side .need"), document.title]).toEqual(["1", "(1) Checkout · Workstreams"]);
  await act(async () => find(".ask")!.click());
  expect(location.search).toContain("open=");
  expect(find(".win")).not.toBeNull();
});
test("each page has its list", async () => {
  await show("/");
  expect(document.querySelectorAll(".all tbody tr")).toHaveLength(1);
  await show("/?view=needs");
  expect(document.body.textContent).toContain("Nothing needs you");
  await show("/?view=agents");
  expect(document.body.textContent).toContain("Pick the colours");
  await show("/w/gone");
  expect(document.body.textContent).toContain("Not on the board");
});
test("the line between the lanes moves with the arrow keys and keeps its place", async () => {
  await show("/w/ws");
  const line = find("[role=separator]")!;
  await key(line, "ArrowRight");
  expect([line.getAttribute("aria-valuenow"), readSplit(localStorage)]).toEqual(["60", 60]);
  for (let i = 0; i < 20; i++) await key(line, "ArrowRight");
  expect(readSplit(localStorage)).toBe(74);
  expect([readSplit({ getItem: () => "900" }), readSplit({ getItem: () => "x" })]).toEqual([74, 58]);
});
test("search finds a task, and Enter opens it on its workstream", async () => {
  await show("/");
  await key(document.body, "/");
  const box = document.activeElement as HTMLInputElement;
  expect(box.type).toBe("search");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "door");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(text(".hits")).toContain("Paint the door");
  await key(box, "Enter");
  expect(location.pathname + location.search).toBe("/w/ws?open=task:ws/02");
});
test("Escape leaves the plan in full screen", async () => {
  await show("/w/ws?full=plan");
  expect(find(".lane.a.full")).not.toBeNull();
  expect(find(".side")!.closest("[inert]")).not.toBeNull();
  await key(document.body, "Escape");
  await pass(50);
  expect([find(".full"), location.search]).toEqual([null, ""]);
});
test("the status of a workstream is what matters most in it", () => {
  const blocked = { ...agent("a").story, blocked: "No key." }, is = (...args: Parameters<typeof lane>) => statusOf(lane(...args)).word;
  expect([
    is([task("01")], { needsYou: [ask] as never }), is([task("01")], {}, [agent("a")]), is([task("01")], {}, [agent("a", { story: blocked })]), is([task("01", "main")]), is([task("01", "review")]), is([task("01", "ready")]),
  ]).toEqual(["Needs you", "Running", "Blocked", "Done", "In review", "Not running"]);
});
test("the sentence of a workstream comes from the whole, then from the newest agent, then from the plan", () => {
  const story = { ...agent("a").story, now: "Draws the door." };
  expect([
    nowOf(lane([task("01")], { now: "The door is next." }, [agent("a", { story })])), nowOf(lane([task("01")], {}, [agent("a", { story })])), nowOf(lane([task("01", "main")])), nowOf(lane([task("01", "ready")])),
  ]).toEqual(["The door is next.", "Draws the door.", "Every task is finished.", "“Task 01” can start."]);
});
