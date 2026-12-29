// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { mount } from "./dom.ts";
import { agent, snapshot, task } from "./make.ts";
import { viewOf } from "../src/data/model.ts";
import * as time from "../src/timeline/time.ts";
import { Timeline } from "../src/timeline/timeline.tsx";

vi.mock("../src/timeline/time.ts", async (load) => {
  const real = await load<typeof time>();
  return { ...real, ticksOf: vi.fn(real.ticksOf), joined: vi.fn(real.joined) };
});
const now = Date.now(), ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const span = (agentId: string) => ({ agentId, from: ago(60), to: ago(30), kind: "working" as const });
const crew = ["lead", "helper", "alone"].map((id) => agent(id, { taskId: id === "alone" ? "ws/02" : "ws/01", spans: [span(id)] }));
const view = viewOf(snapshot([
  task("01", "building", { agentIds: ["lead", "helper"], spans: [span("lead"), span("helper")] }),
  task("02", "building", { agentIds: ["alone"], spans: [span("alone")] }),
], {}, crew));
const page = (of = view, q = new URLSearchParams(location.search)) => createElement(Timeline, { view: of, lane: null, q });
const show = () => mount(page());
const button = (box: Element, name: string) => [...box.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith(name))!;
beforeEach(() => history.replaceState(null, "", "/?view=timeline"));

test("a move of the pointer shows the words, and does not draw the chart again", async () => {
  const { box } = await show(), bar = box.querySelector("[data-task] [data-tip]")!;
  vi.mocked(time.ticksOf).mockClear();
  await act(async () => void bar.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 5, clientY: 5 })));
  expect(document.querySelector(".tl-tip")?.textContent).toBeTruthy();
  expect(time.ticksOf).not.toHaveBeenCalled();
});

test("news about something else does not draw a workstream again", async () => {
  const q = new URLSearchParams(), { draw } = await mount(page(view, q));
  vi.mocked(time.joined).mockClear();
  await draw(page({ ...view, at: ago(0), machines: [...view.machines] }, q));
  expect(time.joined).not.toHaveBeenCalled();
});

test("a press on a row opens the task, and gives the row the focus back later", async () => {
  const { box } = await show();
  await act(async () => box.querySelector<HTMLElement>('[data-task="ws/02"] .tl-chart')!.click());
  expect(new URLSearchParams(location.search).get("open")).toBe("task:ws/02");
  expect((document.activeElement as HTMLElement).dataset.open).toBe("task:ws/02");
});

test("only a task with more than one agent unfolds, and that opens nothing", async () => {
  const { box } = await show();
  expect(button(box, "Agents of task 02")).toBeUndefined();
  await act(async () => button(box, "Agents of task 01").click());
  expect([...box.querySelectorAll(".tl-row.in .tl-name")].map((b) => (b as HTMLElement).dataset.open)).toEqual(["agent:lead", "agent:helper"]);
  expect(new URLSearchParams(location.search).get("open")).toBeNull();
});

test("the name of a zoom button starts with the words on it", async () => {
  const { box } = await show(), zooms = [...box.querySelectorAll(".tl-zoom button")];
  expect(zooms).toHaveLength(4);
  for (const b of zooms) expect(b.getAttribute("aria-label")).toMatch(new RegExp(`^${b.textContent}`));
});
