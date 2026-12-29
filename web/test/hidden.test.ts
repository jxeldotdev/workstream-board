// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Agent, Snapshot, Workstream } from "../../server/types.ts";
import { App } from "../src/app.tsx";
import { arrange, choose, isHidden, isInactive, keepHidden, readHidden } from "../src/data/hidden.ts";
import { lanePages, pageName, pageNamed } from "../src/data/lane-pages.ts";
import { connect } from "../src/data/live.ts";
import { FilterBar } from "../src/parts/filter-bar.tsx";
import { viewOf } from "../src/data/model.ts";
import { Timeline } from "../src/timeline/timeline.tsx";
import { mount, pass, send, serve } from "./dom.ts";
import { agent, lane, snapshot, task } from "./make.ts";

const at = "2026-01-10T00:00:00Z", now = Date.parse(at), days = (n: number) => new Date(now - n * 86_400_000).toISOString();
const ask = { text: "Blue or green?", agentId: null, taskId: null, gate: null, url: null, since: null };
const pr = (updatedAt: string) => ({ key: "o/r#1", number: 1, repo: "o/r", url: "", title: "", state: "open", checks: "none", review: "waiting", branch: null, createdAt: null, updatedAt, mergedAt: null }) as const;

test("inactive means nobody at work, nothing for the person, and no change for 3 days", () => {
  const is = (more: Partial<Workstream>, agents: Agent[] = [], tasks = [task("01", "ready")]) => isInactive(lane(tasks, more, agents), now), old = { updatedAt: days(4) };
  expect([is(old), is({ updatedAt: days(3.1) }), is(old, [agent("a", { status: "idle", lastAt: days(5) })])]).toEqual([true, true, true]);
  expect([is({ updatedAt: days(2.9) }), is({ ...old, needsYou: [ask] }), is(old, [agent("a")]), is(old, [agent("a", { status: "waiting" })])]).toEqual([false, false, false, false]);
  expect([is(old, [agent("a", { status: "done", lastAt: days(1) })]), is({ ...old, prs: [pr(days(1))] }), is(old, [], [task("01", "main", { changes: [{ at: days(1), state: "main" }] })])]).toEqual([false, false, false]);
  expect(is({})).toBe(false); // nobody knows how old it is
});
test("a quiet lane comes back last when it wakes up, and no lane folds away while the page is open", () => {
  const one = (id: string, updatedAt: string) => ({ ...lane([], { updatedAt }), id }), first = arrange(null, [one("old", days(9)), one("a", days(1)), one("b", days(1))], now);
  expect([...first.quiet]).toEqual(["old"]);
  expect(arrange(first, [one("old", days(9)), one("a", days(9)), one("b", days(1))], now)).toBe(first);
  const next = arrange(first, [one("old", days(0)), one("a", days(1)), one("b", days(1))], now);
  expect([next.ids, [...next.quiet]]).toEqual([["a", "b", "old"], []]);
  expect(arrange(first, [one("a", days(1))], now)).toBe(first); // a lane that is gone for a moment stays quiet
});
test("a choice by hand wins over the rule, and showing it again goes back to the rule", () => {
  const quiet = new Set(["old"]), none = { open: false, timeline: false, by: {} }, by = (k: ReturnType<typeof choose>) => k.by;
  expect([isHidden("old", quiet, {}), isHidden("old", quiet, { old: "show" }), isHidden("a", quiet, { a: "hide" }), isHidden("toString", quiet, {})]).toEqual([true, false, true, false]);
  expect(by(choose(none, "a", true, quiet))).toEqual({ a: "hide" });
  expect(by(choose({ open: false, timeline: false, by: { a: "hide" } }, "a", false, quiet))).toEqual({});
  expect(by(choose(none, "old", false, quiet))).toEqual({ old: "show" });
});
test("the choice is kept, and a kept value that makes no sense hides nothing by hand", () => {
  const kept: Record<string, string> = {}, store = { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v) };
  keepHidden(store, { open: true, timeline: false, by: { a: "hide", b: "show" } });
  expect(readHidden(store)).toEqual({ open: true, timeline: false, by: { a: "hide", b: "show" } });
  for (const text of ["", "null", "{", "3", '{"open":"yes","by":{"a":1}}']) expect(readHidden({ getItem: () => text })).toEqual({ open: false, timeline: false, by: {} });
  const shut = { getItem: () => { throw new Error("off"); }, setItem: () => { throw new Error("off"); } };
  expect(readHidden(shut)).toEqual({ open: false, timeline: false, by: {} });
  expect(() => keepHidden(shut, { open: true, timeline: false, by: {} })).not.toThrow();
});

