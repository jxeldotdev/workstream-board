// @vitest-environment happy-dom
import { act, createElement } from "react";
import { expect, test } from "vitest";
import type { Agent, PullRequest } from "../../server/types.ts";
import { PullRequests } from "../src/pages/pull-requests.tsx";
import { AgentList, AgentRows, busyFirst, withParent } from "../src/parts/agents.tsx";
import { TaskList } from "../src/parts/task.tsx";
import { mount } from "./dom.ts";
import { agent, lane, task } from "./make.ts";

const list = (n: number, more: (i: number) => Partial<Agent> = () => ({})) => Array.from({ length: n }, (_, i) => agent(`a${i}`, { lastAt: `2026-01-01T00:${String(59 - i).padStart(2, "0")}:00Z`, ...more(i) }));
const names = (box: Element) => [...box.querySelectorAll(".who")].map((e) => e.textContent), text = (box: Element) => [...box.querySelectorAll(".pager .mono")].map((e) => e.textContent);
const next = (box: Element) => act(async () => box.querySelector<HTMLElement>('[aria-label="Next page"]')!.click());

test("each group of agents has its own pages, and new data keeps them", async () => {
  const all = [...list(45, () => ({ status: "done" })), agent("now")], { box, draw } = await mount(createElement(AgentList, { agents: all }));
  expect([text(box), names(box).length]).toEqual([["1 of 3"], 21]);
  await next(box);
  await draw(createElement(AgentList, { agents: [...all, agent("new", { status: "done", lastAt: "2026-01-02T00:00:00Z" })] }));
  expect([text(box), names(box)[1]]).toEqual([["2 of 3"], "a19"]);
});

test("a page of a family starts with the agent that started it, and families at work come first", async () => {
  const kids = list(30, () => ({ status: "done", parentId: "lead" })), all = [agent("other", { status: "done" }), agent("lead", { status: "done" }), ...kids];
  const { box } = await mount(createElement(AgentRows, { agents: all, label: "Agents" }));
  await next(box);
  expect(names(box).slice(0, 2)).toEqual(["lead", "a18"]);
  expect(busyFirst([...all, agent("k", { parentId: "lead" })], new Set(["k"])).slice(0, 3).map((a) => a.id)).toEqual(["lead", "k", "other"]);
  expect(withParent([], [])).toEqual([]);
});

test("a long list of tasks has pages, and a short one has none", async () => {
  const tasks = lane(Array.from({ length: 16 }, (_, i) => task(String(i)))).tasks, long = await mount(createElement(TaskList, { tasks, label: "Then" })), short = await mount(createElement(TaskList, { tasks: tasks.slice(0, 10), label: "Then" }));
  expect([long.box.querySelectorAll("li").length, text(long.box), text(short.box)]).toEqual([10, ["1 of 2"], []]);
});

test("merged pull requests have pages, and a filter starts at the first one", async () => {
  const pr = (n: number): PullRequest => ({ key: `r#${n}`, repo: "o/r", number: n, title: `Change ${n}`, url: `https://github.com/o/r/pull/${n}`, state: "merged", checks: "none", review: "unknown", mergedAt: null, updatedAt: null, branch: null }) as PullRequest;
  const { box } = await mount(createElement(PullRequests, { lane: lane([], { prs: Array.from({ length: 40 }, (_, i) => pr(i + 1)) }), group: null }));
  await next(box);
  expect([text(box), box.querySelector(".pr-t")!.textContent]).toEqual([["2 of 3"], "Change 25"]);
  const input = box.querySelector("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "change"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(text(box)).toEqual(["1 of 3"]);
});

test("agents that finish do not take the rows away from who reads a later page", async () => {
  const done = list(45, () => ({ status: "done" })), { box, draw } = await mount(createElement(AgentList, { agents: done }));
  await next(box);
  const top = names(box)[0]!;
  await draw(createElement(AgentList, { agents: [...done, ...Array.from({ length: 25 }, (_, i) => agent(`n${i}`, { status: "done", lastAt: `2026-01-02T00:${10 + i}:00Z` }))] }));
  expect(names(box)).toContain(top);
  expect(text(box)).toEqual(["3 of 4"]);
});
