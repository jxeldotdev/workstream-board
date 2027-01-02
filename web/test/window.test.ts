// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Snapshot } from "../../server/types.ts";
import { mount, pass, send, serve } from "./dom.ts";
import { agent, snapshot, task } from "./make.ts";
import { App } from "../src/app.tsx";
import { connect } from "../src/data/live.ts";
import { openTarget } from "../src/route.ts";
import { viewOf } from "../src/data/model.ts";
import { whoWords } from "../src/window/details.tsx";
import { ShotDialog } from "../src/ui/shots.tsx";

const board = (more: Partial<Snapshot> = {}) => ({ ...snapshot([task("01", "building", { agentIds: ["a", "b"] }), task("02", "ready"), task("03", "main")], { summary: "People pay on one page." }, [agent("a", { taskId: "ws/01" }), agent("b", { taskId: "ws/01" })]), ...more });
const size = (w: number, h: number) => {
  Object.defineProperty(document.documentElement, "clientWidth", { value: w, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
  act(() => void dispatchEvent(new Event("resize")));
};
const win = () => document.querySelector<HTMLElement>(".win"), named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const row = (key: string) => document.querySelector<HTMLElement>(`[data-open="${key}"]`)!;
const press = (el: HTMLElement) => act(async () => { el.focus(); el.click(); });
const type = (el: Element, key: string, more: KeyboardEventInit = {}) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
const tab = (name: string) => [...win()!.querySelectorAll<HTMLElement>(".win-tabs button")].find((b) => b.textContent!.toLowerCase().includes(name))!;
// React draws only when each act ends, so this waits in short steps.
const until = (there: () => unknown) => vi.waitFor(async () => { await pass(20); if (!there()) throw new Error("not loaded"); }, 4000);
async function show(address: string, data = board()) {
  history.replaceState(null, "", address);
  act(() => void dispatchEvent(new PopStateEvent("popstate")));
  const page = await mount(createElement(App));
  act(connect);
  await send("snapshot", data);
  await pass(50);
  return page;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  serve((url) => (/\/story\?/.test(url) ? [] : { docs: [] }));
  Object.defineProperty(document, "fonts", { value: Object.assign(new EventTarget(), { load: async () => [], ready: Promise.resolve() }), configurable: true });
  localStorage.clear();
  size(1440, 1000);
});

test("a press opens the window, the next press uses the same one, and the page behind stays", async () => {
  await show("/w/ws");
  await press(row("task:ws/01"));
  expect(win()?.querySelector("h2")?.textContent).toBe("Task 01");
  expect(document.activeElement).toBe(win()!.querySelector("h2"));
  await press(row("task:ws/02"));
  expect(document.querySelectorAll(".win")).toHaveLength(1);
  expect(win()?.querySelector("h2")?.textContent).toBe("Task 02");
  expect(document.querySelector("[inert]")).toBeNull();
});
test("Escape closes the window and gives the focus back to the row", async () => {
  await show("/w/ws");
  await press(row("task:ws/02"));
  await type(document.activeElement!, "Escape");
  await pass(50);
  expect(win()).toBeNull();
  expect(location.search).not.toContain("open=");
  expect(document.activeElement).toBe(row("task:ws/02"));
});
test("the keyboard moves the window and changes its size, and its place is kept", async () => {
  await show("/w/ws?open=task:ws/01");
  const grip = win()!.querySelector(".win-grip")!, start = { ...win()!.style };
  await type(grip, "ArrowLeft");
  await type(grip, "ArrowUp", { shiftKey: true });
  expect(parseFloat(win()!.style.left)).toBe(parseFloat(start.left) - 24);
  expect(parseFloat(win()!.style.height)).toBe(parseFloat(start.height) + 24);
  const now = win()!.style.cssText;
  await press(named("Close"));
  await press(row("task:ws/02"));
  expect(win()!.style.cssText).toBe(now);
});
test("one button makes it large and small again", async () => {
  await show("/w/ws?open=task:ws/01");
  const small = win()!.style.cssText;
  await press(named("Make it larger"));
  expect(parseFloat(win()!.style.width)).toBeGreaterThan(1000);
  await press(named("Make it smaller"));
  expect(win()!.style.cssText).toBe(small);
});
test("on a phone it is a sheet, and the page is out of reach only when the sheet covers it", async () => {
  size(390, 844);
  await show("/w/ws?open=task:ws/01");
  expect(win()!.className).toContain("sheet");
  expect(document.querySelector("[inert]")).toBeNull();
  await press(named("Make it larger"));
  expect(document.querySelector("[inert] main")).not.toBeNull();
  expect(win()!.closest("[inert]")).toBeNull();
});
test("a link to a document opens it in the window of its plan", () => {
  const l = viewOf(board()).lanes[0]!;
  history.replaceState(null, "", "/w/ws?view=live&open=task:ws/01");
  act(() => void openTarget(l, { doc: "research/a b.md" }));
  expect(location.pathname + location.search).toBe("/w/ws?view=live&open=ws:ws&doc=research/a+b.md");
});
test("a link to a task opens it, and a document with a name like a task still opens", () => {
  const l = viewOf(board()).lanes[0]!;
  history.replaceState(null, "", "/w/ws");
  act(() => void openTarget(l, { task: "02", doc: "02-ready.md" }));
  expect(location.search).toBe("?open=task:ws/02");
  act(() => void openTarget(l, { task: "v2", doc: "v2-design.md" }));
  expect(location.search).toBe("?open=ws:ws&doc=v2-design.md");
  expect(openTarget(l, { task: "77" })).toBe(false);
});
test("the same question from two agents shows twice, with no error", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {}), ask = (agentId: string) => ({ text: "May I?", agentId, taskId: null, gate: null, url: null, since: null });
  const data = board();
  data.workstreams[0]!.needsYou = [ask("a"), ask("b")] as never;
  await show("/?view=needs", data);
  expect(document.querySelectorAll(".needs button")).toHaveLength(2);
  expect(error.mock.calls.flat().join(" ")).not.toContain("same key");
  error.mockRestore();
});
test("the arrow keys go on after the last screenshot", async () => {
  const shots = ["1", "2"].map((id) => ({ id, workstreamId: "ws", taskId: null, agentId: null, caption: id, at: "2026-01-01T00:00:00Z", width: 1, height: 1 })), moves: string[] = [];
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  await mount(createElement(ShotDialog, { id: "2", shots, agents: {}, onMove: (id: string) => void moves.push(id), onClose: () => {} }));
  const next = named("Next screenshot") as HTMLButtonElement;
  expect(next.disabled).toBe(false);
  await press(next);
  await type(next, "ArrowLeft");
  expect(moves).toEqual(["1"]);
});
test("one step back closes the window, also after three tasks, and a loaded address does not leave the board", async () => {
  await show("/w/ws");
  const steps = history.length;
  for (const nn of ["01", "02", "01"]) await press(row(`task:ws/${nn}`));
  expect(history.length).toBe(steps + 1);
  await show("/w/ws?open=task:ws/01");
  await press(named("Close"));
  expect([location.pathname, location.search]).toEqual(["/w/ws", ""]);
});
test("a press that gives no focus still brings the focus back to the row", async () => {
  await show("/w/ws");
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => row("task:ws/02").click());
  await type(document.body, "Escape");
  await pass(50);
  expect((document.activeElement as HTMLElement).dataset.open).toBe("task:ws/02");
});
test("a blocked agent has the same mark in the window as on the board", async () => {
  const data = board();
  data.agents[0]!.story.blocked = "The test machine is full.";
  await show("/w/ws?open=task:ws/01", data);
  await press(tab("agent"));
  await until(() => win()!.querySelector(".st-agent"));
  expect(win()!.querySelectorAll(".st-agent .dot.stuck")).toHaveLength(1);
});
test("a task opens on its spec, and the other tab shows the agent that works on it", async () => {
  serve((url) => (/\/tasks\/01$/.test(url) ? { markdown: "Build the pay page.", file: "01.md" } : /\/story\?/.test(url) ? [] : { docs: [] }));
  const data = { ...snapshot([task("01", "building", { agentIds: ["a"], hasDoc: true })], {}, [agent("a", { taskId: "ws/01" })]) };
  await show("/w/ws?open=task:ws/01", data);
  await until(() => win()!.textContent!.includes("Build the pay page."));
  expect(win()!.querySelector(".st")).toBeNull();
  expect(tab("agent").querySelector(".dot.working")).not.toBeNull();
  await press(tab("agent"));
  await until(() => win()!.querySelector(".st"));
  expect(win()!.querySelector('[data-open="agent:a"]')).not.toBeNull();
  await press(tab("spec"));
  await until(() => win()!.textContent!.includes("Build the pay page."));
});
test("the spec says what blocks the task, also when its agent says it too", async () => {
  const data = snapshot([task("01", "building"), task("02 < 01", "blocked", { blockedBy: ["01"], agentIds: ["a"] })], {}, [agent("a", { taskId: "ws/02" })]);
  data.agents[0]!.story.blocked = "Task 01 is not ready.";
  await show("/w/ws?open=task:ws/02", data);
  await until(() => win()!.textContent!.includes("It can go on when"));
});
test("a task without an agent names the agents at work on its plan", async () => {
  await show("/w/ws?open=task:ws/01", snapshot([task("01", "building")], {}, [agent("free"), agent("old", { status: "done" })]));
  await press(tab("agent"));
  await until(() => win()!.querySelector('[data-open="agent:free"]'));
  expect(win()!.querySelector('[data-open="agent:old"]')).toBeNull();
});

