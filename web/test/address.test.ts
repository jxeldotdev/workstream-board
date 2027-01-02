import { expect, test } from "vitest";
import type { Activity } from "../../server/types.ts";
import { countOf, filtersFrom, laneMatches, narrows, taskMatches } from "../src/data/filters.ts";
import { planLink, safeUrl, tmuxCommand, withoutHead } from "../src/data/links.ts";
import { viewOf } from "../src/data/model.ts";
import { newAddress } from "../src/old-address.ts";
import { routeFrom, withOpen } from "../src/route.ts";
import { placeOf } from "../src/parts/who.tsx";
import { act, doing, duration, model, stopped } from "../src/data/words.ts";
import { agent, lane, snapshot, task } from "./make.ts";

const from = (s: string) => filtersFrom(new URLSearchParams(s));

test("filters come from the address, and a wrong value means no filter", () => {
  expect(from("ws=a&state=blocked&you=1")).toEqual({ account: "", machine: "", ws: "a", state: "blocked", you: true });
  expect(narrows(from("state=nonsense&you=yes"))).toBe(false);
});
test("filters find tasks by state and workstream", () => {
  const l = lane([task("01", "main"), task("02", "building")]), [done, busy] = l.tasks;
  expect([taskMatches(done!, from("state=done")), taskMatches(busy!, from("state=done"))]).toEqual([true, false]);
  expect((["all", "done", "blocked"] as const).map((s) => countOf([l], s, from("")))).toEqual([2, 1, 0]);
  expect([laneMatches(l, from("state=done")), laneMatches(l, from("state=blocked")), laneMatches(l, from("ws=other"))]).toEqual([true, false, false]);
});
test("filters find work by account and machine", () => {
  const l = lane([task("01", "building", { agentIds: ["a"] }), task("02", "building", { agentIds: ["b"] })], {}, [agent("a", { machine: "Mac" }), agent("b", { account: { name: "personal", email: null } })]);
  expect(l.tasks.map((t) => taskMatches(t, from("machine=Mac")))).toEqual([true, false]);
  expect(l.tasks.map((t) => taskMatches(t, from("account=personal&machine=desktop")))).toEqual([false, true]);
  expect([countOf([l], "building", from("machine=Mac")), laneMatches(l, from("machine=Cloud"))]).toEqual([1, false]);
});
test("the machine shows only when there is more than one", () => {
  const on = (...names: string[]) => {
    const s = snapshot([], {}, names.map((machine, i) => agent(`a${i}`, { machine })));
    s.machines = [...new Set(names)].map((name) => ({ name, kind: "computer", ok: true, heardAt: null }) as (typeof s.machines)[number]);
    return Object.values(viewOf(s).agents).map(placeOf);
  };
  expect([on("vm", "vm"), on("vm", "Mac")]).toEqual([["default", "default"], ["default, vm", "default, Mac"]]);
});
test("the address names the page, and an unknown one is not the first page", () => {
  const page = (path: string, search = "") => { const r = routeFrom(path, search); return r.id ? `${r.page} ${r.id}` : r.page; };
  expect([page("/"), page("/", "?view=needs"), page("/", "?view=zzz"), page("/w/a%20b"), page("/x"), page("/w/%E0")]).toEqual(["all", "needs", "all", "workstream a b", "lost", "lost"]);
});
test("another page keeps only the open window", () => {
  const q = new URLSearchParams("open=task:ws/01&kind=shot&show=live");
  expect([withOpen("/w/ws", q), withOpen("/?view=needs", q), withOpen("/", new URLSearchParams("kind=shot"))]).toEqual(["/w/ws?open=task:ws/01", "/?view=needs&open=task:ws/01", "/"]);
});
test.each([
  ["/?view=map", "/"], ["/?view=live&kind=shot&log=1", "/?kind=shot"], ["/?view=live&full=live&agent=a", "/"], ["/?view=live&kind=blocked", "/?kind=asked"], ["/?feed=shots", "/?kind=shot"],
  ["/?you=1", "/?view=needs"], ["/?ws=shop", "/w/shop"], ["/?full=shop", "/w/shop?full=plan"], ["/w/shop?view=live&open=task:shop/01", "/w/shop?open=task:shop/01"],
  ["/w/shop?view=timeline", "/?view=timeline&ws=shop"], ["/?view=timeline&q=map&zoom=day", "/?view=timeline&zoom=day"], ["/w/shop?doc=plan.md", "/w/shop?open=ws:shop&doc=plan.md"],
])("the old address %s leads to %s", (old, now) => {
  const to = (a: string) => { const u = new URL(a, "http://b"); return newAddress(u.pathname, u.search); };
  expect(to(old)).toBe(now);
  expect(to(now)).toBeNull();
});
test("an address of today stays as it is", () => {
  for (const a of ["/", "/?kind=shot&show=live", "/?page=2", "/?page=h1", "/?view=needs&page=2", "/?view=needs&stopped=1", "/?view=agents&open=agent:a", "/?view=timeline&ws=a&full=a&you=1", "/w/a?full=plan&open=task:a/01"]) { const u = new URL(a, "http://b"); expect(newAddress(u.pathname, u.search)).toBeNull(); }
});
test("an agent on a machine that went quiet does not count as running", () => {
  const s = snapshot([task("01", "building", { agentIds: ["a"] })], {}, [agent("a", { machine: "Mac" }), agent("b", { machine: "Mac", status: "done" })]);
  s.machines = [{ name: "Mac", kind: "computer", ok: false, heardAt: null } as (typeof s.machines)[number]];
  const v = viewOf(s);
  expect([v.agents.a!.status, v.agents.b!.status, v.lanes[0]!.tasks[0]!.away]).toEqual(["stale", "done", "Mac"]);
});
test("an agent's line says what stops it, else what it does, and never a command", () => {
  const story = { goal: "", now: "Writes the last test.", blocked: null, needsYou: false, at: null, from: "summary" as const }, a = agent("a", { story, now: { at: "", kind: "tool", label: "Bash", detail: "npm test" } });
  expect([stopped(a), doing(a, 0)]).toEqual(["", "Writes the last test."]);
  expect(doing({ ...a, story: { ...story, blocked: "The login is refused." } }, 0)).toBe("Blocked: The login is refused.");
  expect(doing({ ...a, status: "waiting", question: "Merge now?", story: { ...story, needsYou: true } }, 0)).toBe("Asks: Merge now?");
  expect(doing({ ...a, status: "waiting", story: { ...story, needsYou: true, blocked: "It asks you: Merge now?" } }, 0)).toBe("Asks: Merge now?");
  expect(doing({ ...a, story: { ...story, now: "" } }, 0)).toBe("At work");
  expect(act({ at: "", kind: "text", label: "Says", detail: "**All pushed.** See `plan-tool`." }, "now").rest).toBe("All pushed. See plan-tool.");
  expect(doing({ ...a, status: "idle", story: { ...story, needsYou: true, blocked: "It waits for you: Approve the plan." } }, 0)).toBe("Waits on you: Approve the plan.");
});
test("only web, mail and in-page links are allowed", () => {
  expect(["https://a.b/c", "mailto:a@b.c", "#part"].map(safeUrl)).toEqual(["https://a.b/c", "mailto:a@b.c", "#part"]);
  for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "file:///etc/passwd", "vbscript:x", "//evil.example", "/api", "", null]) expect(safeUrl(bad)).toBeNull();
});
test("links between plan files open the task or the file", () => {
  expect(planLink("tickets/03-build-it.md")).toEqual({ task: "03" });
  expect(["tickets/R1-look.md", "./tickets/24a-fix.md#why", "24a-fix.md", "R1-look.md"].map(planLink)).toEqual([{ task: "R1" }, { task: "24a" }, { task: "24a", doc: "24a-fix.md" }, { task: "R1", doc: "R1-look.md" }]);
  expect(["tickets/R1.md", "tickets/24a.md#why", "24a.md"].map(planLink)).toEqual([{ task: "R1" }, { task: "24a" }, { task: "24a", doc: "24a.md" }]);
  expect(["tickets/overview.md", "tickets/12345678-x.md"].map(planLink)).toEqual([{ doc: "tickets/overview.md" }, { doc: "tickets/12345678-x.md" }]);
  expect(planLink("../plan.md#tasks")).toEqual({ doc: "plan.md" });
  expect(planLink("research/2024-facts.md")).toEqual({ doc: "research/2024-facts.md" });
  expect(planLink("src/main.ts")).toBeNull();
  expect(withoutHead("# Title\n\nDepends on: 01\nVerify: run it")).toBe("Verify: run it");
});
test("activity reads as plain words", () => {
  const did = (label: string, detail: string, kind: Activity["kind"] = "tool") => act({ at: "", kind, label, detail }, "past");
  expect(did("Edit", "page.tsx")).toEqual({ verb: "Edited", rest: "page.tsx", code: true });
  expect(did("Bash", "Run the unit tests").verb).toBe("");
  expect(did("Brief", "Build /home/me/plans/shop/01-cart.md now", "prompt").rest).toBe("Build 01-cart.md now");
  expect(did("Says", "See https://a.b/c/d/e", "text").rest).toBe("See https://a.b/c/d/e");
  expect([model("claude-opus-5-6"), duration(59_000), duration(3_600_000), duration(172_800_000)]).toEqual(["opus-5.6", "seconds", "1 h", "2 days"]);
});
test("the command for a tmux session gives its name to the shell as one plain word", () => {
  expect(["my work:0.1", "a'b; $(id):0.0"].map(tmuxCommand)).toEqual(["tmux switch-client -t 'my work:0.1'", "tmux switch-client -t 'a'\\''b; $(id):0.0'"]);
});
