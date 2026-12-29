// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { mount } from "./dom.ts";
import { Copy } from "../src/ui/copy.tsx";
import { Crash } from "../src/ui/crash.tsx";
import { Diagram } from "../src/ui/diagram.tsx";

afterEach(() => void vi.unstubAllGlobals());

test("an error while drawing shows a message, not an empty page", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Bad = () => { throw new Error("no story"); };
  const { box } = await mount(createElement(Crash, { title: "The page stopped", children: createElement(Bad) }));
  expect(box.querySelector("[role=alert] h3")?.textContent).toBe("The page stopped");
  expect(box.querySelector("button")?.textContent).toBe("Load again");
});

test("the copy button says when it could not copy", async () => {
  const { box } = await mount(createElement(Copy, { text: () => "ls", what: "the command" })), button = box.querySelector("button")!;
  vi.stubGlobal("navigator", {});
  await act(async () => button.click());
  expect(button.textContent).toContain("Not copied");
  const copied: string[] = [];
  vi.stubGlobal("navigator", { clipboard: { writeText: async (s: string) => void copied.push(s) } });
  await act(async () => button.click());
  expect(button.textContent).toContain("Copied");
  expect(copied).toEqual(["ls"]);
});

test("a diagram is named after the heading above it", async () => {
  vi.doMock("../src/ui/mermaid.ts", () => ({ draw: async () => document.createElementNS("http://www.w3.org/2000/svg", "svg") }));
  Object.defineProperty(document, "fonts", { value: { load: async () => [] } });
  const { box } = await mount(createElement("div", { className: "md" }, createElement("h3", null, "How data flows"), createElement("p", null, "Text"), createElement(Diagram, { source: "graph TD" })));
  await act(() => vi.waitFor(() => { if (!box.querySelector("svg")) throw new Error("not drawn"); }));
  expect(box.querySelector("[role=region]")?.getAttribute("aria-label")).toBe("Diagram: How data flows");
  expect(box.querySelector("svg")?.getAttribute("aria-label")).toBe("Diagram: How data flows");
});
