// @vitest-environment happy-dom
import { act, createElement } from "react";
import { expect, test } from "vitest";
import { Pager } from "../src/ui/pager.tsx";
import { cut, follow, pageFor, pagesIn, placeOf, pageWithin, useHeldPage, usePages } from "../src/ui/pages.ts";
import { mount } from "./dom.ts";

function List({ n, about }: { n: number; about?: string }) {
  const { shown, paging } = usePages(Array.from({ length: n }, (_, i) => i + 1), 10, String, { about });
  return createElement("section", null, createElement("p", null, shown.join(" ")), createElement(Pager, { ...paging, label: "Numbers" }));
}
async function show(n: number, about?: string) {
  const page = await mount(createElement(List, { n, about })), text = () => page.box.querySelector(".pager .mono")?.textContent ?? null;
  const button = (name: string) => page.box.querySelector<HTMLButtonElement>(`[aria-label="${name} page"]`)!;
  return { ...page, text, button, first: () => page.box.querySelector("p")!.textContent!.split(" ")[0], press: (name: string) => act(async () => button(name).click()), set: (n: number, about?: string) => page.draw(createElement(List, { n, about })) };
}

test("a list is cut into pages, and a page number is always a page that exists", () => {
  expect([0, 1, 10, 11, 393].map((n) => pagesIn(n, 10))).toEqual([1, 1, 1, 2, 40]);
  expect([-1, 0, 2, 9, NaN].map((p) => pageWithin(p, 4))).toEqual([1, 1, 2, 4, 1]);
  expect(cut([1, 2, 3, 4, 5], 3, 2)).toEqual([5]);
  expect(["ArrowLeft", "ArrowRight", "Home", "End", "a"].map((k) => pageFor(k, 1, 4))).toEqual([1, 2, 1, 4, null]);
});

test("nothing shows when there is one page", async () => {
  expect((await show(10)).text()).toBe(null);
});

test("the buttons and the keys turn the page, and stop at both ends", async () => {
  const { text, first, press, button, box } = await show(35), key = (k: string) => act(async () => void box.querySelector(".pager .icon")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  expect([text(), first(), button("Previous").getAttribute("aria-disabled")]).toEqual(["1 of 4", "1", "true"]);
  await press("Previous");
  expect(text()).toBe("1 of 4");
  await press("Next");
  expect([text(), first()]).toEqual(["2 of 4", "11"]);
  await key("End");
  expect([text(), first(), button("Next").getAttribute("aria-disabled")]).toEqual(["4 of 4", "31", "true"]);
  await key("ArrowLeft");
  expect(text()).toBe("3 of 4");
  await key("Home");
  expect(text()).toBe("1 of 4");
});

test("new data keeps the page, and a shorter list goes to its last page and stays there", async () => {
  const { text, press, set } = await show(35);
  await press("Next");
  await press("Next");
  await set(48);
  expect(text()).toBe("3 of 5");
  await set(12);
  expect(text()).toBe("2 of 2");
  await set(48);
  expect(text()).toBe("2 of 5");
});

test("another filter starts at page 1", async () => {
  const { text, press, set } = await show(35, "a");
  await press("Next");
  await set(35, "b");
  expect(text()).toBe("1 of 4");
});

/* New data under the reader */
const cutKeys = (keys: string[]) => Array.from({ length: pagesIn(keys.length, 3) }, (_, i) => cut(keys, i + 1, 3)), abc = [..."abcdefghi"];

test("the reader goes to the page that has most of the rows, or else stays near", () => {
  const was = placeOf(cutKeys(abc), 2), page = (keys: string[], place = was) => follow(cutKeys(keys), place).page;
  expect(follow(cutKeys(["1", ...abc]), was)).toBe(was);
  expect(page([..."dabcefghi"])).toBe(2); // only the first row jumps to the top
  expect(page([..."abcefghid"])).toBe(2);
  expect(page(["1", "2", ...abc])).toBe(3);
  expect(page([..."1234abc", "e", "f"])).toBe(3); // d is gone
  expect(page([..."adbceghif"])).toBe(2); // one on each page
  expect(page([..."d12345678e"], placeOf([["x"], ["y"], ["d", "e"]], 3))).toBe(4); // as many on both, and this one is nearer
  expect(page([..."xyz"])).toBe(1);
  expect(page(["1", "2", "3", ...abc], placeOf(cutKeys(abc), 1))).toBe(1); // the top of the list stays the top
  expect(follow([], was)).toBe(was); // no data yet
});

function Named({ keys }: { keys: string[] }) {
  const { shown, paging } = usePages(keys, 3, String);
  return createElement("section", null, createElement("p", null, shown.join("")), createElement(Pager, { ...paging, label: "Letters" }));
}
test("rows that arrive above do not take the reader's rows away, one by one or many at once", async () => {
  const { box, draw } = await mount(createElement(Named, { keys: abc })), rows = () => box.querySelector("p")!.textContent, page = () => box.querySelector(".pager .mono")!.textContent;
  await act(async () => box.querySelector<HTMLElement>('[aria-label="Next page"]')!.click());
  expect(rows()).toBe("def");
  let keys = abc;
  for (const k of ["1", "2", "3"]) {
    keys = [k, ...keys];
    await draw(createElement(Named, { keys }));
    expect([..."def"].filter((k) => rows()!.includes(k)).length).toBeGreaterThan(1);
  }
  expect([rows(), page()]).toEqual(["def", "3 of 4"]);
  await draw(createElement(Named, { keys: [..."456", ...keys] }));
  expect([rows(), page()]).toEqual(["def", "4 of 5"]);
  await act(async () => box.querySelector<HTMLElement>('[aria-label="Previous page"]')!.click());
  expect(page()).toBe("3 of 5");
});

test("a page kept outside, such as in the address, is told when its rows move", async () => {
  const told: number[] = [];
  let asked = 2;
  const Outside = ({ keys }: { keys: string[] }) => createElement(Pager, { ...useHeldPage(cutKeys(keys), asked, (n) => { told.push(n); asked = n; }), label: "Letters" });
  const { box, draw } = await mount(createElement(Outside, { keys: [] })), page = () => box.querySelector(".pager .mono")!.textContent;
  expect(told).toEqual([]); // no data yet, so the address keeps its page
  await draw(createElement(Outside, { keys: abc }));
  expect([page(), told]).toEqual(["2 of 3", []]);
  await draw(createElement(Outside, { keys: ["1", "2", "3", ...abc] }));
  expect([page(), told]).toEqual(["3 of 4", [3]]);
});
