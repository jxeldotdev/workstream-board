// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Agent, PullRequest, Snapshot, Task, Workstream } from "../../server/types.ts";
import { App } from "../src/app.tsx";
import { findAll } from "../src/data/find.ts";
import { connect } from "../src/data/live.ts";
import { viewOf, type Lane } from "../src/data/model.ts";
import { doneOf } from "../src/data/status.ts";
import { pagePlan, pagesOf } from "../src/map/plan-pages.ts";
import { planOf } from "../src/map/plan-steps.ts";
import { newAddress } from "../src/old-address.ts";
import "../src/pages/timeline.tsx"; // loaded before, so no test waits for it
import { mount, pass, send, serve } from "./dom.ts";
import { agent, snapshot, task } from "./make.ts";

const pr = (number: number): PullRequest => ({ key: `o/r#${number}`, number, repo: "o/r", url: `https://github.com/o/r/pull/${number}`, title: `Change ${number}`, state: "open", checks: "passing", review: "waiting", branch: null, createdAt: null, updatedAt: null, mergedAt: null });
const ask = (text: string, more = {}) => ({ text, agentId: null, taskId: null, gate: null, url: null, since: null, ...more });
const review = (n: number, taskId: string) => ask(`Review #${n}: Change ${n}`, { taskId, url: pr(n).url });
const plan = (id: string, partOf: string | null, tasks: Task[] = [], more: Partial<Workstream> = {}): Workstream => ({ ...snapshot(tasks.map((t) => ({ ...t, id: `${id}/${t.nn}` }))).workstreams[0]!, id, partOf, title: `The ${id}`, ...more });
const world = (workstreams: Workstream[], agents: Agent[] = []): Snapshot => ({ ...snapshot([]), workstreams, agents });
const lanes = (...all: Parameters<typeof world>) => viewOf(world(...all)).lanes;
const ids = (list: { id: string }[]) => list.map((x) => x.id);

const running: Task["work"] = { is: "running", by: "agent", since: null };
// Both plans have tasks 01 and 02, and both know pull request 7.
const shop = (more: Partial<Workstream> = {}) => plan("shop", null, [task("01", "main"), task("02 < 01", "building", { agentIds: ["a"], work: running, prKeys: ["o/r#7"] })], { prs: [pr(7)], needsYou: [ask("Approve the plan", { gate: "Plan approval" }), review(7, "shop/02")], ...more });
const till = (more: Partial<Workstream> = {}) => plan("till", "shop", [task("01", "done", { title: "Count the coins" }), task("02 < 01", "building", { agentIds: ["b"], work: running, prKeys: ["o/r#7", "o/r#8"] }), task("03 < 02", "waiting", { blockedBy: ["02"] })], { prs: [pr(8), pr(7)], needsYou: [ask("Approve the plan", { gate: "Plan approval" }), review(8, "till/02"), review(7, "till/02")], ...more });
const people = [agent("a", { workstreamId: "shop", taskId: "shop/02" }), agent("b", { workstreamId: "till", taskId: "till/02", short: "Cashier" })];

