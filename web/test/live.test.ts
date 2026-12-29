// @vitest-environment happy-dom
import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { hideTab, mount, pass, send, sockets } from "./dom.ts";
import { diff } from "../../server/diff.ts";
import { agent, snapshot, task } from "./make.ts";
import { connect, useLive } from "../src/data/live.ts";

let live: ReturnType<typeof useLive>;
const Reader = () => ((live = useLive()), null);
beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  await mount(createElement(Reader));
  connect();
  send("snapshot", snapshot([]));
});

test("a connection that goes silent without an error is lost, and the page connects again", async () => {
  const silent = sockets.at(-1)!, since = Date.now();
  await pass(36_000);
  expect(live).toMatchObject({ state: "lost", at: since });
  expect(silent.closed).toBe(true);
  await pass(1000);
  expect(sockets.at(-1)).not.toBe(silent);
  send("snapshot", snapshot([]));
  expect(live.state).toBe("live");
});

test("a quiet board stays connected while the server says that it is alive", async () => {
  const socket = sockets.at(-1);
  for (let i = 0; i < 6; i++) {
    await pass(15_000);
    send("alive");
  }
  expect(live.state).toBe("live");
  expect(sockets.at(-1)).toBe(socket);
});

test("a tab that comes back is not called connected before it has news", () => {
  hideTab(true);
  hideTab(false);
  expect(live.state).toBe("connecting");
  expect(live.view).not.toBeNull();
  send("snapshot", snapshot([]));
  expect(live.state).toBe("live");
});

const before = snapshot([task("01"), task("02")], {}, [agent("a"), agent("b")]);
const after = { ...before, agents: [before.agents[0]!, agent("b", { question: "Which one?" })] };

test("a diff changes the view, and what did not change stays the same object", () => {
  send("snapshot", before);
  const old = live.view!, { connection } = live;
  send("diff", diff(before, after));
  expect(live.view!.agents.b!.question).toBe("Which one?");
  expect(live.view!.agents.a).toBe(old.agents.a);
  expect(live.view!.lanes[0]!.tasks[0]).toBe(old.lanes[0]!.tasks[0]);
  expect(live.connection).toBe(connection);
});

test("a missing diff makes the page connect again and start with everything", async () => {
  send("snapshot", before);
  const old = sockets.at(-1)!;
  send("diff", diff(before, after), 7);
  expect(live.view!.agents.b!.question).toBeNull();
  expect([old.closed, live.state]).toEqual([true, "lost"]);
  await pass(1100);
  expect(sockets.at(-1)).not.toBe(old);
  send("snapshot", after);
  expect([live.state, live.view!.agents.b!.question]).toEqual(["live", "Which one?"]);
});

test("stale data shows as lost, and any news after it ends that", () => {
  send("stale", { since: "2025-12-31T00:00:00Z" });
  expect(live).toMatchObject({ state: "lost", old: true });
  send("diff", { fields: {}, gone: [] });
  expect(live.state).toBe("live");
});

test("a hidden tab holds no connection, and the end of the old one is no loss", async () => {
  const old = sockets.at(-1)!, count = sockets.length;
  hideTab(true);
  await pass(60_000);
  expect([old.closed, sockets.length, live.state]).toEqual([true, count, "live"]);
  hideTab(false);
  expect(sockets.length).toBe(count + 1);
});
