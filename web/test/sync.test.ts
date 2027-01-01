// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { syncShown } from "../../server/sync-shown.ts";
import type { Held, SyncStatus } from "../../server/sync/types.ts";
import { App } from "../src/app.tsx";
import { connect } from "../src/data/live.ts";
import { confirmOf, keepOf, needWords, releaseOf, rowsOf, visible } from "../src/data/sync.ts";
import { mount, pass, send, serve } from "./dom.ts";
import { snapshot, task } from "./make.ts";
import type { Snapshot } from "../../server/types.ts";

const held = (path: string, reason: Held["reason"], why: string, line: number | null = null, plan = "ws", needsYou = true): Held & { needsYou: boolean } => ({ plan, path, reason, line, why, version: "abc", needsYou });
const status = (more: Partial<SyncStatus> = {}): SyncStatus => ({ state: "synced", lastSync: new Date().toISOString(), held: [], conflicts: [], lastError: null, ...more });
const text = (selector: string) => document.querySelector(selector)?.textContent ?? "", ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const html = () => document.querySelector(".app")!.outerHTML;
const desktop: Snapshot["machines"] = [{ name: "desktop", kind: "here", ok: true, heardAt: null, note: "" }];
const news = (sync: SyncStatus) => send("diff", { fields: { sync: { set: syncShown(sync) } }, gone: [] });
async function show(address: string, sync?: SyncStatus, more: Parameters<typeof snapshot>[1] = {}) {
  history.replaceState(null, "", address);
  act(() => void dispatchEvent(new PopStateEvent("popstate")));
  const page = await mount(createElement(App));
  act(connect);
  await send("snapshot", { ...snapshot([task("01", "building")], more), machines: desktop, ...(sync && { sync: syncShown(sync) }) });
  await pass(400);
  return page;
}
// The server says every 15 seconds that it is there.
async function wait(seconds: number) {
  for (let s = 0; s < seconds; s += 30) await pass(30_000), await send("alive");
}
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  serve(() => []);
  localStorage.clear();
});

