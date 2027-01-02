import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { isFinished, type Lane } from "../data/model.ts";
import { setQuery } from "../route.ts";
import { Pager } from "../ui/pager.tsx";
import { DownIcon } from "../ui/shapes.tsx";
import { PlanGraph } from "./plan-graph.tsx";
import { pageNow, pagePlan, pagesOf, WHOLE, type Here, type PlanPage } from "./plan-pages.ts";
import "./plan-view.css";

const SAYS: Record<PlanPage["state"], string> = { you: ", needs you", running: ", running", stopped: ", stopped", open: "", done: "" };
type Props = { lane: Lane; asked: string | null; openTask: string | null; onOpen: (taskId: string) => void; full: boolean };

// The goal of the plan on one line. It opens when it does not fit.
export function PlanGoal({ text }: { text: string }) {
  const box = useRef<HTMLSpanElement>(null), [long, setLong] = useState(false), [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = box.current!, fits = () => { if (!open) setLong(el.scrollWidth > el.clientWidth); }, size = new ResizeObserver(fits);
    size.observe(el);
    fits();
    return () => size.disconnect();
  }, [text, open]);
  return <button className={`plan-goal${long ? " opens" : ""}`} aria-expanded={long ? open : undefined} title={long && !open ? text : undefined} onClick={() => long && setOpen(!open)}><span className={open ? "" : "clip"} ref={box}>{text}</span><DownIcon /></button>;
}

// The graph of a plan. A large plan shows one page at a time, and the address names it as `stage`.
export function PlanView({ lane, asked, openTask, onOpen, full }: Props) {
  const last = useRef<Here>(null), had = useRef<PlanPage[]>([]), box = useRef<HTMLDivElement>(null), back = useRef(false); // back: the focus was in the graph
  const pages = useMemo(() => pagesOf(lane, had.current), [lane]), { key, moved } = pageNow(pages, { asked, task: openTask }, last.current);
  useLayoutEffect(() => {
    had.current = pages;
    last.current = { asked: pages.length ? key : asked, task: openTask, key };
    // After a move, closing the task stays on its page, and Back goes to the page of before.
    if (pages.length && asked !== key) setQuery({ stage: key }, "replace", moved ? { opened: false } : history.state);
  });
  // Each page draws a new graph. The focus goes along when it was in the old one.
  useLayoutEffect(() => {
    if (back.current) box.current?.querySelector<HTMLElement>(".pg-box")?.focus({ preventScroll: true });
    back.current = false;
  }, [key]);
  const at = pages.findIndex((p) => p.key === key), page = pages[at], part = useMemo(() => page && pagePlan(lane, page), [lane, page]);
  if (!pages.length) return <div className="graph-box"><PlanGraph workstream={lane} openTask={openTask} onOpen={onOpen} full={full} /></div>;

  // With a window open, the page turns in the same step of the history. Closing the window then stays on this page, and Back never opens it again.
  const show = (to: string) => (new URLSearchParams(location.search).has("open") ? setQuery({ stage: to }, "replace", { opened: false }) : setQuery({ stage: to })), turn = (n: number) => show(pages[n - 1]!.key), done = page?.done ?? lane.tasks.filter(isFinished).length, n = (page ?? lane).tasks.length;
  const keys = (e: KeyboardEvent) => {
    const by = { PageUp: -1, PageDown: 1 }[e.key], next = page && by && pages[at + by];
    if (!by || !page || e.target instanceof HTMLSelectElement) return;
    e.preventDefault();
    if (!next) return;
    if ((e.target as Element).closest(".pg")) back.current = true;
    show(next.key);
  };
  // Tasks on other pages that need the person. A press goes to the next page that has one.
  const asks = (p: PlanPage) => p.tasks.filter((t) => t.look === "you").length, others = page ? [...pages.slice(at + 1), ...pages.slice(0, at)].filter(asks) : [], waiting = others.reduce((sum, p) => sum + asks(p), 0);
  const whole = lane.plans.length ? "All plans" : "Whole plan", option = (p: PlanPage) => <option key={p.key} value={p.key}>{p.name}: {p.done} of {p.tasks.length} done{SAYS[p.state]}</option>;
  return (
    <div className="plan-view" ref={box} onKeyDown={keys}>
      <div className="plan-bar">
        <label className="plan-pick">
          <b className="clip">{page?.name ?? whole}</b><DownIcon /><span className="mono num">{done} of {n} done</span>{page?.plan && <span className="plan-of clip" title={page.plan}>{page.plan}</span>}
          <select aria-label="Page of the plan" value={key} onChange={(e) => show(e.target.value)}>
            {[...Map.groupBy(pages, (p) => p.plan ?? p.key)].map(([name, some]) => (some[0]!.plan ? <optgroup key={name} label={name}>{some.map(option)}</optgroup> : some.map(option)))}
            <option value={WHOLE}>{whole}</option>
          </select>
        </label>
        {waiting > 0 && <button className="plan-need" title={`Needs you: ${others.map((p) => p.name).join(", ")}`} aria-label={`${waiting} on other pages ${waiting === 1 ? "needs" : "need"} you. Go to ${others[0]!.name}`} onClick={() => show(others[0]!.key)}><b>{waiting}</b><span>{waiting === 1 ? "needs" : "need"} you</span></button>}
        {page && <Pager page={at + 1} pages={pages.length} onPage={turn} label="Plan" name={page.name} />}
      </div>
      <div className="graph-box">
        <PlanGraph workstream={part?.lane ?? lane} page={page} beyond={part?.beyond} quiet={part?.quiet} openTask={openTask} onOpen={onOpen} full={full} />
      </div>
    </div>
  );
}