/* The page */
const ws = (id: string, updatedAt: string, more: Partial<Workstream> = {}): Workstream => ({ ...snapshot([task("01", "ready", { id: `${id}/01` })]).workstreams[0]!, id, title: `The ${id}`, updatedAt, ...more });
const board = (old: Partial<Workstream> = {}, shop: Partial<Workstream> = {}): Snapshot => ({ ...snapshot([]), at, workstreams: [ws("old", days(9), old), ws("shop", days(1), shop), ws("door", days(1))] });
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)], names = () => all(".all .t-name").map((e) => e.textContent), side = () => all(".side-ws a.ws .clip").map((e) => e.textContent);
const click = (label: string, within = "main") => act(async () => all(`${within} button`).find((b) => b.getAttribute("aria-label") === label || b.textContent?.includes(label))!.click());
// A new App with the choice read from storage again, as after a reload.
async function load(address = "/", data = board()) {
  history.replaceState(null, "", address);
  act(() => { dispatchEvent(new PopStateEvent("popstate")); });
  act(connect);
  await send("snapshot", data); // before the page, so it never sees the data of the test before
  const { leave } = await mount(createElement(App));
  act(() => { dispatchEvent(new Event("storage")); });
  await pass(400);
  return leave;
}
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  serve(() => []);
  localStorage.clear();
});