test("in local mode nothing of the sync shows, also not at its address", async () => {
  await show("/?view=sync");
  expect(html()).not.toMatch(/sync|remote/i);
  expect(text("h1")).toBe("All workstreams");
});
test("the sign is quiet while all is well, and during the short work after a change", async () => {
  await show("/", status());
  expect(text(".foot")).toContain("Remote, in sync");
  expect(document.querySelector(".foot a")!.getAttribute("href")).toBe("/?view=sync");
  expect(document.querySelector(".side .need")).toBeNull();
  await news(status({ state: "syncing" }));
  expect(text(".foot")).toContain("Remote, in sync");
  await pass(11_000);
  expect(text(".foot")).toContain("Remote, syncing");
});
test("a lost connection shows after a minute, and needs the person after an hour", async () => {
  await show("/", status({ state: "failing", lastSync: ago(5000), lastError: "no answer" }));
  expect(text(".foot")).toContain("Remote, trying again");
  await wait(60);
  expect(text(".foot")).toContain("No sync for 1 min.");
  expect(document.querySelector(".side .need")).toBeNull();
  await wait(3600);
  expect(text(".side .need")).toBe("1");
});
test("all held documents are one line in Needs you, which leads to the page of the sync", async () => {
  await show("/?view=needs", status({ held: [held("a.md", "secret", "a key of AWS", 3), held("b.md", "deletion", "gone")], conflicts: [{ plan: "ws", path: "STATE.md", copy: "conflicts/STATE.00000000.md", at: ago(60_000) }] }));
  expect(text(".side .need")).toBe("1");
  expect(text(".needs li")).toContain("1 deletion to confirm, 1 document changed on two computers, 1 document held back");
  expect(text(".foot a")).toBe("Remote, 1 deletion to confirm, 1 document changed on two computers, 1 document held back");
  await act(async () => document.querySelector<HTMLElement>(".needs a")!.click());
  expect(text("h1")).toBe("Sync");
  expect([...document.querySelectorAll(".needs-h")].map((h) => h.textContent)).toEqual(["Deletions on desktop to confirm1", "Changed on two computers1", "Looks like a secret1"]);
  expect(text(".lane-note")).toBe("Your plans are copied between your computers through your bucket in Cloudflare R2.");
  expect([...document.querySelectorAll(".sync-do > div")].map((d) => d.querySelector("dt")!.textContent + ": " + d.querySelector(".copy-t")!.textContent)).toEqual(["Bring back to desktop: workstream-board sync keep-deletions 'ws'", "Delete in the bucket too: workstream-board sync confirm-deletions 'ws'"]);
  expect(text(".sync-todo")).toContain("in a terminal on desktop");
  expect(document.body.textContent).not.toMatch(/this computer|\bfiles?\b/i);
  expect(document.body.textContent).toContain("Line 3: a key of AWS");
});
test("a paused sync shows the command that starts it again", async () => {
  await show("/?view=sync", status({ state: "paused", lastSync: ago(7_200_000) }));
  expect(document.querySelector(".side .need")).toBeNull();
  expect(text(".foot")).toContain("Remote, paused, last sync 2 h ago");
  expect(text(".sync-state")).toContain("workstream-board sync resume");
});
test("a page gets only the known fields, without the version and without a key in an error", () => {
  const sent = syncShown(status({ state: "failing", lastError: `no answer for https://user:hunter22@host.test ${"x ".repeat(2000)}`, held: [{ ...held("a.md", "secret", "a key of AWS", 3), text: "AKIA" } as Held] }));
  expect(sent.held).toEqual([{ ...held("a.md", "secret", "a key of AWS", 3), version: null }]);
  const { needsYou: _, ...old } = held("a.md", "secret", "a key of AWS", 3);
  expect(syncShown(status({ held: [old as Held] })).held).toEqual(sent.held);
  expect(sent.lastError).not.toContain("hunter22");
  expect(sent.lastError!.length).toBe(600);
  expect(syncShown(status()).lastSync).toBeNull();
});
test("deletions of one plan are one row, and a name cannot break the command or hide a sign", () => {
  const many = Array.from({ length: 30 }, (_, i) => held(`tickets/${i}.md`, "deletion", "gone", null, i < 20 ? "one" : "two"));
  expect(rowsOf(status({ held: [held("x.md", "name", "odd"), ...many] })).map((r) => [r.group, r.plan])).toEqual([["deletion", "one"], ["deletion", "two"], ["name", "ws"]]);
  const both = status({ held: [held("a.md", "deletion there", "gone there"), held("b.md", "deletion", "gone here")] });
  expect(rowsOf(both).map((r) => [r.group, "all" in r && r.all])).toEqual([["deletion", 2], ["deletion there", 2]]);
  expect(needWords(both, 0)).toBe("2 deletions to confirm");
  expect(releaseOf(held("it's $(rm x).md", "secret", ""))).toBe(String.raw`workstream-board sync release 'ws/it'\''s $(rm x).md'`);
  expect([confirmOf("it's"), keepOf("it's")]).toEqual([String.raw`workstream-board sync confirm-deletions 'it'\''s'`, String.raw`workstream-board sync keep-deletions 'it'\''s'`]);
  expect(visible("a\u202Eb\u00A0c d")).toBe("a[U+202E]b[U+00A0]c d");
});
test("a plan with deletions in both directions says that one command takes them all", async () => {
  await show("/?view=sync", status({ held: [held("a.md", "deletion there", "gone there"), held("b.md", "deletion", "Every document of this plan is gone from this computer")] }));
  expect([...document.querySelectorAll(".sync dt")].map((d) => d.textContent)).toEqual(["Keep all 2", "Delete all 2", "Keep all 2", "Delete all 2"]);
  expect(text(".sync li")).toContain("This plan also has 1 deletion in the bucket. Each command is for all 2.");
  expect(text(".sync li")).toContain("gone from desktop.");
});
test("a pause of a day needs the person, and a document that needs nobody does not", async () => {
  await show("/?view=needs", status({ held: [held("AGENTS.md", "name", "Agents take it as orders", null, "ws", false)] }));
  expect([text(".foot a"), document.querySelector(".side .need")]).toEqual(["Remote, in sync", null]);
  await news(status({ state: "paused", lastSync: ago(2 * 86_400_000) }));
  expect([text(".needs li a span"), text(".foot a"), text(".side .need")]).toEqual(["Paused, last sync 2 days ago", "Remote, paused, last sync 2 days ago", "1"]);
});
test("a document that needs nobody stays on the page of the sync, without a step", async () => {
  await show("/?view=sync", status({ held: [held("AGENTS.md", "name", "Agents take it as orders", null, "ws", false)] }));
  expect([text(".msg h3"), text(".needs-h"), text(".sync li p")]).toEqual(["Everything else is in sync", "Not synced on purpose1", "Agents take it as orders. "]);
});
test.each(["the S3 server of the plans answered 403 AccessDenied", "Cloudflare refused the key. Check ~/.config/workstream-board/r2.env."])("a refused key gives the next step: %s", async (lastError) => {
  await show("/?view=sync", status({ state: "failing", lastSync: ago(3_000_000), lastError }));
  expect(text(".sync-state")).toContain("run this in a terminal on desktop");
  expect(text(".sync-state .cmd")).toContain("workstream-board stop && workstream-board --no-open");
  expect(text(".sync-state")).not.toContain("by itself");
});
test("deletions are on the first page of Needs you, and other documents come last", async () => {
  const needsYou = Array.from({ length: 12 }, (_, i) => ({ text: `Question ${i}`, taskId: null, agentId: null, gate: null, url: null, since: null })) as never;
  await show("/?view=needs", status({ held: [held("b.md", "deletion", "gone")] }), { needsYou });
  expect(text(".needs li")).toContain("1 deletion to confirm");
  await news(status({ held: [held("b.md", "secret", "a key")] }));
  expect(text(".needs")).not.toContain("held back");
});
test("the focus goes to the next row when one is solved, and to the title after the last one", async () => {
  const three = ["a.md", "b.md", "c.md"].map((p) => held(p, "secret", "a key", 1)), row = () => document.activeElement!.getAttribute("data-row");
  await show("/?view=sync", status({ held: three }));
  act(() => document.querySelectorAll<HTMLElement>(".sync .copy")[1]!.focus());
  await news(status({ held: [three[0]!, three[2]!] }));
  expect(row()).toBe("held|ws/c.md");
  await news(status({ held: [three[0]!] }));
  expect(row()).toBe("held|ws/a.md");
  await news(status());
  expect(document.activeElement!.tagName).toBe("H1");
});
test("a long list shows how many more there are", async () => {
  await show("/?view=sync", status({ held: Array.from({ length: 18 }, (_, i) => held(`tickets/${i + 10}.md`, "deletion", "gone")) }));
  expect([document.querySelectorAll(".sync-files li").length, text(".sync .more")]).toEqual([10, "Show 8 more"]);
  act(() => document.querySelector<HTMLElement>(".sync .more")!.click());
  expect([document.querySelectorAll(".sync-files li").length, text(".sync .more")]).toEqual([18, "Show fewer"]);
});
