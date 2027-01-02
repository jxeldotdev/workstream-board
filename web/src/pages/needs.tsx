import { useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Decision } from "../../../server/messages/types.ts";
import { useMessages } from "../data/messages.ts";
import { useNow } from "../data/live.ts";
import { safeUrl } from "../data/links.ts";
import { useHidden } from "../data/hidden.ts";
import { plansIn } from "../data/linked-plans.ts";
import { askKey, laneIdOf, type Lane, type View } from "../data/model.ts";
import { askOf } from "../data/status.ts";
import { hasDeletions, needWords, plansOfSync, SYNC, useSyncNeed } from "../data/sync.ts";
import { ago, askLink, duration } from "../data/words.ts";
import { Go } from "../parts/link.tsx";
import { askTarget } from "../parts/task.tsx";
import { called, nameOf } from "../messages/words.ts";
import { goPage, openItem, setQuery, threadUrl } from "../route.ts";
import { LaneHead } from "../shell/split.tsx";
import { Message } from "../ui/message.tsx";
import { Pager } from "../ui/pager.tsx";
import { cut, pagesIn, useHeldPage, usePages } from "../ui/pages.ts";
import { ArrowIcon, RightIcon, Square } from "../ui/shapes.tsx";

const SIZE = 10;
type Row = { key: string; ahead?: true; line: ReactNode };

function Asked({ d, thread }: { d: Decision; thread: string }) {
  const wait = useNow() - Date.parse(d.at);
  return (
    <li>{d.holds ? <Square look="you" size={16} /> : <ArrowIcon />}
      <div><Go to={threadUrl(d.thread, d.id)}><b>{nameOf(d.by)} asks</b><span>{d.brief.question}</span></Go>
        <p className="mono">{thread}{!d.holds && `, going ahead with ${called(d.brief, d.brief.recommend.key)}`}</p></div>
      {wait > 60_000 && <span className="mono">{duration(wait)}</span>}</li>
  );
}

// Work that was started and that nobody is at work on. It is folded, because none of it waits on the person.
function Stopped({ lanes, hidden, open }: { lanes: Lane[]; hidden: Lane[]; open: boolean }) {
  const now = useNow(), all = lanes.flatMap((l) => l.tasks.filter((t) => t.look === "stopped").map((task) => ({ task, lane: l, plan: plansIn(l).find((p) => p.id === laneIdOf(task.id)) ?? l })));
  all.sort((a, b) => (b.task.work?.since ?? "").localeCompare(a.task.work?.since ?? ""));
  const { shown, paging } = usePages(all, SIZE, (x) => x.task.id);
  const list = useRef<HTMLUListElement>(null);
  if (!all.length) return null;
  // The fold stays at the bottom edge, so its rows would open out of sight. It stays in view above them.
  const press = () => { flushSync(() => setQuery({ stopped: open ? null : "1" }, "replace", history.state)); list.current?.scrollIntoView({ block: "start" }); };
  return <>
    <button className="fold" aria-expanded={open} onClick={press}><span className="tw"><RightIcon /></span><span>Stopped</span><span className="fold-why clip">Started, and nobody is at work on it</span><span className="mono n">{all.length}</span></button>
    {open && <><ul className="needs" aria-label="Stopped tasks" ref={list}>{shown.map(({ task: t, lane, plan }) => <li key={t.id}><Square look="stopped" size={16} />
      <div><button data-open={`task:${t.id}`} onClick={() => openItem(`task:${t.id}`)}><span>{t.title}</span></button><p className="mono">{plan.title}{hidden.includes(lane) && " (hidden)"}</p></div>
      {t.work?.since && <span className="mono">{ago(t.work.since, now)}</span>}</li>)}</ul><Pager {...paging} label="Stopped tasks" /></>}
  </>;
}

// Every question and approval that waits on the person, also in a hidden workstream, with a link where the answer goes.
// Questions in the messages come first, because work stands still for them. Those that an agent went ahead with come last.
export function NeedsLane({ view, q }: { view: View; q: URLSearchParams }) {
  const now = useNow(), { shown, hidden } = useHidden(view), { threads, waiting, ahead, status } = useMessages(), syncNeeds = useSyncNeed(view.sync);
  const decision = (d: Decision): Row => ({ key: d.id, line: <Asked key={d.id} d={d} thread={threads.find((t) => t.id === d.thread)?.title ?? ""} /> });
  const asks = [...shown, ...hidden].flatMap((lane) => lane.asks.map((ask, i): Row => {
    const key = `${lane.id}|${askKey(ask)}`, says = askOf(lane, i)!, to = askTarget(ask), plan = plansIn(lane).find((l) => l.id === ask.lane) ?? lane, url = safeUrl(ask.url), task = lane.tasks.find((t) => t.id === ask.taskId), wait = ask.since ? now - Date.parse(ask.since) : 0;
    return { key, line: (
      <li key={key}><Square look="you" size={16} />
        <div><button data-open={to} onClick={() => openItem(to)}>{ask.agentId && !ask.gate && <b>{says.who}</b>}<span>{says.text}</span></button>
          <p className="mono">{plan.title}{task && ` / ${task.title}`}{hidden.includes(lane) && " (hidden)"}{url && <> <a className="lnk" href={url} target="_blank" rel="noreferrer">{askLink(ask)}</a></>}</p></div>
        {wait > 60_000 && <span className="mono">{duration(wait)}</span>}</li>
    ) };
  }));
  // One line for all of the sync, because no agent waits for it. Its own page has each file.
  const sync: Row[] = view.sync && syncNeeds ? [{ key: "sync", line: (
    <li key="sync"><Square look="you" size={16} /><div><Go to={SYNC}><b>Sync</b><span>{needWords(view.sync, now)}</span></Go><p className="mono">{plansOfSync(view.sync, view)}</p></div></li>
  ) }] : [];
  // Deletions that wait are on the first page, however much else there is. The rest of the sync comes last.
  const questions = [...waiting.map(decision), ...asks], at = view.sync && hasDeletions(view.sync) ? Math.min(waiting.length, SIZE - 1) : questions.length;
  const mine = [...questions.slice(0, at), ...sync, ...questions.slice(at)], all = [...mine, ...ahead.map((d): Row => ({ ...decision(d), ahead: true }))];
  // Until the messages are read, nobody knows how many pages there are.
  const keys = all.length && status !== "reading" ? Array.from({ length: pagesIn(all.length, SIZE) }, (_, i) => cut(all, i + 1, SIZE).map((r) => r.key)) : [];
  const paging = useHeldPage(keys, Number(q.get("page")) || 1, (to) => goPage(to > 1 ? String(to) : "")), here = cut(all, paging.page, SIZE), after = here.filter((r) => r.ahead);
  return <>
    <LaneHead title="Waiting on you" />
    <div className="scroll"><div className="paged">
      {!mine.length && <Message title="Nothing needs you"><p>When an agent asks something, or a step needs your approval, it shows here.</p></Message>}
      <ul className="needs">{here.filter((r) => !r.ahead).map((r) => r.line)}</ul>
      {after.length > 0 && <section><h3 className="cap needs-h">Went ahead, change it if you like<span>{ahead.length}</span></h3><ul className="needs ahead">{after.map((r) => r.line)}</ul></section>}
      <Pager {...paging} label="Waiting on you" />
      <Stopped lanes={[...shown, ...hidden]} hidden={hidden} open={q.get("stopped") === "1"} />
    </div></div>
  </>;
}