test("a plan and its part are one workstream, and each thing in it counts once", () => {
  const all = lanes([shop(), till(), plan("door", null)], people), [both] = all as [Lane];
  expect(ids(all)).toEqual(["shop", "door"]);
  expect([both.title, doneOf(both), ids(both.tasks), ids(both.agents)]).toEqual(["The shop", 2, ["shop/01", "shop/02", "till/01", "till/02", "till/03"], ["a", "b"]]);
  expect(both.prs.map((p) => p.number)).toEqual([8, 7]);
  expect(both.asks.map((a) => `${a.lane} ${a.text}`)).toEqual(["shop Approve the plan", "shop Review #7: Change 7", "till Approve the plan", "till Review #8: Change 8"]);
  expect(both.plans.map((p) => [p.id, p.tasks.length, p.asks.length, p.top])).toEqual([["shop", 2, 2, "shop"], ["till", 3, 3, "shop"]]);
});
test("a plan without a link stays as it is", () => {
  const [door] = lanes([plan("door", null, [task("01"), task("02 < 01")])]);
  expect([door!.plans, door!.top, door!.tasks.map((t) => t.key), door!.edges.map((e) => `${e.from}>${e.to}`)]).toEqual([[], null, ["01", "02"], ["01>02"]]);
});
test("a part of a part belongs to the same workstream", () => {
  const [top, ...rest] = lanes([plan("a", "b"), plan("b", "c"), plan("c", null)]);
  expect([top!.id, ids(top!.plans), rest]).toEqual(["c", ["c", "a", "b"], []]);
});
test("a name that is not there, the plan itself and a circle join nothing, and the plan says so", () => {
  const all = lanes([plan("lost", "gone"), plan("self", "self"), plan("x", "y"), plan("y", "x"), plan("z", "x"), plan("fake", "unplanned-r"), { ...plan("unplanned-r", null), kind: "unplanned" }]);
  expect(all.map((l) => [l.id, ids(l.plans).join(" ")])).toEqual([["lost", ""], ["self", ""], ["x", "x z"], ["y", ""], ["fake", ""], ["unplanned-r", ""]]);
  const said = (id: string) => all.flatMap((l) => (l.plans.length ? l.plans : [l])).find((l) => l.id === id)!.problems.join();
  expect([said("lost"), said("self"), said("x"), said("y"), said("z")]).toEqual([expect.stringContaining('"gone"'), expect.stringContaining("itself"), expect.stringContaining("circle"), expect.stringContaining("circle"), ""]);
});
test("the same task number in two plans gives two cards, with the lines of each plan", () => {
  const [both] = lanes([shop(), till()], people), g = planOf(both!.tasks, both!.edges, 636, new Set(), new Set(), undefined, both!.plans);
  expect(g.steps.map((s) => [s.title ?? "", s.lines.flat().map((c) => c.key).join(" ")])).toEqual([["The shop", "shop/01"], ["", "shop/02"], ["The till", "till/01"], ["", "till/02"], ["", "till/03"]]);
  expect(g.links.map((l) => `${l.from}>${l.to}`)).toEqual(["shop/01>shop/02", "till/01>till/02", "till/02>till/03"]);
});
test("a large workstream has pages for each plan, and one page never mixes them", () => {
  const many = (n: number, stage: (i: number) => number) => Array.from({ length: n }, (_, i) => task(String(i + 1).padStart(2, "0"), "ready", { stage: stage(i) })), stages = [{ n: 1, name: "Walls", state: "", links: [] }];
  const [both] = lanes([plan("shop", null, many(5, () => 1), { stages }), plan("till", "shop", many(24, (i) => (i < 12 ? 1 : 2)), { stages })]), pages = pagesOf(both!);
  expect(pages.map((p) => [p.key, p.plan, p.name, p.tasks.length])).toEqual([["shop/all", null, "The shop", 5], ["till/1", "The till", "Walls", 12], ["till/2", "The till", "Stage 2", 12]]);
  expect(pagePlan(both!, pages[1]!).lane.tasks.every((t) => t.id.startsWith("till/"))).toBe(true);
  expect(pagesOf(both!, pages).map((p) => p.key)).toEqual(pages.map((p) => p.key));
});
test("search names the plan of a task, and finds a part by its own name", () => {
  const view = viewOf(world([shop(), till()], people));
  expect(findAll(view, "coins").map((h) => [h.key, h.note])).toEqual([["task:till/01", "The till, 01"]]);
  expect(findAll(view, "the till").filter((h) => h.key.startsWith("ws:")).map((h) => h.key)).toEqual(["ws:till"]);
  expect(findAll(view, "change 7")).toHaveLength(1);
});

/* The page */
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)], text = (selector: string) => all(selector)[0]?.textContent ?? "", texts = (selector: string) => all(selector).map((e) => e.textContent);
let asked: string[] = [];
async function show(address: string, data = world([shop(), till(), plan("door", null)], people)) {
  history.replaceState(null, "", address);
  act(() => void dispatchEvent(new PopStateEvent("popstate")));
  act(connect);
  await send("snapshot", data);
  await mount(createElement(App));
  await pass(400);
}
const press = (selector: string) => act(async () => all(selector)[0]!.click());
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  asked = serve((url) => (url.includes("/tasks/") ? { markdown: `Text of ${url}`, file: "x" } : url.endsWith("/docs") ? { version: "", docs: [] } : []));
  localStorage.clear();
});

