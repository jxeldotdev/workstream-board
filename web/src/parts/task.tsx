import { memo } from "react";
import type { Ask, Gate, PullRequest } from "../../../server/types.ts";
import { safeUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import type { Lane, Look, TaskView } from "../data/model.ts";
import { isOver, prAsked, prViews } from "../data/prs.ts";
import { ago, LOOK } from "../data/words.ts";
import { openItem, type OpenKey } from "../route.ts";
import { Pager } from "../ui/pager.tsx";
import { usePages } from "../ui/pages.ts";
import { Diamond, Square } from "../ui/shapes.tsx";

// Where a request leads: its task, the agent that asks, or the workstream.
export const askTarget = (a: Ask, wsId: string): OpenKey => (a.taskId ? `task:${a.taskId}` : a.agentId && !a.gate ? `agent:${a.agentId}` : `ws:${wsId}`);

export const TaskRow = memo(({ task: t }: { task: TaskView }) => (
  <li><button className="trow" data-open={`task:${t.id}`} onClick={() => openItem(`task:${t.id}`)}>
    <Square look={t.look} size={14} /><span className="clip"><span className="mono">{t.nn}</span> {t.title}</span><span className="mono">{LOOK[t.look]}</span>
  </button></li>
));

const TASKS = 10;
export function TaskList({ tasks, label }: { tasks: TaskView[]; label: string }) {
  const { shown, paging } = usePages(tasks, TASKS, (t) => t.id);
  return <><ul className="rows">{shown.map((t) => <TaskRow key={t.id} task={t} />)}</ul><Pager {...paging} label={label} /></>;
}

export function GateRow({ gate: g }: { gate: Gate }) {
  const passed = /^(approved|done|passed|merged)/i.test(g.state);
  return <li className="trow gate"><Diamond size={16} look={g.open ? "you" : passed ? "passed" : "later"} /><span>{g.name}</span><span className="mono">{g.state}</span></li>;
}

export const PR_LOOK: Record<PullRequest["state"], Look> = { open: "review", draft: "ready", merged: "main", closed: "waiting", unknown: "waiting" };
const PR_STATE: Record<PullRequest["state"], string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed", unknown: "State unknown" };
const CHECKS: Record<PullRequest["checks"], string> = { passing: "Checks pass", failing: "Checks fail", pending: "Checks running", none: "No checks", unknown: "" };
const REVIEW: Record<PullRequest["review"], string> = { approved: "Approved", changes: "Changes asked", waiting: "Waiting for review", unknown: "" };

// What stands in the way of an open one, or that nothing does.
export const prTrouble = (p: PullRequest): string[] => (isOver(p) ? [] : [p.checks === "failing" || p.checks === "pending" ? CHECKS[p.checks] : "", p.review === "changes" || p.review === "approved" ? REVIEW[p.review] : ""].filter(Boolean));

export const PrRow = memo(({ pr: p, asked }: { pr: PullRequest; asked: boolean }) => {
  const now = useNow(), url = safeUrl(p.url), over = isOver(p);
  const words = [PR_STATE[p.state], over ? "" : CHECKS[p.checks], over ? "" : REVIEW[p.review], p.updatedAt ? ago(p.updatedAt, now) : ""].filter(Boolean);
  const body = <>
    <Square look={asked ? "you" : PR_LOOK[p.state]} size={14} />
    <span><span className="ttl2">{p.title || p.repo}</span> <span className="mono">#{p.number}</span><span className="bits mono">{words.map((w) => <span key={w} className={/fail|asked/.test(w) ? "bad" : ""}>{w}</span>)}</span></span>
  </>;
  return <li>{url ? <a className="prrow" href={url} target="_blank" rel="noreferrer">{body}</a> : <div className="prrow">{body}</div>}</li>;
});

const FEW = 5;
// What needs something comes first. A long list has pages, or leads to the page that sorts them.
export function PrList({ prs, lane, all }: { prs: PullRequest[]; lane: Lane; all?: () => void }) {
  const keys = new Set(prs.map((p) => p.key)), list = prViews(lane).map((v) => v.pr).filter((p) => keys.has(p.key)), { shown, paging } = usePages(list, FEW, (p) => p.key);
  return <>
    <ul className="rows">{shown.map((p) => <PrRow key={p.key} pr={p} asked={prAsked(lane, p)} />)}</ul>
    {!all ? <Pager {...paging} label="Pull requests" /> : list.length > FEW && <button className="more" onClick={all}>See all {list.length}</button>}
  </>;
}
