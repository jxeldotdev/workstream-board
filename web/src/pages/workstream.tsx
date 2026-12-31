import { useCallback, useEffect } from "react";
import { plansIn } from "../data/linked-plans.ts";
import type { Lane } from "../data/model.ts";
import { goalOfLane } from "../data/brief.ts";
import { askOf } from "../data/status.ts";
import { AgentList } from "../parts/agents.tsx";
import { FullButton, useFullScreen } from "../parts/full-screen.tsx";
import { askTarget } from "../parts/task.tsx";
import { closeFull, openItem, PLAN, setQuery } from "../route.ts";
import { PullRequests } from "./pull-requests.tsx";
import { LaneHead } from "../shell/split.tsx";
import { CollapseIcon, FileIcon, Square, WarnIcon } from "../ui/shapes.tsx";
import { PlanGoal, PlanView } from "../map/plan-view.tsx";

// What waits on the person in this workstream, in the words of who asks.
export function AskBar({ lane }: { lane: Lane }) {
  const ask = askOf(lane), first = lane.asks[0], more = lane.asks.length - 1;
  if (!ask || !first) return null;
  const to = askTarget(first);
  return (
    <button className="ask" data-open={to} onClick={() => openItem(to)}>
      <Square look="you" size={16} /><span className="ask-t"><b>{ask.who}</b> {ask.text}</span>
      {more > 0 && <span className="mono">{more} more</span>}<span className="btn">See the question</span>
    </button>
  );
}

function LeaveFull() {
  const button = useFullScreen(PLAN);
  return <button className="icon" ref={button} title="Leave full screen" aria-label="Leave full screen" onClick={closeFull}><CollapseIcon /></button>;
}

// The plan: its goal in one sentence, then the graph. Without a plan, who works here.
function PlanBody({ lane, open, full, stage }: { lane: Lane; open: string | null; full: boolean; stage: string | null }) {
  const planned = lane.kind === "plan", goal = planned && goalOfLane(lane.summary), onOpen = useCallback((id: string) => openItem(`task:${id}`), []);
  return <>
    {goal && <PlanGoal text={goal} />}
    {lane.tasks.length > 0 ? <PlanView lane={lane} asked={stage} openTask={open?.startsWith("task:") ? open.slice(5) : null} onOpen={onOpen} full={full} />
      : <div className="scroll"><p className="lane-note">{planned ? "This plan has no tasks yet." : "These sessions belong to no plan."}</p><AgentList agents={lane.agents} /></div>}
  </>;
}

// The left lane. Several pull requests get a tab beside the plan.
export function PlanLane({ lane, open, full, q }: { lane: Lane; open: string | null; full: boolean; q: URLSearchParams }) {
  const docs = `ws:${lane.id}` as const, odd = `ws:${plansIn(lane).find((l) => l.problems.length)?.id}` as const, planned = lane.kind === "plan", several = !full && lane.prs.length > 1, prs = several && q.get("pane") === "prs", name = planned ? "Plan" : "Agents";
  useEffect(() => { if (q.has("full") && !lane.tasks.length) closeFull(); }, [q, lane.tasks.length]);
  const tab = (on: boolean, pane: string | null, label: string) => <button className="tab" aria-pressed={on} onClick={() => setQuery({ pane, prs: null }, "replace")}>{label}{pane && <span className="mono">{lane.prs.length}</span>}</button>;
  return <>
    <LaneHead title={full ? lane.title : prs ? "Pull requests" : name} tabs={several && <div className="pane-tabs" role="group" aria-label="Show">{tab(!prs, null, name)}{tab(prs, "prs", "Pull requests")}</div>}>
      {lane.problems.length > 0 && <button className="lane-b" data-open={odd} onClick={() => openItem(odd)}><WarnIcon />{lane.problems.length} not readable</button>}
      {planned && <button className="lane-b docs" aria-label="Documents" data-open={docs} onClick={() => openItem(docs, "plan.md")}><FileIcon /><span>Documents</span></button>}
      {!prs && lane.tasks.length > 0 && (full ? <LeaveFull /> : <FullButton id={PLAN} />)}
    </LaneHead>
    {prs ? <PullRequests lane={lane} group={q.get("prs")} /> : <PlanBody lane={lane} open={open} full={full} stage={q.get("stage")} />}
  </>;
}
