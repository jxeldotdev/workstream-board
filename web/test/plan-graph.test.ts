// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Task } from "../../server/types.ts";
import { PlanGraph } from "../src/map/plan-graph.tsx";
import { mount } from "./dom.ts";
import { agent, lane, task } from "./make.ts";

let n = 0;
beforeEach(() => {
  n++; // each test has its own workstream, because the page keeps the place of each
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { get: () => 675, configurable: true });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { get: () => 700, configurable: true });
  HTMLElement.prototype.setPointerCapture = () => {};
});
const tasks = () => [task("01", "done"), task("02 < 01", "done"), task("03 < 02", "done"), task("04 < 03", "done"), task("05 < 04", "building", { title: "Pay by card", agentIds: ["a"] }), task("06 < 05", "waiting", { blockedBy: ["05"] })];
const who = agent("a", { short: "Builder", taskId: "ws/05", story: { goal: "", now: "Testing a declined card.", blocked: null, needsYou: false, at: null, from: "agent" } });
async function show(list: Task[] = tasks(), openTask: string | null = null) {
  const onOpen = vi.fn(), draw = (t: Task[]) => createElement(PlanGraph, { workstream: lane(t, { id: `ws${n}` }, [{ ...who, workstreamId: `ws${n}` }]), openTask, onOpen });
  const page = await mount(draw(list)), one = <T extends HTMLElement>(q: string) => page.box.querySelector<T>(q)!;
  const pointer = (type: string, el: EventTarget, x: number, y: number) => act(async () => void el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1 })));
  return { ...page, one, onOpen, pointer, update: (t: Task[]) => page.draw(draw(t)), where: () => one(".pg-world").style.transform, card: (nn: string) => one(`[data-nn="${nn}"]`) };
}

test("a card says its state, its agent and what it waits for", async () => {
  const { card } = await show(tasks(), "ws/05");
  expect(card("05").getAttribute("aria-label")).toBe("Task 05, Pay by card. Running. Builder: Testing a declined card. After 04");
  expect(card("05").textContent).toContain("Builder: Testing a declined card.");
  expect(card("05").getAttribute("aria-current")).toBe("true");
  expect(card("06").textContent).toContain("Starts after 05");
});

test("a click opens a task, and a drag that starts on it moves the plan", async () => {
  const { card, onOpen, pointer, where } = await show(), at = () => where().match(/-?[\d.]+/g)!.map(Number), was = at();
  await pointer("pointerdown", card("05"), 100, 100);
  await pointer("pointermove", card("05"), 103, 102);
  await pointer("pointerup", card("05"), 103, 102);
  expect(at()).toEqual(was);
  await act(async () => card("05").click());
  expect(onOpen.mock.calls).toEqual([["ws/05"]]);

  await pointer("pointerdown", card("05"), 100, 100);
  await pointer("pointermove", window, 140, 100);
  expect(at()[0]).toBe(was[0]! + 40);
  await pointer("pointerup", window, 140, 100);
  await act(async () => void card("05").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("finished work folds and opens with one button", async () => {
  const { one, box } = await show(), fold = () => one(".pg-fold");
  expect(fold().getAttribute("aria-label")).toBe("3 tasks done: 01-03");
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  await act(async () => fold().click());
  expect(fold().getAttribute("aria-expanded")).toBe("true");
  expect(box.querySelectorAll("[data-nn]").length).toBe(6);
  await act(async () => fold().click());
  expect(box.querySelectorAll("[data-nn]").length).toBe(3);
});

test("a task that finishes while you look keeps its card and its place", async () => {
  const { update, card, where } = await show(), was = where();
  await update(tasks().map((t) => (t.nn === "05" || t.nn === "06" ? { ...t, state: "main", agentIds: [] } : t)));
  expect(card("04")).toBeTruthy();
  expect(card("05").className).toContain("c-done");
  expect(where()).toBe(was);
});

test("a plan with no tasks says so", async () => {
  expect((await show([])).box.textContent).toBe("This plan has no tasks yet.");
});
