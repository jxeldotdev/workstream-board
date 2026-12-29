// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test } from "vitest";
import type { Task } from "../../server/types.ts";
import { PlanGoal, PlanView } from "../src/map/plan-view.tsx";
import { closeItem, openItem, useRoute } from "../src/route.ts";
import { mount } from "./dom.ts";
import { lane, task } from "./make.ts";

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { get: () => 675, configurable: true });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { get: () => 700, configurable: true });
  history.replaceState(null, "", "/w/ws");
});
const plan = (state: Task["state"] = "building"): Task[] => [
  ...Array.from({ length: 11 }, (_, i) => task(`a${i}`, "done", { stage: 1 })), ...Array.from({ length: 10 }, (_, i) => task(i ? `b${i}` : "b0 < a3", i ? "ready" : state, { stage: 2 })), task("c0 < b0", "waiting", { stage: 3 }),
];
function Page({ tasks }: { tasks: Task[] }) {
  const { q } = useRoute(), open = q.get("open");
  return createElement(PlanView, { lane: lane(tasks), asked: q.get("stage"), openTask: open?.startsWith("task:") ? open.slice(5) : null, onOpen: (id) => openItem(`task:${id}`), full: false });
}
async function show(tasks = plan()) {
  const page = await mount(createElement(Page, { tasks })), one = <T extends HTMLElement>(q: string) => page.box.querySelector<T>(q)!, press = (q: string) => act(async () => one(q).click());
  const pick = (key: string) => act(async () => { const s = one<HTMLSelectElement>("select"); s.value = key; s.dispatchEvent(new Event("change", { bubbles: true })); });
  return { ...page, one, press, pick, stage: () => new URLSearchParams(location.search).get("stage"), cards: () => page.box.querySelectorAll("[data-nn]").length, set: (t: Task[]) => page.draw(createElement(Page, { tasks: t })) };
}

test("a large plan opens on the page that runs, and the pager turns it in the address", async () => {
  const { one, press, stage, cards } = await show();
  expect([stage(), cards(), one(".plan-pick b").textContent]).toEqual(["2", 10, "Stage 2"]);
  expect(one(".plan-pick .mono").textContent).toBe("0 of 10 done");
  await press('[aria-label="Previous page"]');
  expect([stage(), cards(), one(".pager .mono").textContent]).toEqual(["1", 11, "1 of 3, Stage 1"]);
});

test("new data never turns the page", async () => {
  const { stage, set, one } = await show();
  await set(plan("done").map((t) => (t.nn === "a1" ? { ...t, state: "building" } : t)));
  expect([stage(), one(".plan-pick .mono").textContent]).toEqual(["2", "1 of 10 done"]);
});

test("a plan that grows while it is read stays in one view, and then has a way to its pages", async () => {
  const { stage, set, cards, one, pick } = await show(plan().slice(0, 20));
  expect([stage(), one(".plan-bar"), one(".plan-need")]).toEqual([null, null, null]);
  await set(plan());
  expect([stage(), one(".plan-pick b").textContent]).toEqual(["all", "Whole plan"]);
  expect(cards()).toBeGreaterThan(10);
  await pick("2");
  expect(stage()).toBe("2");
});

test("a link to a task on another page opens it on its page, and closing it stays there", async () => {
  const { stage, press, one } = await show();
  expect(one('[role="group"][aria-label="After, on another page"]').textContent).toBe("Aftera3");
  await press('.pg-ends [data-open="task:ws/c0"]');
  expect([stage(), one(".pg-card.on").dataset.nn]).toEqual(["3", "c0"]);
  await act(async () => closeItem());
  expect([stage(), location.search.includes("open")]).toEqual(["3", false]);
});

test("the list of pages holds the whole plan", async () => {
  const { stage, pick, cards, one } = await show();
  await pick("all");
  expect([stage(), one(".pager"), cards()]).toEqual(["all", null, 12]);
  expect(one(".pg-zoom").textContent).toBe("−+Fit");
});

test("a window that was closed after the page turned does not open again with Back", async () => {
  const { stage, press } = await show(), open = () => new URLSearchParams(location.search).get("open"), back = () => act(async () => { history.back(); await new Promise((r) => setTimeout(r, 20)); });
  const steps = history.length;
  await act(async () => openItem("task:ws/b1"));
  await press('[aria-label="Next page"]');
  expect([stage(), open(), history.length]).toEqual(["3", "task:ws/b1", steps + 1]);
  await act(async () => closeItem());
  expect([stage(), open()]).toEqual(["3", null]);
  await back();
  expect([stage(), open()]).toEqual(["2", null]);
});

test("the bar counts the tasks on other pages that need the person, and leads to them", async () => {
  const needsYou = ["a1", "b2", "c0"].map((nn) => ({ text: nn, who: "", url: null, agentId: null, taskId: `ws/${nn}`, gate: null, since: null })) as never;
  const page = await mount(createElement(Asking, { needsYou })), count = () => page.box.querySelector<HTMLElement>(".plan-need")!;
  expect([new URLSearchParams(location.search).get("stage"), count().querySelector("b")!.textContent]).toEqual(["1", "2"]);
  await act(async () => count().click());
  expect(new URLSearchParams(location.search).get("stage")).toBe("2");
});
function Asking({ needsYou }: { needsYou: never }) {
  return createElement(PlanView, { lane: lane(plan(), { needsYou }), asked: useRoute().q.get("stage"), openTask: null, onOpen: () => {}, full: false });
}

test("a long goal shows on one line, and a press shows all of it", async () => {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { get: () => 900, configurable: true });
  const { box } = await mount(createElement(PlanGoal, { text: "People pay on one page." })), goal = box.querySelector("button")!;
  expect([goal.textContent, goal.title, goal.getAttribute("aria-expanded")]).toEqual(["People pay on one page.", "People pay on one page.", "false"]);
  await act(async () => goal.click());
  expect([goal.getAttribute("aria-expanded"), goal.querySelector(".clip")]).toEqual(["true", null]);
});
