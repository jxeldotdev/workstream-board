import { expect, test } from "vitest";
import { apply, Copy, diff, type LiveMessage, type Patch } from "../../server/diff.ts";
import type { Agent, Shot, Snapshot } from "../../server/types.ts";
import { agent, snapshot, task } from "./make.ts";

const sent = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, s)).toISOString();
const span = (s: number, open = false) => ({ from: at(s), to: open ? null : at(s + 1), kind: "working" as const });
const shot = (i: number): Shot => ({ id: `shot-${i}`, workstreamId: "ws", taskId: null, agentId: "a0", caption: `Picture ${i}`, at: at(i), width: 1, height: null });
const pr = (n: number) => ({ key: `o/r#${n}`, number: n, repo: "o/r", url: "", title: `Change ${n}`, state: "open", checks: "none", review: "waiting", branch: null, createdAt: null, updatedAt: null, mergedAt: null }) as const;
const board = (): Snapshot => ({
  ...snapshot(Array.from({ length: 30 }, (_, i) => task(String(i))), { prs: [pr(1), pr(2)], log: ["One."] }, Array.from({ length: 60 }, (_, i) => agent(`a${i}`, { spans: [span(i), span(i + 5, true)] }))),
  shots: Array.from({ length: 400 }, (_, i) => shot(400 - i)),
});

// Random numbers that are the same in each run.
function dice(seed: number) {
  let x = seed;
  return (below: number) => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0), (x >>> 8) % below);
}

// One random change, made with new objects only.
function step(s: Snapshot, roll: (below: number) => number, i: number): Snapshot {
  const w = s.workstreams[roll(s.workstreams.length)]!, a = s.agents[roll(s.agents.length)];
  const lane = (more: Partial<typeof w>) => ({ ...s, workstreams: s.workstreams.map((x) => (x === w ? { ...x, ...more } : x)) });
  const one = (more: Partial<Agent>) => ({ ...s, agents: s.agents.map((x) => (x === a ? { ...x, ...more } : x)) });
  const without = <T>(list: T[]) => { const at = roll(list.length || 1); return list.filter((_, n) => n !== at); };
  const mixed = <T>(list: T[]) => { const out = [...list], [x] = out.splice(roll(out.length), 1); return x === undefined ? out : (out.splice(roll(out.length + 1), 0, x), out); };
  return [
    () => ({ ...s, at: at(i) }),
    () => one({ now: roll(2) ? { at: at(i), kind: "tool", label: "Bash", detail: `Step ${i}` } : null }),
    () => one({ spans: [...(a?.spans.slice(0, -1) ?? []), span(i), span(i + 3, true)] }),
    () => one({ spans: a?.spans.slice(1) ?? [] }),
    () => ({ ...s, agents: [...s.agents, agent(`new${i}`)] }),
    () => ({ ...s, agents: roll(9) ? without(s.agents) : [] }),
    () => ({ ...s, agents: roll(2) ? mixed(s.agents) : [...s.agents].reverse() }),
    () => ({ ...s, shots: [shot(1000 + i), ...without(s.shots)] }),
    () => ({ ...s, shots: mixed(mixed(s.shots)) }),
    () => lane({ log: [`Line ${i}.`, ...w.log].slice(0, 5) }),
    () => lane({ tasks: w.tasks.map((t) => (roll(20) === 0 ? { ...t, state: "done", changes: [...t.changes, { at: at(i), state: "done" }] } : t)) }),
    () => lane({ prs: roll(4) ? [...w.prs, pr(100 + i)] : [] }),
    () => lane({ tasks: without(w.tasks) }),
    () => ({ ...s, workstreams: mixed([...s.workstreams, { ...w, id: `ws${i}` }]) }),
    () => (s.workstreams.length > 1 ? { ...s, workstreams: without(s.workstreams) } : s),
    () => (s.summaries ? { ...s, summaries: undefined } : { ...s, summaries: { on: true, note: "" } }),
    () => sent(s), // the same data with no object kept
  ][roll(17)]!();
}

