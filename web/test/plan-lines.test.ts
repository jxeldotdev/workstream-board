import { expect, test } from "vitest";
import { wiresOf, type Box, type Row, type Wire } from "../src/map/plan-lines.ts";
import { planOf, type Plan } from "../src/map/plan-steps.ts";
import { lane, task } from "./make.ts";

const WIDE = 636, TALL = 120;
const pad = (n: number) => String(n).padStart(2, "0");
const many = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i + 1));

// Places the cards as the page does.
function place(plan: Plan): { boxes: Map<string, Box>; rows: Row[] } {
  const boxes = new Map<string, Box>(), rows: Row[] = [];
  let y = 22;
  plan.steps.forEach((s, step) => {
    for (const line of s.lines) {
      const left = (WIDE - line.length * s.width - (line.length - 1) * s.gap) / 2;
      line.forEach((c, i) => boxes.set(c.key, { x: left + i * (s.width + s.gap), y, w: s.width, h: TALL }));
      rows.push({ top: y, bottom: y + TALL, step, keys: line.map((c) => c.key) });
      y += TALL + 34;
    }
    y += 16;
  });
  return { boxes, rows };
}
function draw(lines: string[]) {
  const l = lane(lines.map((x) => task(x))), plan = planOf(l.tasks, l.edges, WIDE, new Set(), new Set()), { boxes, rows } = place(plan);
  return { boxes, plan, wires: wiresOf(boxes, rows, plan.links, plan.hubs, WIDE) };
}
// Points along a path of M, C and V.
function points(d: string): [number, number][] {
  const out: [number, number][] = [];
  let x = 0, y = 0;
  for (const [, kind, rest] of d.matchAll(/([MCV])([^MCV]*)/g)) {
    const n = rest!.trim().split(/\s+/).map(Number), was = [x, y] as const;
    if (kind === "M") [x, y] = [n[0]!, n[1]!];
    else if (kind === "V") { y = n[0]!; for (let t = 0; t <= 1; t += 0.05) out.push([x, was[1] + (y - was[1]) * t]); }
    else {
      const [a, b, c, e, f, g] = n as [number, number, number, number, number, number];
      for (let t = 0; t <= 1; t += 0.05) { const u = 1 - t; out.push([u ** 3 * was[0] + 3 * u * u * t * a + 3 * u * t * t * c + t ** 3 * f, u ** 3 * was[1] + 3 * u * u * t * b + 3 * u * t * t * e + t ** 3 * g]); }
      [x, y] = [f, g];
    }
  }
  return out;
}
const crossed = (wires: Wire[], boxes: Map<string, Box>) => wires.filter((w) => points(w.d).some(([x, y]) => [...boxes.values()].some((b) => x > b.x + 1 && x < b.x + b.w - 1 && y > b.y + 1 && y < b.y + b.h - 1))).map((w) => w.key);

const dense = many(60, (i) => { const s = Math.floor((i - 1) / 10); return s ? `${pad(i)} < ${many(10, (j) => pad((s - 1) * 10 + j)).join(" ")}` : pad(i); });
const tangle = many(60, (i) => { const deps = [i - 1, i - 7, i - 13].filter((n) => n > 0 && (i * n) % 3); return deps.length ? `${pad(i)} < ${deps.map(pad).join(" ")}` : pad(i); });
const fan = ["01", ...many(24, (i) => `${pad(i + 1)} < 01`), ...many(12, (i) => `${pad(i + 25)} < ${many(24, (j) => pad(j + 1)).join(" ")}`), "40 < 37 02 01?"];

test.each([["dense", dense], ["tangle", tangle], ["fan", fan], ["loop", ["01 < 03", "02 < 01", "03 < 02", "04 < 01 03"]]])("no line runs through a card: %s", (_, lines) => {
  const { wires, boxes } = draw(lines);
  expect(wires.length).toBeGreaterThan(3);
  expect(crossed(wires, boxes)).toEqual([]);
});

test("lines that meet keep the work small, and still say who waits for whom", () => {
  const { wires, plan } = draw(dense);
  expect(wires.length).toBe(100); // not 500
  const [hub] = plan.hubs, into = wires.filter((w) => w.to.includes("15"));
  expect(new Set(into.flatMap((w) => w.from))).toEqual(new Set(hub!.from));
});

test("a line starts under its task and ends on top of the next", () => {
  const { wires, boxes } = draw(["01", "02 < 01"]), a = boxes.get("01")!, b = boxes.get("02")!;
  expect(wires[0]!.d).toBe(`M${a.x + a.w / 2} ${a.y + a.h}V${b.y}`);
});

test("60 tasks are worked out at once", () => {
  draw(tangle);
  const from = performance.now();
  draw(dense), draw(tangle), draw(fan);
  expect(performance.now() - from).toBeLessThan(300);
});