const crew = (n: number, more: (i: number) => object = () => ({})) => Array.from({ length: n }, (_, i) => agent(`k${i}`, { taskId: "ws/01", status: "done", startedAt: `2026-01-01T00:${10 + i}:00Z`, lastAt: `2026-01-01T01:${10 + i}:00Z`, ...more(i) }));
const crewBoard = (agents: ReturnType<typeof crew>, state: "building" | "ready" | "main" = "building") => snapshot([task("01", state, { agentIds: agents.filter((a) => a.taskId === "ws/01").map((a) => a.id) }), task("02", "ready")], {}, agents);
const told = () => [...win()!.querySelectorAll(".st-agent")].map((e) => `${e.querySelector("b")!.textContent}${e.classList.contains("open") ? " open" : ""}`);
test("the Agent tab starts with the agent at work, on page 1 and unfolded", async () => {
  await show("/w/ws?open=task:ws/01", crewBoard(crew(17, (i) => (i === 3 ? { status: "working" } : i === 5 ? { status: "waiting" } : {}))));
  await press(tab("agent"));
  await until(() => win()!.querySelector(".st-agent"));
  expect(told().slice(0, 4)).toEqual(["k3 open", "k5", "k16", "k15"]);
  expect(win()!.querySelector(".pager .mono")!.textContent).toBe("1 of 3");
});
test("the agent that is read stays open and in sight when others get another task, finish or start", async () => {
  const all = crew(17);
  await show("/w/ws?open=task:ws/01", crewBoard(all));
  await press(tab("agent"));
  await until(() => win()!.querySelector(".st-agent"));
  await press(win()!.querySelector<HTMLElement>('[aria-label="Next page"]')!);
  await press([...win()!.querySelectorAll<HTMLElement>(".st-agent h4 button")][0]!);
  expect(told()[0]).toBe("k8 open");
  const before = told();
  await send("snapshot", crewBoard([...all.map((a) => (a.id === "k16" ? { ...a, taskId: "ws/02", turns: [{ taskId: "ws/01", from: "2026-01-01T00:00:00Z" }] as never } : a.id === "k2" ? { ...a, status: "working" as const } : a)), agent("new", { taskId: "ws/01", status: "working" })]));
  await pass(50);
  expect(told()).toEqual(before);
  await send("snapshot", crewBoard(all.filter((a) => !["k16", "k15", "k14", "k13", "k12", "k11", "k10", "k9"].includes(a.id)))); // they are gone from the board
  await pass(50);
  expect(told()).toContain("k8 open");
});
test("the Agent tab says what the board knows about who is at work, and what it does not know", () => {
  const now = Date.parse("2026-01-01T02:10:00Z"), stopped = crew(1);
  const words = (state: "building" | "ready" | "main", agents: ReturnType<typeof crew>, near: number) => whoWords(viewOf(crewBoard([...agents, ...Array.from({ length: near }, (_, i) => agent(`n${i}`))], state)).lanes[0]!.tasks[0]!, near, now);
  expect(words("building", [], 2)).toBe("The plan says “building”, but it has no agent that the board knows. Somebody is at work on the plan, and the board cannot tell on which task.");
  expect(words("building", [], 0)).toBe("Nobody is at work on it now, as far as the board can see. The plan says “building”.");
  expect(words("building", stopped, 0)).toBe("Nobody is at work on it now. The plan says “building”.");
  expect(words("building", crew(1, () => ({ status: "working" })), 3)).toBeNull();
  expect(words("ready", [], 0)).toBe("No agent is at work on this task now.");
  expect(words("main", stopped, 3)).toBeNull();
});
test("the window of a stopped task says so at the top, on both tabs", async () => {
  await show("/w/ws?open=task:ws/01", crewBoard(crew(2)));
  await until(() => win()!.querySelector(".win-who"));
  expect(win()!.querySelector(".win-state")!.textContent).toMatch(/^Stopped .* ago/);
  expect(win()!.textContent).not.toContain("Running");
  await press(tab("agent"));
  expect(win()!.querySelector(".win-who")!.textContent).toContain("Nobody is at work on it now.");
});
test("the agent that starts while the tab is open stays open when the next one starts, and a closed one stays closed", async () => {
  const busy = (id: string) => agent(id, { taskId: "ws/01", status: "working" });
  await show("/w/ws?open=task:ws/01", crewBoard([]));
  await press(tab("agent"));
  await send("snapshot", crewBoard([busy("a")]));
  await until(() => win()!.querySelector('[data-open="agent:a"]'));
  await send("snapshot", crewBoard([busy("a"), busy("b")]));
  await until(() => win()!.querySelector(".st-agent"));
  expect(told()).toEqual(["a open", "b"]);
  await press(win()!.querySelector<HTMLElement>(".st-agent h4 button")!);
  await send("snapshot", crewBoard([busy("a"), busy("b"), busy("c")]));
  await pass(50);
  expect(told()).toEqual(["a", "b", "c"]);
});

test("a picture that cannot be shown says why in its place", async () => {
  const shot = { id: "s1", workstreamId: "ws", taskId: null, agentId: null, caption: "The map", at: new Date().toISOString(), width: 10, height: 10 };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "This picture is not in the bucket any more." }), { status: 404 }));
  await mount(createElement(ShotDialog, { id: "s1", shots: [shot], agents: {}, onMove() {}, onClose() {} }));
  await act(async () => void document.querySelector("dialog img")!.dispatchEvent(new Event("error")));
  await until(() => document.querySelector("dialog")!.textContent!.includes("not in the bucket any more"));
  expect(document.querySelector("dialog img")).toBeNull();
});