test("the lists show the workstream once, with the sum of its plans", async () => {
  await show("/");
  expect([texts(".all .t-name"), texts(".side-ws a.ws .clip")]).toEqual([["The shop", "The door"], ["The shop", "The door"]]);
  expect([text(".all .t-tasks .mono"), text(".all .t-agents .not-small"), text(".side-main .need"), texts(".t-plans")]).toEqual(["2 of 5", "2", "4", ["2 plans"]]);
});
test("the page of a workstream leads to each plan alone and back", async () => {
  await show("/w/shop");
  const tabs = () => all(".plans a").map((a) => `${a.getAttribute("href")}${a.getAttribute("aria-current") ? " here" : ""}`);
  expect([text("h1"), text(".far"), all("[data-nn]").length]).toEqual(["The shop", "2 of 5 done", 5]);
  expect(tabs()).toEqual(["/w/shop here", "/w/shop?alone=1", "/w/till"]);
  await press('.plans a[href="/w/till"]');
  expect([text("h1"), text(".far"), all("[data-nn]").length, tabs()]).toEqual(["The till", "1 of 3 done", 3, ["/w/shop", "/w/shop?alone=1", "/w/till here"]]);
  expect(text(".side [aria-current]")).toContain("The shop");
  await press('.plans a[href="/w/shop?alone=1"]');
  expect([text("h1"), text(".far"), all("[data-nn]").length]).toEqual(["The shop", "1 of 2 done", 2]);
  await press('.plans a[href="/w/shop"]');
  expect(text(".far")).toBe("2 of 5 done");
});
test("a link to a task opens the task of its own plan, and says which plan that is", async () => {
  await show("/w/shop?open=task:till/01");
  expect([text("#win-name"), text(".win-grip")]).toEqual(["Count the coins", "The till"]);
  expect(asked.filter((u) => u.includes("/tasks/")).every((u) => u.includes("/workstreams/till/tasks/01"))).toBe(true);
  expect(all('[data-nn="01"]').map((e) => e.classList.contains("on"))).toEqual([false, true]);
});
test("the feed of the workstream reads every plan, and that of a plan only its own", async () => {
  await show("/w/shop");
  const reads = () => asked.filter((u) => u.includes("/story")).map((u) => u.split("?")[0]);
  expect(reads()).toEqual(["/api/workstreams/shop/story", "/api/workstreams/till/story"]);
  asked.length = 0;
  await press('.plans a[href="/w/till"]');
  await pass(50);
  expect(reads()).toEqual(["/api/workstreams/till/story"]);
});
test("what needs the person names its plan and opens it there", async () => {
  await show("/?view=needs");
  expect(texts(".needs p").map((s) => s!.replace(/ Open.*/, ""))).toEqual(["The shop", "The shop / Task 02", "The till", "The till / Task 02"]);
  expect(all(".needs button").map((b) => b.dataset.open)).toEqual(["ws:shop", "task:shop/02", "ws:till", "task:till/02"]);
});
test("hiding the workstream hides all its plans, in the lists and on the timeline", async () => {
  localStorage.setItem("board:hidden", JSON.stringify({ open: false, timeline: false, by: { shop: "hide" } }));
  await show("/");
  act(() => { dispatchEvent(new Event("storage")); });
  expect([texts(".all .t-name"), text("main .fold .n")]).toEqual([["The door"], "1"]);
  await press('a[href^="/?view=timeline"]');
  await pass(100);
  expect(texts(".tl-lane a")).toEqual(["The door"]);
});
test("the timeline has rows for each plan, because their numbers can be the same", async () => {
  await show("/?view=timeline");
  act(() => { dispatchEvent(new Event("storage")); });
  await pass(100);
  expect(texts(".tl-lane a")).toEqual(["The shop", "The till", "The door"]);
  expect(texts(".states button")[0]).toBe("Everything 5");
});
test("the list of pages is grouped by plan, and the bar names the plan of the page", async () => {
  const many = Array.from({ length: 24 }, (_, i) => task(String(i + 1).padStart(2, "0"), i < 12 ? "main" : "ready", { stage: i < 12 ? 1 : 2 }));
  await show("/w/shop", world([shop({ needsYou: [] }), plan("till", "shop", many)], people));
  expect(all(".plan-pick select > *").map((e) => e.getAttribute("label") ?? e.textContent)).toEqual(["The shop: 1 of 2 done, running", "The till", "All plans"]);
  await act(async () => { const s = all("select")[0] as HTMLSelectElement; s.value = "till/2"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  expect([location.search, text(".plan-pick b"), text(".plan-of")]).toEqual(["?stage=till/2", "Stage 2", "The till"]);
  await act(async () => { const s = all("select")[0] as HTMLSelectElement; s.value = "all"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(texts(".pg-title")).toEqual(["The shop", "The till"]);
});
test("a bad link shows as a row that could not be read, on the plan that has it", async () => {
  await show("/w/shop", world([shop(), till(), plan("bags", "shop"), plan("lost", "gone")], people));
  expect(text(".lane-h")).not.toContain("not readable");
  await press('.side a[href="/w/lost"]');
  await press(".lane-b:not(.docs)");
  expect(text(".win .md")).toContain('"gone"');
});
test("the address of the main plan alone survives a reload", () => {
  expect(newAddress("/w/shop", "?alone=1&stage=1")).toBe(null);
});