test("an old workstream is folded away, one press shows it, and that stays after a reload", async () => {
  const leave = await load();
  expect([names(), side(), all(".fold .n").map((e) => e.textContent)]).toEqual([["The shop", "The door"], ["The shop", "The door"], ["1", "1"]]);
  await click("Hidden");
  expect([names(), side(), all("main .pager .num")[0]?.textContent]).toEqual([["The old"], ["The old"], "2 of 2, Hidden"]);
  expect([location.search, all(".fold").map((e) => e.getAttribute("aria-expanded"))]).toEqual(["?page=h1", ["true", "true"]]);
  await leave();
  const again = await load("/?page=h1");
  expect([names(), side()]).toEqual([["The old"], ["The old"]]);
  await click("Hidden", ".side");
  expect([names(), location.search, all(".fold").map((e) => e.getAttribute("aria-expanded")), all(".pager").length]).toEqual([["The shop", "The door"], "", ["false", "false"], 0]);
  await again();
  await load("/?page=h1"); // such as a link from another browser: Hidden is closed here
  expect([names(), location.search, readHidden(localStorage).open]).toEqual([["The old"], "?page=h1", true]);
});
test("one workstream hides and shows by hand, and both stay after a reload", async () => {
  let leave = await load();
  await click("Hide: The shop");
  expect([names(), side(), all("main .fold .n")[0]!.textContent]).toEqual([["The door"], ["The door"], "2"]);
  await leave();
  leave = await load();
  expect(names()).toEqual(["The door"]);
  await click("Hidden");
  await click("Show again: The shop");
  await click("Show again: The old");
  await click("Hidden");
  await click("Hide: The door");
  await leave();
  await load();
  expect(JSON.parse(localStorage.getItem("board:hidden")!)).toEqual({ open: false, timeline: false, by: { old: "show", door: "hide" } });
  expect(names()).toEqual(["The old", "The shop"]);
  await click("Hidden");
  expect(names()).toEqual(["The door"]);
});
test("a quiet one that wakes up comes back last, but one hidden by hand stays and says that it needs you", async () => {
  await load();
  await click("Hide: The shop");
  await send("snapshot", board({ updatedAt: at }, { needsYou: [ask] }));
  await pass(400);
  expect(names()).toEqual(["The door", "The old"]);
  expect([all("main .fold .need")[0]?.textContent, all(".side-main .need")[0]?.textContent, document.title]).toEqual(["1 need you", "1", "(1) All workstreams · Workstreams"]);
});
test("Needs you lists a hidden workstream last, and says that it is hidden", async () => {
  localStorage.setItem("board:hidden", JSON.stringify({ open: false, timeline: false, by: { shop: "hide" } }));
  await load("/?view=needs", board({ needsYou: [ask] }, { needsYou: [ask] }));
  expect(all(".needs p").map((e) => e.textContent)).toEqual(["The old", "The shop (hidden)"]);
});
test("a direct link opens a hidden workstream, and the sidebar shows where it is", async () => {
  await load("/w/old");
  expect(all("h1")[0]!.textContent).toBe("The old");
  expect([side(), all(".side [aria-current]")[0]?.textContent]).toEqual([["The shop", "The door", "The old"], expect.stringContaining("The old")]);
  expect(all(".side .fold")[0]!.getAttribute("aria-expanded")).toBe("false");
});
test("when all are hidden the page says so, and still opens the list", async () => {
  await load("/", { ...board(), workstreams: [ws("old", days(9))] });
  expect(all("main .msg")[0]!.textContent).toContain("Every workstream is hidden");
  await click("Hidden");
  expect(names()).toEqual(["The old"]);
});
test("the timeline leaves the hidden ones out of its rows and its counts until they are shown", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const view = { ...viewOf(board()), quiet: new Set(["old"]) }, q = new URLSearchParams(), page = (more = q) => createElement("div", null, createElement(FilterBar, { view, q: more }), createElement(Timeline, { view, lane: null, q: more }));
  const { draw } = await mount(page()), rows = () => [all(".states button")[0]!.textContent, ...all(".tl-lane a").map((e) => e.textContent)];
  act(() => { dispatchEvent(new Event("storage")); });
  expect(rows()).toEqual(["Everything 2", "The shop", "The door"]);
  await draw(page(new URLSearchParams("ws=old")));
  expect([rows(), all(".fold").length]).toEqual([["Everything 1", "The old"], 0]);
  await draw(page());
  await click("Hidden", ".tl");
  expect(rows()).toEqual(["Everything 3", "The shop", "The door", "The old"]);
});

