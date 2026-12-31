// @vitest-environment happy-dom
import { act, createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { messageState } from "../../server/messages/state.ts";
import type { Event } from "../../server/messages/types.ts";
import { App } from "../src/app.tsx";
import { connect } from "../src/data/live.ts";
import { forget } from "../src/data/messages.ts";
import { forgetOutbox } from "../src/data/outbox.ts";
import { dayName, groupsOf, isFinal, lastLine, plainLine, rowsOf, yesTo } from "../src/messages/words.ts";
import "../src/messages/page.tsx"; // loaded before the tests, so none of them waits for it
import { newAddress } from "../src/old-address.ts";
import { mount, pass, send } from "./dom.ts";
import { bot, brief, longest, world, YOU } from "./messages-make.ts";
import { snapshot, task } from "./make.ts";

const NOW = Date.parse("2026-01-10T12:00:00Z");
let events: Event[] = [], posts: Record<string, unknown>[] = [], refuse: number | null = null, reason = "", token = "one", down = false;

// A small stand-in for the API of the messages.
function board(): void {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith("/api/messages")) return Response.json([]);
    if (down) return new Response("", { status: 503 });
    if (init?.method !== "POST") {
      const since = Number(new URL(url, "http://b").searchParams.get("since") ?? 0);
      return Response.json({ events: events.slice(since), cursor: String(events.length), token });
    }
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if ((init.headers as Record<string, string>)["X-Board-Token"] !== token) return new Response("", { status: 403 });
    if (body.type !== "read") {
      posts.push(body);
      if (refuse) return reason ? Response.json({ error: reason }, { status: refuse }) : new Response("", { status: refuse });
      if (body.type === "answer" && events.some((e) => e.type === "answer" && e.decision === body.decision)) return new Response("", { status: 409 });
    }
    add({ ...body, by: YOU, ...(body.type === "answer" && { via: "tailnet" }) });
    return Response.json({});
  });
}
const add = (e: object) => void events.push({ id: `new${events.length}`, at: new Date(NOW).toISOString(), ...e } as Event);
const idOf = (title: string) => events.find((e) => e.type === "decision" && e.title === title)!;
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)], text = (selector: string) => all(selector)[0]?.textContent ?? "";
const press = async (name: string | RegExp) => {
  const el = all("button, a").find((b) => (typeof name === "string" ? b.textContent === name : name.test(b.textContent ?? "")))!;
  await act(async () => el.click());
  await pass(50);
};
const type = (selector: string, words: string) => act(async () => {
  const el = all(selector)[0] as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, words);
  el.dispatchEvent(new window.Event("input", { bubbles: true }));
});
async function show(address: string): Promise<void> {
  history.replaceState(null, "", address);
  act(() => void dispatchEvent(new PopStateEvent("popstate")));
  await mount(createElement(App));
  act(connect);
  await send("snapshot", snapshot([task("01")]));
  await vi.waitFor(async () => { await pass(50); expect(document.querySelector("[aria-busy]")).toBeNull(); }, 5000);
}
const question = (title: string) => show(`/?view=messages&thread=${idOf(title).thread}&at=${idOf(title).id}`);
const REFUNDS = "Send the late refunds to the bank", CLUSTER = "The hour to move the live cluster", COPIES = "How long unused picture copies stay";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  forget();
  forgetOutbox();
  [events, posts, refuse, token, down] = [world(NOW), [], null, "one", false];
  board();
});

