import { expect, test } from "vitest";
import { gapsOf, tracks, type Pass } from "../src/map/tracks.ts";

const rows = [{ top: 20, bottom: 54 }, { top: 74, bottom: 108 }];
const gaps = gapsOf(rows, 6, 200);
const pass = (from: string, y1: number, y2: number, cols = [0]): Pass => ({ from, y1, y2, cols });
const touches = (y: number | null) => y !== null && rows.some((r) => y > r.top - 4 && y < r.bottom + 4);

test("the free heights of a column are above, between and under its rows", () => {
  expect(gaps).toEqual([{ top: 6, bottom: 16 }, { top: 58, bottom: 70 }, { top: 112, bottom: 200 }]);
  expect(gapsOf([], 0, 10)).toEqual([{ top: 0, bottom: 10 }]);
});

test("two sources that pass in one gap keep apart, in the order of the tasks they go to", () => {
  const [[to07], [to05]] = tracks([pass("02", 128, 90), pass("04", 182, 36)], [gaps]) as [[number], [number]];
  expect(to07 - to05).toBeGreaterThanOrEqual(5);
});

test("the lines of one source share a height", () => {
  const [[a], [b]] = tracks([pass("02", 60, 62), pass("02", 60, 66)], [gaps]) as [[number], [number]];
  expect(a).toBe(b);
});

test("under a short column a line runs level with its task", () => {
  expect(tracks([pass("02", 20, 150)], [gaps])).toEqual([[150]]);
});

test("many lines never touch a row and never share a height", () => {
  const all = tracks(Array.from({ length: 12 }, (_, i) => pass(`s${i}`, i * 15, 64)), [gaps]).flat();
  expect(all.some(touches)).toBe(false);
  expect(new Set(all).size).toBe(12);
});

test("each column that a line passes has its own free height", () => {
  const other = gapsOf([{ top: 0, bottom: 80 }], -14, 200), [ys] = tracks([pass("01", 64, 64, [0, 1])], [gaps, other]);
  expect(ys).toEqual([64, 88]);
});
