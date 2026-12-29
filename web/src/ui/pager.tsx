import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { pageFor, type Paging } from "./pages.ts";
import { RightIcon } from "./shapes.tsx";
import "./pager.css";

// The nearest box around the list that scrolls.
function scrollerOf(el: Element | null): Element | null {
  while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
  return el;
}

// Previous, "2 of 4" and next. Put it last in the element that holds the list: it stays in sight at the bottom of it.
// `label` says what the pages are of, such as "Finished agents". `name` is the name of this page, if it has one.
export function Pager({ page, pages, onPage, label, name }: Paging & { label: string; name?: string }) {
  const box = useRef<HTMLDivElement>(null), pressed = useRef(false);
  // The new page starts at its top, also when the reader was far down in the last one.
  useLayoutEffect(() => {
    const list = box.current?.parentElement, scroller = pressed.current && list ? scrollerOf(list.parentElement) : null;
    pressed.current = false;
    if (!list || !scroller) return;
    const over = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (over < 0) scroller.scrollTop += over;
  }, [page]);
  if (pages < 2) return null;
  const to = (next: number) => {
    if (next === page || next < 1 || next > pages) return;
    pressed.current = true;
    onPage(next);
  };
  const key = (e: KeyboardEvent) => {
    const next = e.ctrlKey || e.metaKey || e.altKey ? null : pageFor(e.key, page, pages);
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    to(next);
  };
  // aria-disabled, because `disabled` would take the focus away on the first and the last page.
  const step = (by: 1 | -1, words: string) => <button className="icon" aria-label={words} title={words} aria-disabled={page + by < 1 || page + by > pages} onClick={() => to(page + by)}><RightIcon /></button>;
  return (
    <div className="pager" ref={box} role="group" aria-label={`${label}, pages`} onKeyDown={key}>
      {step(-1, "Previous page")}<span className="mono num" aria-live="polite">{page} of {pages}{name && <span className="sr">, {name}</span>}</span>{step(1, "Next page")}
    </div>
  );
}