/* Pages */
const many = (n: number, more: (i: number) => Partial<Workstream> = () => ({})): Snapshot => ({ ...snapshot([]), at, workstreams: Array.from({ length: n }, (_, i) => ws(`n${i + 1}`, days(1), more(i + 1))) });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `The n${from + i}`), where = () => all(".side .pager .num")[0]?.textContent;
const visit = (address: string) => act(async () => { history.pushState(null, "", address); dispatchEvent(new PopStateEvent("popstate")); });
test("the shown ones and the hidden ones are cut into pages apart", () => {
  const some = (n: number) => Array.from({ length: n }, () => lane([])), sizes = (...args: Parameters<typeof lanePages>) => lanePages(...args).map((p) => `${p.lanes.length}${p.away ? " hidden" : ""}`);
  expect([sizes(some(19), some(13), false), sizes(some(20), some(13), true), sizes([], some(2), true), sizes([], some(2), false)]).toEqual([["10", "9"], ["10", "10", "10 hidden", "3 hidden"], ["2 hidden"], []]);
  const pages = lanePages(some(19), some(13), true), closed = lanePages(some(19), some(13), false);
  expect([1, 2, 3, 4].map((n) => pageName(pages, n))).toEqual(["", "2", "h1", "h2"]);
  expect(["", "2", "3", "99", "h1", "h2", "h9", "zzz"].map((n) => pageNamed(pages, n))).toEqual([1, 2, 2, 2, 3, 4, 4, 1]);
  expect(["2", "h1"].map((n) => pageNamed(closed, n))).toEqual([2, 1]);
});
test("ten workstreams have no pager, eleven do, and those that need you come first", async () => {
  const leave = await load("/", many(10));
  expect([side(), all(".pager").length]).toEqual([range(1, 10), 0]);
  await leave();
  await load("/", many(11, (i) => (i === 11 ? { needsYou: [ask] } : {})));
  expect([side(), where()]).toEqual([["The n11", ...range(1, 9)], "1 of 2"]);
  await click("Next page", ".side");
  expect(side()).toEqual(["The n10"]);
});
test("the sidebar opens on the page of the open workstream, and goes along to the next one", async () => {
  await load("/w/n25", many(25));
  expect([side(), where()]).toEqual([range(21, 25), "3 of 3"]);
  await visit("/w/n12");
  expect([side(), where()]).toEqual([range(11, 20), "2 of 3"]);
  await click("Previous page", ".side");
  await visit("/w/n12?show=live");
  expect(where()).toBe("1 of 3"); // the reader turned the page, and the same workstream is still open
  await visit("/");
  expect(where()).toBe("1 of 3");
  await visit("/w/n12");
  expect(where()).toBe("2 of 3");
});
test("news keeps the page and its rows, and a list that gets shorter keeps a page that exists", async () => {
  await load("/w/n25", many(25));
  await click("Previous page", ".side");
  await send("snapshot", many(31, (i) => (i === 25 ? { needsYou: [ask] } : {})));
  await pass(400);
  expect([side(), where()]).toEqual([range(11, 20), "2 of 4"]);
  await click("Next page", ".side");
  await click("Next page", ".side");
  await send("snapshot", many(12));
  await pass(400);
  expect([side(), where()]).toEqual([range(11, 12), "2 of 2"]);
});
test("a page of All workstreams and of Needs you is in the address, so Back finds it", async () => {
  await load("/?page=2", many(12));
  expect(names()).toEqual(range(11, 12));
  await click("Previous page");
  expect([names(), location.search]).toEqual([range(1, 10), ""]);
  await click("Next page");
  expect([names(), location.search]).toEqual([range(11, 12), "?page=2"]);
  await send("snapshot", many(12, () => ({ needsYou: [ask] })));
  await visit("/?view=needs&page=99");
  await pass(400);
  expect([all(".needs li").length, all("main .pager .num")[0]?.textContent]).toEqual([2, "2 of 2"]);
});

