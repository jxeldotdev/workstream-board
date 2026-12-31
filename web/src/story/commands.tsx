import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Agent } from "../../../server/types.ts";
import { useLive, useNow } from "../data/live.ts";
import { planWith } from "../data/linked-plans.ts";
import { clock, day, duration } from "../data/words.ts";
import { openTarget, setQuery, useRoute } from "../route.ts";
import { Copy } from "../ui/copy.tsx";
import { DownIcon } from "../ui/shapes.tsx";
import { Again, Entry, Message, Note, Skeleton, Trouble, type OnOpen } from "./command-lines.tsx";
import { useOutput } from "./command-load.ts";
import { asText, inTab, type Tab } from "./command-log.ts";
import "./output.css";

const AT_END = 40; // this close to the end counts as the end
const TABS: [Tab, string][] = [["all", "Everything"], ["say", "Messages"], ["bad", "Failed only"]];
const setTab = (tab: Tab) => setQuery({ tab: tab === "all" ? null : tab }, "replace");

// The technical log: every prompt, message and tool call. It loads when somebody opens it.
export function CommandLog({ agent }: { agent: Agent }) {
  const { view, state, at } = useLive(), now = useNow(), lost = state === "lost", asked = useRoute().q.get("tab");
  const lane = planWith(view, agent.workstreamId), machine = view?.machines.find((m) => m.name === agent.machine);
  const tab = TABS.find(([t]) => t === asked)?.[0] ?? "all", [away, setAway] = useState(false);
  const box = useRef<HTMLDivElement>(null), place = useRef({ end: true, id: "", top: 0 }), seen = useRef("");

  // Notes what is being read just before the list changes, so it can stay where it is.
  const hold = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top, first = [...el.querySelectorAll<HTMLElement>("[data-e]")].find((li) => li.getBoundingClientRect().bottom > top);
    place.current = { end: el.scrollHeight - el.scrollTop - el.clientHeight < AT_END, id: first?.dataset.e ?? "", top: (first?.getBoundingClientRect().top ?? top) - top };
  }, []);
  const { log, problem, older, pull, loadOlder, restart } = useOutput(agent.id, `${agent.lastAt} ${lost} ${machine?.ok}`, hold);

  const look = () => {
    const el = box.current;
    if (!el) return;
    const end = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
    if (end) seen.current = log?.entries[0]?.id ?? "";
    setAway(!end);
  };
  const toEnd = () => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; };
  useLayoutEffect(() => {
    const el = box.current, p = place.current;
    if (!el) return;
    const li = !p.end && p.id && el.querySelector(`[data-e="${CSS.escape(p.id)}"]`);
    if (p.end) toEnd();
    else if (li) el.scrollTop += li.getBoundingClientRect().top - el.getBoundingClientRect().top - p.top;
    look();
  }, [log, older]);
  useLayoutEffect(() => { toEnd(); look(); }, [tab]);

  const latest = useRef(lane);
  latest.current = lane;
  const onOpen = useCallback<OnOpen>((to) => !!latest.current && openTarget(latest.current, to), []);
  const all = log?.entries ?? [], more = !!log?.next, works = agent.status === "working" && !lost;
  const list = useMemo(() => all.filter((e) => inTab(e, tab)).reverse(), [log, tab]);
  const missed = all.slice(0, Math.max(0, all.findIndex((e) => e.id === seen.current))).filter((e) => inTab(e, tab)).length;
  const shots = new Map(lane?.shots.map((s) => [s.id, s]));

  const end = () => {
    if (lost) return <Note>Connection lost at {clock(at)}. Nothing after that is here.</Note>;
    if (machine && !machine.ok) return <Note>{machine.name} is asleep or offline. Newer lines show when it is back.</Note>;
    if (problem) return <Note>Newer lines did not load. {problem.text} <button className="out-more" onClick={pull}>Try again</button></Note>;
    return agent.status === "stale" && agent.lastAt && <Note>No news for {duration(now - Date.parse(agent.lastAt))}. The agent may have stopped.</Note>;
  };
  const start = () => {
    if (!more) return tab === "all" && <li className="out-older">This is where it starts.</li>;
    if (typeof older === "string") return <li className="out-older"><button className="out-more" disabled={older === "loading"} onClick={loadOlder}>{older === "loading" ? "Loading" : "Older"}</button></li>;
    const old = older.status === 400;
    return <li className="out-older">{older.text || "The older part did not load."} <button className="out-more" onClick={old ? restart : loadOlder}>{old ? "Open it again" : "Try again"}</button></li>;
  };

  if (!log) return <div className="out">{problem ? <Trouble problem={problem} agent={agent} machine={machine} again={pull} /> : <Skeleton />}</div>;
  if (!all.length && !more) {
    return <div className="out">{log.newestGap ? <Message title="This log could not be read" action={<Again onClick={pull} />}>The transcript has a part that is not valid.</Message>
      : <Message title="Nothing yet">{works ? "The first line shows here by itself." : "This agent left no log."}</Message>}</div>;
  }
  let last = day(now), body: ReactNode = list.map((e) => {
    const on = e.at ? day(e.at) : last, turned = on !== last;
    last = on;
    return <Fragment key={e.id}>
      {turned && <li className="out-day cap">{on}</li>}{tab === "all" && log.holes.includes(e.id) && <Note>A part near here could not be read.</Note>}
      <Entry agentId={agent.id} entry={e} shot={e.shotId ? shots.get(e.shotId) : undefined} onOpen={onOpen} works={works} /></Fragment>;
  });
  if (!list.length) body = <li className="out-none"><b>{tab === "bad" ? "Nothing failed" : "No messages"}</b> in the {all.length} lines loaded so far. <button className="out-more" onClick={() => setTab("all")}>Show everything</button></li>;
  return (
    <div className="out">
      <div className="out-h">
        <span className="out-tabs" role="group" aria-label="Show">{TABS.map(([key, name]) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{name} <span className="mono num">{all.filter((e) => inTab(e, key)).length}{more && "+"}</span></button>)}</span>
        <Copy text={() => asText(list)} label="Copy all" what="lines that are loaded" />
      </div>
      <div className="out-b">
        <div className="out-scroll" ref={box} tabIndex={0} role="region" aria-label={`Log of ${agent.name}`} onScroll={look}><ol className="out-list">{start()}{body}{end()}</ol></div>
        {away && <button className="out-new" onClick={() => { toEnd(); box.current?.focus({ preventScroll: true }); }}>{missed > 0 ? `${missed} new` : "Newest"} <DownIcon /></button>}
      </div>
      <p className="out-safe">Secrets are hidden by pattern, and some can slip through. Check before you share.</p>
    </div>
  );
}
