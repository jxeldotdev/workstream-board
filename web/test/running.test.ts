// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Snapshot, Work } from "../../server/types.ts";
import { App } from "../src/app.tsx";
import { connect } from "../src/data/live.ts";
import { countOf, filtersFrom } from "../src/data/filters.ts";
import { laneWeight, viewOf } from "../src/data/model.ts";
import { nowOf, statusOf } from "../src/data/status.ts";
import { subline, wordOf, workWords } from "../src/data/words.ts";
import { lineOf } from "../src/map/plan-card.tsx";
import { openingPage, pagesOf } from "../src/map/plan-pages.ts";
import { mount, pass, send, serve } from "./dom.ts";
import { agent, lane, snapshot, task } from "./make.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z"), ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const work = (is: Work["is"], by: Work["by"], hours = 16): Work => ({ is, by, since: ago(hours) });
const over = (id: string, hours = 16) => agent(id, { status: "done", lastAt: ago(hours) });
const only = (...args: Parameters<typeof lane>) => lane(...args).tasks[0]!;
const all = filtersFrom(new URLSearchParams());

test("a task says Running only while somebody is at work on it", () => {
  const says = (...args: Parameters<typeof lane>) => { const t = only(...args); return [wordOf(t), subline(t, NOW)]; };
  expect(says([task("01", "building", { agentIds: ["a"] })], {}, [agent("a")])).toEqual(["Running", "Running"]);
  expect(says([task("01", "building", { agentIds: ["a"] })], {}, [over("a")])).toEqual(["Stopped", "Stopped 16 h ago"]);
  expect(says([task("01", "building")], { planAt: ago(50) })).toEqual(["Stopped", "Stopped 2 days ago"]);
  expect(says([task("01", "building")], { planAt: ago(0.1) })).toEqual(["Not known", "Not known who has it"]);
  expect(says([task("01", "building")], {}, [agent("lead")])).toEqual(["Not known", "Not known who has it"]);
  expect(says([task("01", "ready", { agentIds: ["a"] })], {}, [agent("a")])[0]).toBe("Running");
});
test("a finished task keeps its state, and says that an agent is still at work", () => {
  const story = { ...agent("a").story, now: "Fixing the last review note." }, now = { stateText: "merged to main", proof: "tests pass", agentIds: ["a"] };
  const t = only([task("01", "main", now)], {}, [agent("a", { story })]), then = only([task("01", "main", now)], {}, [over("a")]);
  expect([t.stands, wordOf(t), subline(t, NOW), lineOf(t, NOW)]).toEqual(["main", "On main, agent at work", "On main, agent at work", { who: "a", line: "Fixing the last review note." }]);
  expect(workWords(t, false, NOW)).toBe("The plan says “merged to main”, and an agent is still at work on it.");
  expect([wordOf(then), lineOf(then, NOW), workWords(then, false, NOW)]).toEqual(["On main", { who: "", line: "tests pass" }, null]);
  const l = lane([task("01", "main", now), task("02", "done")], {}, [agent("a")]);
  expect((["building", "done"] as const).map((s) => countOf([l], s, all))).toEqual([1, 2]);
});
test("the words of the plan stand where the state says too little", () => {
  const t = (state: "building" | "done", stateText: string) => only([task("01", state, { stateText })]);
  expect([wordOf(t("done", "deferred (second round)")), wordOf(t("done", "folded into C4")), wordOf(t("done", "done"))]).toEqual(["Deferred", "Folded", "Done"]);
  expect([wordOf(t("building", "rounds 2 and 4 walked")), subline(t("building", "rounds 2 and 4 walked"), NOW)]).toEqual(["Not known", "Rounds 2 and 4 walked"]);
  expect(lineOf(t("done", "deferred (second round)"), NOW).line).toBe("deferred (second round)");
  expect([workWords(t("done", "done (1a2b3c, not merged)"), false, NOW), lineOf(t("done", "done (1a2b3c)"), NOW).line]).toEqual([null, ""]);
  expect(workWords(only([task("01", "blocked", { stateText: "blocked by 02", agentIds: ["a"] })], {}, [agent("a")]), false, NOW)).toBe("The plan says “blocked by 02”.");
  expect(workWords(t("building", "server half merged"), false, NOW)).toContain("The plan says “server half merged”.");
});
test("a machine that stopped sending leaves it open whether its task runs", () => {
  const data = snapshot([task("01", "building", { agentIds: ["a"], work: { ...work("unknown", "away"), machine: "mac" } })], {}, [agent("a", { machine: "mac" })]);
  const t = viewOf({ ...data, machines: [{ name: "desktop", kind: "here", ok: true, heardAt: null, note: "" }, { name: "mac", kind: "computer", ok: false, heardAt: null, note: "" }] }).lanes[0]!.tasks[0]!;
  expect([t.look, subline(t, NOW)]).toEqual(["unknown", "Not known, mac is away"]);
  // A lead without a task was on that machine, so no agent of the task tells its name.
  const led = lane([task("01", "building", { work: { ...work("unknown", "away"), machine: "mac" } }), task("02", "building", { work: work("stopped", "plan") })]);
  expect([subline(led.tasks[0]!, NOW), workWords(led.tasks[0]!, false, NOW), statusOf(led).word, nowOf(led)]).toEqual(["Not known, mac is away", expect.stringContaining("but mac stopped sending"), "Not known", expect.not.stringContaining("Nobody is at work")]);
});
test("a task of a part plan tells that the lead of the whole plan is at work", async () => {
  const data = snapshot([task("01", "building", { work: work("unknown", "others") })], { partOf: "top" }), [part] = data.workstreams;
  const all = { ...data, agents: [agent("lead", { workstreamId: "top" })], workstreams: [{ ...part!, id: "top", partOf: null, tasks: [], agentIds: ["lead"] }, part!] };
  await show("/w/ws?open=task:ws/01", all);
  expect(document.querySelector(".win-who")?.textContent).toContain("Somebody is at work on the plan, and the board cannot tell on which task.");
});
test("a workstream is stopped when work was started and nobody is at work", () => {
  const still = lane([task("01", "building", { agentIds: ["a"] }), task("02", "review")], { now: "Testing a declined card." }, [over("a")]);
  expect([statusOf(still).word, nowOf(still)]).toEqual(["Stopped", "Nobody is at work now. Last news: Testing a declined card."]);
  const asked = lane([task("01", "building"), task("02", "ready")], { needsYou: [{ text: "Review #7", taskId: null, gate: null, agentId: null, url: null, since: null }] });
  expect([statusOf(asked).word, nowOf(asked)]).toEqual(["Needs you", "Nobody is at work now. “Task 02” can start."]);
  const busy = lane([task("01", "building", { agentIds: ["a"] }), task("02", "ready")], {}, [over("a"), agent("b")]);
  expect(statusOf(busy).word).toBe("Running");
  expect(statusOf(lane([task("01", "building")], { planAt: ago(0.1) })).word).toBe("Not known");
  expect([busy, still, lane([task("01", "ready")]), lane([task("01", "main")])].map(laneWeight)).toEqual([1, 2, 3, 4]);
});
test("the filters count what runs and what stopped apart", () => {
  const l = lane([task("01", "building", { agentIds: ["a"] }), task("02", "building", { agentIds: ["b"] }), task("03", "building", { stateText: "both ready" })], {}, [over("a"), agent("b", { taskId: "ws/02" })]);
  expect((["building", "stopped"] as const).map((s) => countOf([l], s, all))).toEqual([1, 1]);
});
test("a long plan opens where work stopped before it opens where work can start", () => {
  const many = (from: number, to: number, stage: number, state: "ready" | "building") => Array.from({ length: to - from + 1 }, (_, i) => task(String(from + i).padStart(2, "0"), state, { stage }));
  expect(openingPage(pagesOf(lane([...many(1, 15, 1, "ready"), ...many(16, 30, 2, "building")])))).toBe("2");
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  serve(() => []);
  localStorage.clear();
});
async function show(address: string, data: Snapshot) {
  history.replaceState(null, "", address);
  act(() => void dispatchEvent(new PopStateEvent("popstate")));
  await mount(createElement(App));
  act(connect);
  await send("snapshot", data);
  await pass(100);
}
test("stopped tasks stand in one fold under what needs you, and do not count there", async () => {
  await show("/?view=needs", snapshot(Array.from({ length: 23 }, (_, i) => task(String(i + 1).padStart(2, "0"), "building")), { planAt: ago(50) }));
  const main = () => document.querySelector("main")!, fold = () => main().querySelector<HTMLElement>(".fold")!;
  expect([main().textContent!.includes("Nothing needs you"), fold().textContent, document.querySelector(".side .need")]).toEqual([true, expect.stringMatching(/^Stopped.*23$/), null]);
  expect(main().querySelectorAll(".needs li")).toHaveLength(0);
  await act(async () => fold().click());
  await pass(50);
  expect(main().querySelectorAll(".needs li")).toHaveLength(10);
  expect(main().querySelector('[data-open="task:ws/01"]')).not.toBeNull();
});
test("the page changes when an agent stops, without a change of the plan", async () => {
  const data = (a: ReturnType<typeof agent>) => snapshot([task("01", "building", { agentIds: ["a"] })], {}, [a]);
  await show("/w/ws", data(agent("a", { taskId: "ws/01" })));
  const card = () => document.querySelector('[data-open="task:ws/01"]')!.getAttribute("aria-label");
  expect(card()).toContain("Running");
  await send("snapshot", data(over("a")));
  await pass(50);
  expect(card()).toContain("Stopped");
});