test("threads with a question that waits come first, then those that went ahead, and only the first ones count", async () => {
  await show("/?view=messages");
  expect(all(".chat-list .cap").map((h) => h.textContent)).toEqual(["Waiting for you2", "Went ahead, change it if you like2", "Other threads2"]);
  expect([text(".side .need"), document.title.slice(0, 3)]).toEqual(["2", "(2)"]);
  expect(text(".card-q h3")).toBe("May I send the 214 late refunds to the bank tonight?"); // the oldest one is open
});
test("the needs page has the questions of the messages, and each leads to its card", async () => {
  await show("/?view=needs");
  expect(all(".needs:not(.ahead) li")).toHaveLength(2);
  expect(text(".needs.ahead")).toContain("going ahead with A, 90 days");
  await press(/May I send the 214/);
  expect(location.search).toBe(`?view=messages&thread=${idOf(REFUNDS).thread}&at=${idOf(REFUNDS).id}`);
});
test("the card shows the question, the recommended option first and the whole story", async () => {
  events = [...world(NOW)];
  const b = brief({ recommend: { key: "b", why: "It stands out." } });
  add({ type: "decision", title: "Colour", thread: idOf(COPIES).thread, by: bot("Painter"), brief: b });
  await question("Colour");
  const card = all(".card").at(-1)!;
  expect([...card.querySelectorAll(".opt h4")].map((h) => h.textContent)).toEqual(["B, Green", "A, Blue"]);
  for (const part of [b.situation, b.question, b.impact, b.undo, b.meanwhile, b.recommend.why, ...b.options.flatMap((o) => [o.what, o.result, o.risk])]) expect(card.textContent).toContain(part);
  // The situation and the impact stand between the question and the options, and nothing hides them.
  expect([...card.querySelectorAll("h3, h4")].map((h) => h.textContent).slice(0, 4)).toEqual([b.question, "What this is about", "What it changes", "B, Green"]);
  await act(async () => card.querySelector<HTMLElement>(".card-best")!.click());
  expect([card.querySelector(".card-best")!.textContent, document.activeElement]).toEqual(["Recommended: B, Green", card.querySelector(".opt.best")]);
  expect(card.querySelector(".card-bar")!.textContent).toContain("Going ahead with B");
  expect([...card.querySelectorAll("[data-pick]")].map((x) => x.textContent)).toEqual(["Keep B", "Change to A"]);
});
test("an answer that can be undone goes at once, with the note", async () => {
  await question(CLUSTER);
  await type(".note textarea", "Tell the desk first. ");
  await press("Choose B with your note");
  await vi.waitFor(() => expect(text(".card-state")).toBe("You chose B"));
  expect(posts).toEqual([{ type: "answer", thread: idOf(CLUSTER).thread, decision: idOf(CLUSTER).id, key: "b", text: "Tell the desk first." }]);
  expect(text(".done")).toContain("Tell the desk first.");
  expect(text(".card-next")).toBe(`Next: ${REFUNDS}`);
});
test("an answer that cannot be undone asks once more, and Escape takes it back", async () => {
  await question(REFUNDS);
  await press("Choose A");
  expect([posts, document.activeElement?.textContent]).toEqual([[], "This cannot be undone: Send the 20 oldest first."]);
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(all(".sure")).toHaveLength(0);
  await press("Choose A");
  await press("Yes, send the 20 oldest first");
  await vi.waitFor(() => expect(text(".card-state")).toBe("You chose A"));
  expect(posts).toHaveLength(1);
});
test("the bar answers while the buttons of the card are out of sight, and asks once more when work waits", async () => {
  // The card fills the view, and its buttons are far below.
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return this.matches("[data-pick]") ? new DOMRect(0, 1200, 90, 36) : this.matches(".card-q") ? new DOMRect(0, 60, 400, 80) : new DOMRect(0, 0, 400, 700); });
  await question(CLUSTER);
  expect(all(".decide .btn").map((x) => x.textContent)).toEqual(["Other option", "Choose A, Tuesday at 05:00"]);
  await press("Choose A, Tuesday at 05:00");
  expect([posts, text(".decide .sure p")]).toEqual([[], "This is your answer: Tuesday at 05:00."]);
  await press("Not yet");
  expect(all(".sure")).toHaveLength(0);
  // The risk stands in the same question when the step cannot be undone.
  await question(REFUNDS);
  await press("Choose A, Send the 20 oldest first");
  const { risk } = (idOf(REFUNDS) as Extract<Event, { type: "decision" }>).brief.options.find((o) => o.key === "a")!;
  expect(text(".decide .sure-t")).toBe(`This cannot be undone: Send the 20 oldest first.Risk${risk}`);
  expect(document.activeElement).toBe(all(".decide .sure-t")[0]);
  await question(COPIES);
  await press("Keep A, 90 days");
  await vi.waitFor(() => expect(text(".card-state")).toBe("You chose A"));
  expect([posts.length, all(".decide").length]).toEqual([1, 0]);
  rect.mockRestore();
});
test("a read thread opens at its open question, and not at its end", async () => {
  add({ type: "read", thread: idOf(COPIES).thread, by: YOU, upTo: events.filter((e) => e.thread === idOf(COPIES).thread).at(-1)!.id });
  const seen: string[] = [], into = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { seen.push(this.id); });
  await show(`/?view=messages&thread=${idOf(COPIES).thread}`);
  expect(seen).toContain(`m-${idOf(COPIES).id}`);
  into.mockRestore();
});
test("an answer that did not arrive is kept and can be sent again", async () => {
  await question(CLUSTER);
  refuse = 503;
  await press("Choose A");
  await vi.waitFor(() => expect(text(".card-news")).toContain("Your answer was not sent: A, Tuesday at 05:00."));
  expect(JSON.parse(localStorage.getItem("board:unsent")!)[0]).toMatchObject({ state: "failed", draft: { key: "a" } });
  refuse = null;
  await press("Try again");
  await vi.waitFor(() => expect(text(".card-state")).toBe("You chose A"));
  expect(localStorage.getItem("board:unsent")).toBe("[]");
});
test("the first answer wins, and the page says that a later one was not used", async () => {
  await question(CLUSTER);
  add({ type: "answer", thread: idOf(CLUSTER).thread, by: YOU, decision: idOf(CLUSTER).id, key: "b", text: "", via: "this computer" });
  await press("Choose A");
  await vi.waitFor(() => expect(text(".card-news.bad")).toContain("came too late"));
  expect(text(".card-state")).toBe("You chose B");
});
test("news from the board shows an answer from another place, and keeps the note", async () => {
  await question(CLUSTER);
  await type(".note textarea", "Half a thought");
  add({ type: "answer", thread: idOf(CLUSTER).thread, by: YOU, decision: idOf(CLUSTER).id, key: "b", text: "", via: "this computer" });
  await send("messages");
  await vi.waitFor(() => expect(text(".card-news")).toBe("This was just answered in another place."));
  await press("Write it as a message");
  expect((all(".write textarea")[0] as HTMLTextAreaElement).value).toBe("Half a thought");
});
test("a message is sent once, also when the board started again or its reply was lost", async () => {
  await question(CLUSTER);
  token = "two";
  await type(".write textarea", "Good.");
  await press("Send");
  await vi.waitFor(() => expect(events.filter((e) => e.type === "message" && e.text === "Good.")).toHaveLength(1));
  await vi.waitFor(() => expect(all(".say-s")).toHaveLength(0));
  refuse = 500;
  await type(".write textarea", "Again.");
  await press("Send");
  await vi.waitFor(() => expect(text(".say-s")).toContain("Not sent."));
  add({ type: "message", id: posts.at(-1)!.id, thread: idOf(CLUSTER).thread, by: YOU, text: "Again." }); // the board had it after all
  const before = posts.length;
  await press("Try again");
  await vi.waitFor(() => expect(all(".say-s")).toHaveLength(0));
  expect(posts).toHaveLength(before);
  await type(".write textarea", "Third.");
  await press("Send");
  await vi.waitFor(() => expect(text(".say-s")).toContain("Not sent."));
  // The page says why the board refuses the words, and keeps them.
  [refuse, reason] = [400, 'This part looks like a secret: "Third".'];
  await press("Try again");
  await vi.waitFor(() => expect(text(".say-s")).toContain(`Not sent. ${reason} It is kept here.`));
  [refuse, reason] = [null, ""];
  await press("Try again");
  await vi.waitFor(() => expect(all(".say-s")).toHaveLength(0));
  const [first, second] = posts.slice(-2);
  expect([first, first!.text]).toEqual([second, "Third."]); // the same id, so the board keeps it once
});
test("Edit puts a refused message back in the box, after a draft that is there", async () => {
  await question(CLUSTER);
  const box = () => all(".write textarea")[0] as HTMLTextAreaElement, refused = async (words: string) => {
    [refuse, reason] = [400, "This part looks like a secret."];
    await type(".write textarea", words);
    await press("Send");
    await vi.waitFor(() => expect(text(".say-s")).toContain("Not sent."));
  };
  await refused("The key is Third.");
  await press("Edit");
  expect([box().value, document.activeElement, all(".say-s").length, localStorage.getItem("board:unsent")]).toEqual(["The key is Third.", box(), 0, "[]"]);
  await refused("The key is Fourth.");
  await type(".write textarea", "A new thought.");
  await press("Edit");
  expect([box().value, all(".say-s").length]).toEqual(["A new thought.\n\nThe key is Fourth.", 0]);
  [refuse, reason] = [null, ""];
  await press("Send");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "message", text: "A new thought.\n\nThe key is Fourth." }));
});
test("the bar leads back to a question that went ahead, also when it is above the messages that show", async () => {
  const { thread } = idOf(COPIES);
  add({ type: "read", thread, by: YOU, upTo: idOf(COPIES).id });
  for (let i = 0; i < 90; i++) add({ type: "message", thread, by: bot("Exporter"), text: `Step ${i + 1} is done.` });
  await show(`/?view=messages&thread=${thread}`);
  expect([all(".card").length, text(".chat-ask")]).toEqual([0, `${COPIES}See the question`]);
  const seen: string[] = [], into = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { seen.push(this.id); });
  await press(/See the question/);
  expect([all(".card").length, seen.at(-1)]).toEqual([1, `m-${idOf(COPIES).id}`]);
  into.mockRestore();
  add({ type: "answer", thread, by: YOU, decision: idOf(COPIES).id, key: "a", text: "", via: "this computer" });
  await send("messages");
  await vi.waitFor(() => expect(all(".chat-ask")).toHaveLength(0));
});
test("reading a thread marks it as read", async () => {
  await question(CLUSTER);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "read", thread: idOf(CLUSTER).thread, upTo: idOf(CLUSTER).id }));
});
test("without messages the page says how they start, and an error says that it tries again", async () => {
  events = [];
  await show("/?view=messages");
  expect(text(".main .msg")).toContain("No messages yet");
  forget();
  down = true;
  await act(async () => void connect());
  await send("snapshot", snapshot([task("01")]));
  await vi.waitFor(() => expect(text(".main .msg")).toContain("cannot be read"));
});
test("the longest brief shows whole, and an unsafe address is no link", async () => {
  add({ type: "decision", title: "Long", thread: idOf(COPIES).thread, by: bot("Exporter"), brief: longest() });
  await question("Long");
  const card = all(".card").at(-1)!;
  expect(card.querySelectorAll("[data-pick]")).toHaveLength(6);
  expect([...card.querySelectorAll(".tale .lnk")].map((a) => a.getAttribute("href"))).toEqual(["https://example.org/a"]);
});