test("every diff of a long random sequence gives exactly the whole snapshot", () => {
  for (const seed of [1, 2, 3]) {
    const roll = dice(seed), page = new Copy<Snapshot>();
    let now = board();
    page.take({ event: "snapshot", n: 0, data: sent(now) });
    for (let i = 0, n = 0; i < 500; i++) {
      let next = now;
      for (let k = roll(4); k >= 0; k--) next = step(next, roll, i);
      const patch = diff(now, next);
      now = next;
      if (patch) page.take(sent<LiveMessage>({ event: "diff", n: ++n, data: patch }));
      expect(page.data).toEqual(sent(now));
      expect(diff(page.data, sent(now))).toBeNull();
      expect(page.data!.shots.map((s) => s.id)).toEqual(now.shots.map((s) => s.id));
    }
  }
}, 60_000);

test("a small change gives a small message, wherever it is", () => {
  const old = board(), size = (next: Snapshot) => JSON.stringify(diff(old, next)).length;
  const [first, ...agents] = old.agents;
  expect(size({ ...old, agents: [{ ...first!, spans: [...first!.spans, span(90)] }, ...agents] })).toBeLessThan(250);
  // A new picture goes in front, and an old one leaves from the middle.
  expect(size({ ...old, shots: [shot(999), ...old.shots.filter((s) => s.id !== "shot-200")] })).toBeLessThan(300);
  expect(size({ ...old, workstreams: [{ ...old.workstreams[0]!, prs: [pr(1), { ...pr(2), state: "merged" }] }] })).toBeLessThan(200);
  expect(diff(old, sent(old))).toBeNull();
});

test("applying a diff keeps the old value and every part that did not change", () => {
  const old = sent(board()), copy = sent(old), next = { ...old, agents: old.agents.map((a, i) => (i === 3 ? { ...a, name: "New" } : a)) };
  const got = apply(old, sent(diff(old, next)!)) as Snapshot;
  expect(got).toEqual(next);
  expect(old).toEqual(copy);
  expect([got.shots, got.workstreams, got.agents[2]]).toEqual([old.shots, old.workstreams, old.agents[2]]);
  expect(got.shots === old.shots && got.workstreams === old.workstreams && got.agents[2] === old.agents[2]).toBe(true);
});

test("a gap, a diff before a snapshot and a diff that does not fit are errors", () => {
  const copy = new Copy<Snapshot>(), empty: Patch = { fields: {}, gone: [] };
  expect(() => copy.take({ event: "diff", n: 1, data: empty })).toThrow("not valid");
  expect(copy.take({ event: "snapshot", n: 4, data: board() })).toBe(true);
  expect(copy.take({ event: "alive" })).toBe(false);
  expect(copy.take({ event: "diff", n: 5, data: empty })).toBe(true);
  for (const n of [5, 7]) expect(() => copy.take({ event: "diff", n, data: empty })).toThrow("not valid");
});

test("a diff from a hostile machine cannot repeat an item, reach a prototype or leave the list", () => {
  const list = [{ id: "a", v: 1 }, { id: "b", v: 2 }], items = { items: [], gone: [], put: [] };
  const bad = [
    { ...items, order: [0, ["a", "a"]] }, { ...items, order: [0, ["a", "c"]] }, { ...items, order: [0, ["b"]] }, { ...items, order: [5, ["a"]] }, { ...items, items: [["c", { set: 1 }]] },
    { ...items, items: [["a", { fields: {}, gone: [] }], ["a", { fields: {}, gone: [] }]] },
    { from: "0", cut: "1", put: [] }, { from: 0, cut: "", put: [] }, { from: 0.5, cut: 0, put: [1] }, { from: 0, cut: 0, put: "text" }, { ...items, put: "text" }, { ...items, gone: "a" },
    { ...items, order: ["0", ["b", "a"]] }, { ...items, order: [-1, ["b"]] }, { ...items, order: [0, "ab"] }, { ...items, put: [["0", {}]] }, { ...items, put: [[9, {}]] }, { ...items, put: [[-1, {}]] }, { from: 1, cut: 5, put: [] }, { from: -1, cut: 0, put: [] }, { fields: {}, gone: [] }, {}, null,
  ];
  for (const data of bad) {
    const copy = new Copy();
    copy.take({ event: "snapshot", n: 0, data: list });
    expect(() => copy.take({ event: "diff", n: 1, data: data as unknown as Patch }), JSON.stringify(data)).toThrow("not valid");
    expect(copy.data).toBe(list);
  }
  const got = apply({ a: 1 }, JSON.parse('{"fields":{"__proto__":{"set":{"evil":1}}},"gone":[]}') as Patch) as { evil?: number };
  expect([got.evil, ({} as { evil?: number }).evil, Object.getPrototypeOf(got)]).toEqual([undefined, undefined, Object.prototype]);
});
