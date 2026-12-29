import { expect, test } from "vitest";
import { fitIn, keepIn, pinch, reveal, startAt, within, zoomAt } from "../src/map/pan.ts";

const box = { w: 675, h: 700 }, plan = { w: 636, h: 2000 };
const under = (v: { x: number; y: number; k: number }, x: number, y: number) => [(x - v.x) / v.k, (y - v.y) / v.k].map((n) => Math.round(n * 1000) / 1000);

test("a zoom keeps what is under the pointer there", () => {
  const v = { x: 20, y: -300, k: 1 }, z = zoomAt(v, 1.7, { x: 400, y: 250 });
  expect(z.k).toBe(1.7);
  expect(under(z, 400, 250)).toEqual(under(v, 400, 250));
});

test("zoom stays between 40% and 200%, and from a smaller fit it only goes in", () => {
  expect([within(9, 1), within(0.1, 1), within(0.1, 0.2), within(0.3, 0.2)]).toEqual([2, 0.4, 0.2, 0.3]);
});

test("two fingers keep what they hold", () => {
  const v = { x: 10, y: 20, k: 1 }, z = pinch(v, [{ x: 100, y: 100 }, { x: 200, y: 100 }], [{ x: 90, y: 150 }, { x: 240, y: 150 }]);
  expect(z.k).toBe(1.5);
  expect(under(z, 90, 150)).toEqual(under(v, 100, 100));
  expect(under(z, 240, 150)).toEqual(under(v, 200, 100));
});

test("the plan never leaves the box", () => {
  for (const [x, y] of [[9e3, 9e3], [-9e3, -9e3]] as const) {
    const v = keepIn({ x, y, k: 1 }, plan, box);
    expect(Math.min(v.x + plan.w, box.w) - Math.max(v.x, 0)).toBe(90);
    expect(Math.min(v.y + plan.h, box.h) - Math.max(v.y, 0)).toBe(90);
  }
  expect(keepIn({ x: 5, y: -40, k: 1 }, plan, box)).toEqual({ x: 5, y: -40, k: 1 });
});

test("fit shows all of it, and never larger than life", () => {
  const v = fitIn(plan, box);
  expect(v.k).toBeLessThan(0.4);
  expect(v.y).toBeGreaterThanOrEqual(0);
  expect(v.y + plan.h * v.k).toBeLessThanOrEqual(box.h);
  expect(fitIn({ w: 100, h: 100 }, box).k).toBe(1);
});

test("the plan opens in full size with what runs now in sight", () => {
  const card = { x: 300, y: 1500, w: 150, h: 120 }, v = startAt(plan, box, card);
  expect(v.k).toBe(1);
  expect(v.y + card.y).toBeGreaterThan(0);
  expect(v.y + card.y + card.h).toBeLessThan(box.h);
  const phone = startAt(plan, { w: 390, h: 600 }, { ...card, x: 480 });
  expect(phone.x + 480 + 150).toBeLessThanOrEqual(390);
  expect(startAt({ w: 636, h: 400 }, box, card)).toMatchObject({ y: 16, k: 1 });
});

test("a card out of sight comes in by the smallest move", () => {
  const v = { x: 0, y: 0, k: 1 };
  expect(reveal(v, { x: 50, y: 50, w: 100, h: 100 }, box)).toEqual(v);
  expect(reveal(v, { x: 50, y: 900, w: 100, h: 100 }, box).y).toBe(700 - 16 - 1000);
});

test("a plan that nearly fits shows whole, and a longer one never cuts the card at the top", () => {
  expect(startAt({ w: 636, h: 660 }, box, { x: 0, y: 500, w: 150, h: 120 }).k).toBeCloseTo((700 - 16 - 66) / 660);
  expect(startAt({ w: 636, h: 700 }, box, { x: 0, y: 500, w: 150, h: 120 }).k).toBe(1); // its text would be under 11px
  const rows = [22, 200, 420, 700, 990, 1400], now = { x: 100, y: 990, w: 150, h: 120 }, v = startAt({ w: 636, h: 1600 }, box, now, rows);
  expect(rows.map((top) => top + v.y)).toContain(16);
  expect([v.y + now.y >= 0, v.y + now.y + now.h <= box.h]).toEqual([true, true]);
  expect(startAt({ w: 636, h: 1600 }, box, { ...now, y: 22 }, rows).y).toBe(-6);
});