test("rows: a new day, messages of one writer together, and an answer inside the card before it", () => {
  const s = messageState(world(NOW)), lib = s.threads.find((t) => t.title.startsWith("Library"))!, rows = rowsOf(lib.items, NOW);
  expect(rows.map((r) => r.item.type)).toEqual(["message", "decision", "message", "decision", "message", "message"]);
  expect(rows.at(-1)).toMatchObject({ head: false, day: null });
  expect(rows.at(-2)).toMatchObject({ head: true, day: "Today" });
  expect(dayName(new Date(NOW - 86_400_000).toISOString(), NOW)).toBe("Yesterday");
});
test("each thread is in one group, and its last line is plain", () => {
  const s = messageState(world(NOW)), g = groupsOf(s.threads, s.waiting, s.ahead), ids = [...g.waiting, ...g.ahead, ...g.rest].map((t) => t.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toHaveLength(s.threads.length);
  expect(lastLine(g.rest[0]!)).toMatch(/^Library lead: Next I do two things: Sign in/);
  expect(plainLine("## **Done**\n- see [the list](https://a.b) `x`")).toBe("Done see the list x");
});
test("the second question names the action of the option", () => {
  const yes = (label: string) => yesTo({ key: "b", label, what: "", result: "", risk: "" });
  expect(["Delete them now", "API first", "Tuesday at 05:00", "No, newer phones only", "30 days"].map(yes)).toEqual(["Yes, delete them now", "Yes, API first", "Yes, Tuesday at 05:00", "Yes, choose B", "Yes, 30 days"]);
});
test("what cannot be undone is known by its words", () => {
  expect(["Cannot be undone", "It can't be undone.", "This cannot be reversed", "Irreversible", "You cannot undo this step later on."].map((undo) => isFinal(brief({ undo })))).toEqual([true, true, true, true, true]);
  expect(["Can be undone", "There is nothing that cannot be undone."].map((undo) => isFinal(brief({ undo })))).toEqual([false, false]);
  expect(["Git keeps the history forever.", "The old table stays forever.", "Old logs are stored permanently in S3.", "The files are permanently deleted."].map((undo) => isFinal(brief({ undo })))).toEqual([false, false, false, true]);
  expect(isFinal(brief({ undo: "Change one line back. It cannot be undone after a year." }))).toBe(false);
  expect(["Sent emails cannot be recalled.", "the data is deleted forever", "If we cannot revert cleanly, restore the backup."].map((undo) => isFinal(brief({ undo })))).toEqual([true, true, false]);
});
test("the address of a thread stays as it is", () => {
  expect(newAddress("/", "?view=messages&thread=e1&at=e2")).toBeNull();
});
