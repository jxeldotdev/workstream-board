import { expect, test } from "vitest";
import { dropped, fresh, hidden, stale } from "../src/data/link-state.ts";

const MINUTE = 60_000;

test("a dropped line keeps the time of the last news", () => {
  expect(dropped(fresh(1000), true, 5000, 2000)).toEqual({ state: "lost", at: 5000, retryAt: 7000, old: false });
  expect(dropped(dropped(fresh(1000), true, 5000, 2000), false, 9000, 2000).at).toBe(5000);
});

test("a tab that cannot connect again says how old its data is", () => {
  const away = hidden(fresh(0), true, 5000);
  expect(away).toMatchObject({ state: "live", at: 5000 });
  expect(dropped(away, false, 10 * MINUTE, 1000).at).toBe(5000);
  expect(hidden(away, false, 10 * MINUTE).at).toBe(5000);
});

test("stale data shows as lost, with the time it stopped, until the next snapshot", () => {
  const link = stale(fresh(9000), "1970-01-01T00:00:04Z");
  expect(link).toEqual({ state: "lost", at: 4000, retryAt: 0, old: true });
  expect(stale(fresh(9000), "not a time").at).toBe(9000);
  expect(hidden(link, true, 20_000).at).toBe(4000);
  expect(fresh(12_000).old).toBe(false);
});
