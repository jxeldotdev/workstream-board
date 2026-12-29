import { expect, test } from "vitest";
import { Channel, type Wire } from "../../server/channel.ts";
import { Copy, type LiveMessage } from "../../server/diff.ts";

type Data = { list: { id: string; text: string }[] };
// A reader that takes a message only when the test says so.
class Reader implements Wire {
  copy = new Copy<Data>();
  got: LiveMessage[] = [];
  queue: { text: string; sent: () => void }[] = [];
  pings = 0;
  ended = false;
  send(text: string, sent: () => void) { this.queue.push({ text, sent }); }
  ping() { this.pings++; }
  terminate() { this.ended = true; }
  read(count = Infinity) {
    for (; count > 0 && this.queue.length; count--) {
      const { text, sent } = this.queue.shift()!, message = JSON.parse(text) as LiveMessage;
      this.got.push(message);
      this.copy.take(message);
      sent();
    }
    return this;
  }
  get events() { return this.got.map((m) => m.event); }
}
const world = (text = "start") => {
  let now: Data = { list: [{ id: "a", text }, { id: "b", text: "stays" }] }, asked = 0;
  const channel = new Channel(() => (asked++, now));
  return { channel, asked: () => asked, now: () => now, change: (next: string) => ((now = { list: [{ id: "a", text: next }, now.list[1]!] }), channel.push()) };
};

test("each reader starts with everything and then gets only changes, compared one time for all", () => {
  const { channel, change, now, asked } = world(), [one, two] = [new Reader(), new Reader()];
  channel.add(one);
  change("next");
  channel.add(two);
  const before = asked();
  change("last");
  expect(asked()).toBe(before + 1);
  channel.push(); // nothing changed
  expect(one.queue.at(-1)!.text).toBe(two.queue.at(-1)!.text);
  expect([one.read().events, two.read().events]).toEqual([["snapshot", "diff", "diff"], ["snapshot", "diff"]]);
  expect([one.copy.data, two.copy.data]).toEqual([now(), now()]);
  channel.push(true);
  expect(one.read().events.at(-1)).toBe("diff");
});

test("a slow reader holds a limited queue, then gets the newest snapshot and items", () => {
  const { channel, change, now } = world(), slow = new Reader(), quick = new Reader();
  channel.add(slow);
  channel.add(quick);
  for (let i = 0; i < 100; i++) {
    change(`${i} ${"x".repeat(100_000)}`);
    channel.tell("story", [{ id: `s${i}` }]);
    channel.check();
    channel.heard(slow);
    quick.read();
  }
  expect(quick.copy.data).toEqual(now());
  expect(slow.queue.reduce((n, m) => n + m.text.length, 0)).toBeLessThan(1_200_000);
  const waiting = slow.queue.length;
  slow.read(waiting - 1);
  expect(slow.queue).toHaveLength(1);
  slow.read();
  expect(slow.events.slice(waiting)).toEqual(["snapshot", "story"]);
  expect(slow.copy.data).toEqual(now());
  expect((slow.got.at(-1) as { data: { id: string }[] }).data[0]).toEqual({ id: "s99" });
  change("after");
  expect(slow.read().events.at(-1)).toBe("diff");
  expect(slow.copy.data).toEqual(now());
});

test("one change that is larger than the limit still arrives", () => {
  const { channel, change, now } = world(), reader = new Reader();
  channel.add(reader);
  reader.read();
  change("x".repeat(3_000_000));
  expect(reader.read().copy.data).toEqual(now());
});

test("a reader that comes back starts with everything, and nobody means no work", () => {
  const { channel, change, now, asked } = world(), first = new Reader(), again = new Reader();
  channel.add(first);
  channel.remove(first);
  const before = asked();
  change("while nobody looked");
  expect(asked()).toBe(before);
  channel.add(again);
  expect(again.read().copy.data).toEqual(now());
});

test("a reader that does not answer is ended", () => {
  const { channel } = world(), [here, gone] = [new Reader(), new Reader()];
  channel.add(here);
  channel.add(gone);
  for (let i = 0; i < 6; i++) {
    channel.check();
    channel.heard(here);
  }
  expect([here.ended, gone.ended]).toEqual([false, true]);
});

test("a reader that comes before the first data gets it when it is there", () => {
  let now: Data | null = null;
  const channel = new Channel(() => now), reader = new Reader();
  channel.add(reader);
  expect(reader.queue).toHaveLength(0);
  now = { list: [] };
  channel.push();
  expect(reader.read().events).toEqual(["snapshot"]);
});
