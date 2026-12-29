import { expect, test } from "vitest";
import { boxOf, EDGE, firstPlace, fit, isSheet, keepPlace, LEAST, moved, readPlace, resized, type Place, type Size } from "../src/window/place.ts";

const screen: Size = { w: 1440, h: 1000 }, small: Size = { w: 760, h: 440 };
const inside = (p: Place, s: Size) => {
  const b = boxOf(p, s);
  expect(b.left).toBeGreaterThanOrEqual(0);
  expect(b.top).toBeGreaterThanOrEqual(0);
  expect(b.left + b.width).toBeLessThanOrEqual(s.w);
  expect(b.top + b.height).toBeLessThanOrEqual(s.h);
};
function store(start: Record<string, string> = {}) {
  const kept = { ...start };
  return { kept, getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v) };
}

test("the first place is the bottom right corner, and is small", () => {
  const b = boxOf(firstPlace(screen), screen);
  expect([b.width, b.height, b.left + b.width, b.top + b.height]).toEqual([400, 470, 1440 - EDGE, 1000 - EDGE]);
  expect((b.width * b.height) / (1440 * 1000)).toBeLessThan(0.15);
});
test("no move, size or screen puts the window outside the screen", () => {
  for (const s of [screen, small, { w: 720, h: 420 }]) {
    for (const [x, y] of [[-9999, -9999], [9999, 9999], [-9999, 9999], [30, -9999]] as const) {
      inside(moved(firstPlace(s), x, y, s), s);
      for (const side of ["n", "s", "w", "e", "nw", "ne", "sw", "se"]) inside(resized(firstPlace(s), side, x, y, s), s);
    }
    inside({ ...firstPlace(s), big: true }, s);
  }
});
test("an edge that is pulled too far stops, and the other edges stand still", () => {
  const p = fit({ w: 600, h: 500, right: 200, bottom: 200, big: false }, screen), before = boxOf(p, screen);
  const thin = boxOf(resized(p, "w", 5000, 0, screen), screen), low = boxOf(resized(p, "n", 0, 5000, screen), screen);
  expect([thin.width, thin.left + thin.width, thin.top]).toEqual([LEAST.w, before.left + before.width, before.top]);
  expect([low.height, low.top + low.height, low.left]).toEqual([LEAST.h, before.top + before.height, before.left]);
  const wide = boxOf(resized(p, "se", 5000, 5000, screen), screen);
  expect([wide.left, wide.top, wide.left + wide.width]).toEqual([before.left, before.top, 1440 - EDGE]);
});
test("the place is kept, also through a time on a smaller screen", () => {
  const s = store(), p = { w: 700, h: 640, right: 500, bottom: 120, big: true };
  keepPlace(s, p);
  expect(readPlace(s, small)).toEqual(p);
  inside({ ...readPlace(s, small), big: false }, small);
  expect(readPlace(s, screen)).toEqual(p);
});
test("a kept place that makes no sense means the first place", () => {
  for (const text of ["", "null", "{", '{"w":"wide"}', '{"w":1,"h":null,"right":0,"bottom":0}']) expect(readPlace(store({ "board:task-window": text }), screen)).toEqual(firstPlace(screen));
  const shut = { getItem: () => { throw new Error("off"); }, setItem: () => { throw new Error("off"); } };
  expect(readPlace(shut, screen)).toEqual(firstPlace(screen));
  expect(() => keepPlace(shut, firstPlace(screen))).not.toThrow();
});
test("a phone gets a sheet, a laptop does not", () => {
  expect([{ w: 390, h: 844 }, { w: 844, h: 390 }, { w: 360, h: 250 }].map(isSheet)).toEqual([true, true, true]);
  expect([screen, { w: 1024, h: 768 }].map(isSheet)).toEqual([false, false]);
});
