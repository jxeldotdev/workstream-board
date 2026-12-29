// @vitest-environment happy-dom
import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { StoryStep } from "../../server/types.ts";
import { drop, hideTab, mount, pass, send, serve } from "./dom.ts";
import { snapshot } from "./make.ts";
import { connect } from "../src/data/live.ts";
import type { Steps } from "../src/live/feed-lines.ts";
import { useFeed } from "../src/live/use-feed.ts";
import { withPage } from "../src/story/use-story.ts";

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, s)).toISOString();
const line = (s: number): StoryStep => ({ id: `s${s}`, agentId: "a", at: at(s), kind: "progress", text: "", shotId: null, url: null });
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => line(to - i));

let feed: Steps;
const Reader = ({ lane }: { lane: string }) => ((feed = useFeed(lane, () => true).feed), null);
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1, 13) });
  connect();
  send("snapshot", snapshot([]));
});

test("a tab that comes back reads the address of its own workstream, and marks a hole", async () => {
  let known = lines(1, 5);
  const asked = serve((url) => (url.startsWith("/api/workstreams/one/") ? known : []));
  await mount(createElement(Reader, { lane: "one" }));
  await pass(10);
  expect(feed.items).toHaveLength(5);
  hideTab(true);
  known = lines(101, 400);
  asked.length = 0;
  hideTab(false);
  send("snapshot", snapshot([]));
  await pass(1500);
  expect(asked).toEqual(["/api/workstreams/one/story?limit=300"]);
  expect(feed.items).toHaveLength(305);
  expect(feed.holes).toEqual([{ from: at(5), to: at(101) }]);
});

test("a short loss of the connection is filled too", async () => {
  let known = lines(1, 5);
  serve(() => known);
  await mount(createElement(Reader, { lane: "two" }));
  await pass(10);
  known = lines(1, 9);
  drop();
  await pass(1100);
  send("snapshot", snapshot([]));
  await pass(1500);
  expect(feed.items).toHaveLength(9);
});

test("a feed that opens again has its lines in the first drawing", async () => {
  serve(() => lines(1, 5));
  const { leave } = await mount(createElement(Reader, { lane: "three" }));
  await pass(10);
  await leave();
  serve(() => null);
  await mount(createElement(Reader, { lane: "three" }));
  expect(feed.items).toHaveLength(5);
});

test("a full page of steps that does not reach the known ones starts the list again", () => {
  const steps = lines, known = { steps: steps(1, 5), more: false };
  expect(withPage(known, steps(11, 60), false)).toEqual({ steps: steps(11, 60), more: true });
  expect(withPage(known, steps(5, 54), false)).toEqual({ steps: steps(1, 54), more: false });
  expect(withPage(known, steps(9, 11), false).steps).toHaveLength(8);
  expect(withPage({ steps: steps(60, 70), more: true }, steps(10, 59), true)).toEqual({ steps: steps(10, 70), more: true });
});
