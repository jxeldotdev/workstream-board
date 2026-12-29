import { describe, expect, test } from "vitest";
import type { OutputEntry, OutputPage } from "../../server/types.ts";
import { asText, inTab, joined, lineOf, runningFirst, shorten, touches, withNewest, withOlder } from "../src/story/command-log.ts";
import { agent } from "./make.ts";

const entry = (id: number, more: Partial<OutputEntry> = {}): OutputEntry => ({ id: `${id}-0`, at: "2026-01-01T00:00:00Z", kind: "tool", title: "Read a.ts", text: null, input: null, output: null, ok: true, cut: false, shotId: null, ...more });
const page = (ids: number[], next: string | null = null, gap = false): OutputPage => ({ entries: ids.map((i) => entry(i)), next, gap });
const ids = (l: { entries: OutputEntry[] }) => l.entries.map((e) => parseInt(e.id, 10)).join(" ");

describe("the loaded list", () => {
  test("a fresh page adds only what is new and keeps the older part", () => {
    const old = withOlder(withNewest(null, page([5, 4], "4")), page([3, 2], "2"));
    const now = withNewest(old, page([7, 6, 5], "5"));
    expect(ids(now)).toBe("7 6 5 4 3 2");
    expect(now.next).toBe("2");
  });
  test("a call that was running gets its result, and the others stay the same objects", () => {
    const log = withNewest(null, { entries: [entry(5, { ok: null }), entry(4)], next: null, gap: false });
    const now = withNewest(log, { entries: [entry(5, { ok: false, output: "Exit code 1" }), entry(4)], next: null, gap: false });
    expect(now.entries[0]!.output).toBe("Exit code 1");
    expect(now.entries[1]).toBe(log.entries[1]);
  });
  test("two parts that do not meet are never joined", () => {
    const log = withNewest(null, page([2, 1])), far = page([9, 8], "8");
    expect(touches(log, far)).toBe(false);
    expect(ids(withNewest(log, far))).toBe("9 8");
    expect(ids(withNewest(log, joined(far, page([7, 2, 1]))))).toBe("9 8 7 2 1");
  });
  test("an unread part is marked once while the newest page moves on", () => {
    let log = withNewest(null, page([4, 3, 2], "2", true));
    log = withNewest(log, page([5, 4, 3], "3", true));
    expect(log.holes).toEqual(["2-0"]);
    expect(withOlder(log, page([1], null, true)).holes).toEqual(["2-0", "1-0"]);
  });
});

describe("one line for a tool call", () => {
  const line = (title: string, input: string | null = null) => { const l = lineOf(entry(1, { title, input })); return `${l.verb}|${l.rest}`; };
  test("a tool reads as a verb with its file or command", () => {
    expect(line("Edit stream.ts")).toBe("Edited|stream.ts");
    expect(line("Bash npm", "npm test\nnpm run build")).toBe("Ran|npm test");
    expect(line("Grep", "pattern: retry")).toBe("Searched for|retry");
  });
  test("the agent's own words stay as they are", () => {
    expect(line("Run the unit tests", "npm test")).toBe("|Run the unit tests");
    expect(line("Write the tests again", "cat > a")).toBe("|Write the tests again");
    expect(line("Check the stream", "subagent_type: general-purpose\nprompt: Go")).toBe("Started agent|Check the stream");
    expect(line("linear: list issues")).toBe("|linear: list issues");
  });
});

test("only a long text is shortened", () => {
  const text = (n: number) => Array.from({ length: n }, (_, i) => i).join("\n");
  expect(shorten(text(15)).more).toBe(false);
  expect(shorten(text(16))).toMatchObject({ lines: 16, more: true, text: text(12) });
});
test("tabs, and the text to copy", () => {
  const say = entry(2, { kind: "text", title: "Says", text: "Done", ok: null }), bad = entry(1, { ok: false, input: "npm test", output: "no" });
  expect([inTab(say, "say"), inTab(say, "bad"), inTab(bad, "say"), inTab(bad, "bad")]).toEqual([true, false, false, true]);
  expect(asText([bad, say])).toBe("Read a.ts\nnpm test\nno\n\nSays\nDone");
});
test("the agent at work comes first, then who waits, then the latest news", () => {
  const list = [agent("old", { status: "done", lastAt: "2" }), agent("new", { status: "idle", lastAt: "9" }), agent("asks", { status: "waiting", lastAt: "1" }), agent("busy", { status: "working", lastAt: "1" })];
  expect(runningFirst(list).map((a) => a.id)).toEqual(["busy", "asks", "new", "old"]);
});
