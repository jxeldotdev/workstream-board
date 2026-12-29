// @vitest-environment happy-dom
import { createElement, Fragment } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { drop, mount, pass, send, serve } from "./dom.ts";
import { snapshot } from "./make.ts";
import { connect } from "../src/data/live.ts";
import { useJson } from "../src/data/load.ts";

const Part = ({ url, stamp }: { url: string | null; stamp: string }) => {
  const { data, failed } = useJson<string>(url, stamp);
  return createElement("p", null, failed ? "failed" : (data ?? "reading"));
};
const part = (url: string | null, stamp = "1") => createElement(Part, { url, stamp });
beforeEach(() => void vi.useFakeTimers());

test("a read that failed is tried again by itself", async () => {
  let works = false;
  serve(() => (works ? "text" : null));
  const { box } = await mount(part("/a"));
  await pass(10);
  expect(box.textContent).toBe("failed");
  works = true;
  await pass(6000);
  expect(box.textContent).toBe("text");
});

test("a read that failed is tried again at once when the connection is back", async () => {
  let works = false;
  serve(() => (works ? "text" : null));
  connect();
  send("snapshot", snapshot([]));
  const { box } = await mount(part("/b"));
  await pass(10);
  works = true;
  drop();
  await pass(1100);
  send("snapshot", snapshot([]));
  await pass(1000);
  expect(box.textContent).toBe("text");
});

test("two parts that show one address share the request", async () => {
  const asked = serve(() => "text"), { box } = await mount(createElement(Fragment, null, part("/c"), part("/c")));
  await pass(10);
  expect(box.textContent).toBe("texttext");
  expect(asked).toEqual(["/c"]);
});

test("a part that opens again reads only when the stamp is new", async () => {
  const asked = serve(() => "text");
  await (await mount(part("/d", "1"))).leave();
  await pass(10);
  const first = await mount(part("/d", "1"));
  await pass(10);
  await first.leave();
  const again = await mount(part("/d", "1"));
  await pass(5000);
  expect(asked).toEqual(["/d"]);
  await again.draw(part("/d", "2"));
  await pass(5000);
  expect(asked).toEqual(["/d", "/d"]);
});

test("without an address nothing is read", async () => {
  const asked = serve(() => "text"), { box } = await mount(part(null));
  await pass(5000);
  expect([asked, box.textContent]).toEqual([[], "reading"]);
});

test("texts that nobody shows do not pile up", async () => {
  const asked = serve(() => "text");
  for (let i = 0; i < 30; i++) {
    const { leave } = await mount(part(`/many/${i}`));
    await pass(10);
    await leave();
  }
  asked.length = 0;
  await mount(part("/many/29"));
  await mount(part("/many/0"));
  await pass(10);
  expect(asked).toEqual(["/many/0"]);
});
