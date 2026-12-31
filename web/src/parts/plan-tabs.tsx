import { useEffect, useRef } from "react";
import { holds, plansIn } from "../data/linked-plans.ts";
import type { Lane, View } from "../data/model.ts";
import { doneOf, statusOf } from "../data/status.ts";
import { planUrl, workstreamUrl } from "../route.ts";
import { Square } from "../ui/shapes.tsx";
import { Go } from "./link.tsx";

// The plans of one workstream: all of them together, or one alone. A workstream of one plan has no such bar.
export function PlanTabs({ lane, view }: { lane: Lane; view: View }) {
  const whole = view.lanes.find((l) => holds(l, lane.id));
  // On a phone the bar is wider than the screen, so the chosen plan moves into sight.
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = bar.current, on = el?.querySelector<HTMLElement>("[aria-current]");
    if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
  }, [lane.id, lane.top]);
  if (!whole?.plans.length) return null;
  const tab = (l: Lane, to: string, name: string) => {
    const { look, word } = statusOf(l);
    return <Go key={to} to={to} aria-current={l === lane ? "page" : undefined} title={name}><Square look={look} size={14} /><span className="clip">{name}</span><span className="sr">, {word}</span><span className="mono num">{doneOf(l)}/{l.tasks.length}</span></Go>;
  };
  return <nav className="plans" ref={bar} aria-label="Plans of this workstream">{tab(whole, workstreamUrl(whole.id), "All plans")}{plansIn(whole).map((p) => tab(p, planUrl(p), p.title))}</nav>;
}