const both = (shown: number): Snapshot => { const s = many(shown); return { ...s, workstreams: [...s.workstreams, ...Array.from({ length: 12 }, (_, i) => ws(`x${i + 1}`, days(9)))] }; };
test("new workstreams do not change the hidden page that the reader has open", async () => {
  await load("/", both(19));
  await click("Hidden");
  const rows = names();
  expect([rows[0], location.search, all("main .pager .num")[0]!.textContent]).toEqual(["The x1", "?page=h1", "3 of 4, Hidden"]);
  await send("snapshot", both(23));
  await pass(400);
  expect([names(), side(), location.search, all("main .pager .num")[0]!.textContent]).toEqual([rows, rows, "?page=h1", "4 of 5, Hidden"]);
  await visit("/?view=needs");
  await send("snapshot", both(31));
  await pass(400);
  expect([side(), where()]).toEqual([rows, "5 of 6, Hidden"]);
});
test("a page of Needs you follows its questions when new ones come before them", async () => {
  const asks = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ ...ask, text: `Question ${from + i}` })), texts = () => all(".needs button span").map((e) => e.textContent);
  await load("/?view=needs&page=2", board({}, { needsYou: asks(14) }));
  expect(texts()).toEqual(["Question 11", "Question 12", "Question 13", "Question 14"]);
  await send("snapshot", board({}, { needsYou: [...asks(12, 101), ...asks(14)] }));
  await pass(400);
  expect([texts().includes("Question 11"), location.search]).toEqual([true, "?view=needs&page=3"]);
});
test("a second press on the same place takes a hide back, and no other row moves", async () => {
  await load();
  const place = () => all(".all tbody tr").map((e) => e.querySelector(".t-name, p .clip")!.textContent);
  await click("Hide: The shop");
  expect([place(), document.activeElement?.getAttribute("aria-label")]).toEqual([["Hidden: The shop", "The door"], "Undo: The shop"]);
  await act(async () => (document.activeElement as HTMLElement).click());
  expect([place(), document.activeElement?.getAttribute("aria-label"), JSON.parse(localStorage.getItem("board:hidden")!).by]).toEqual([["The shop", "The door"], "Hide: The shop", {}]);
  await click("Hide: The shop", ".side");
  await visit("/?view=needs");
  await visit("/");
  expect(place()).toEqual(["The door"]);
});
test("Undo of Show again gives a quiet workstream back to the rule", async () => {
  await load();
  await click("Hidden");
  await click("Show again: The old");
  await click("Undo: The old");
  expect(JSON.parse(localStorage.getItem("board:hidden")!).by).toEqual({});
});
test("the timeline says when only hidden workstreams match, and shows them", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const old = { tasks: [task("01", "blocked", { id: "old/01" })] }, view = { ...viewOf(board(old)), quiet: new Set(["old"]) };
  const { box } = await mount(createElement("div", null, createElement(Timeline, { view, lane: null, q: new URLSearchParams("state=blocked") })));
  act(() => { dispatchEvent(new Event("storage")); });
  expect(box.querySelector(".msg")!.textContent).toContain("Only hidden workstreams match these filters");
  await click("Show them", ".tl");
  expect([box.querySelector(".msg"), all(".tl-lane a").map((e) => e.textContent)]).toEqual([null, ["The old"]]);
});

test("a link to a hidden page opens nothing when no workstream is hidden, and works when all are", async () => {
  const leave = await load("/?page=h1", many(3));
  expect([names(), location.search, readHidden(localStorage).open]).toEqual([range(1, 3), "", false]);
  await leave();
  await load("/?page=h1", { ...board(), workstreams: [ws("old", days(9))] });
  expect([names(), location.search]).toEqual([["The old"], "?page=h1"]);
});
test("Hidden closed in another tab stays closed", async () => {
  await load("/?page=h1");
  localStorage.setItem("board:hidden", JSON.stringify({ open: false, timeline: false, by: {} }));
  act(() => { dispatchEvent(new Event("storage")); });
  await pass(50);
  expect([names(), location.search, readHidden(localStorage).open]).toEqual([["The shop", "The door"], "", false]);
});
test("Hidden on the timeline leaves the sidebar as it was", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  await load("/?view=timeline", both(19));
  await vi.waitFor(() => expect(all(".tl-lane a")).toHaveLength(19));
  const before = [side(), where()];
  await click("Hidden");
  expect([all(".tl-lane a").length, side(), where()]).toEqual([31, ...before]);
  expect(all(".side .fold")[0]!.getAttribute("aria-expanded")).toBe("false");
});
test("a hidden match that draws no row does not promise one", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const view = { ...viewOf(board({ needsYou: [ask] })), quiet: new Set(["old"]) }; // the question belongs to no task
  const { box } = await mount(createElement(Timeline, { view, lane: null, q: new URLSearchParams("you=1") }));
  act(() => { dispatchEvent(new Event("storage")); });
  expect(box.querySelector(".msg")!.textContent).toContain("Nothing matches these filters");
});
