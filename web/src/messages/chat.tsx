import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Author, Item, Thread } from "../../../server/messages/types.ts";
import { laneAt } from "../data/linked-plans.ts";
import { useNow } from "../data/live.ts";
import { markRead, unseen } from "../data/messages.ts";
import { discard, retry, useOutbox, type Unsent } from "../data/outbox.ts";
import type { View } from "../data/model.ts";
import { clock, day, plural, tone, toneWord } from "../data/words.ts";
import { Go } from "../parts/link.tsx";
import { openItem, openTarget, setQuery, threadUrl, workstreamUrl } from "../route.ts";
import { Text } from "../ui/markdown.tsx";
import { ArrowIcon, BackIcon, DownIcon, Square, WarnIcon } from "../ui/shapes.tsx";
import { Decide, DecisionCard, type OnOpen } from "./decision.tsx";
import { called, dayName, nameOf, rowsOf, viaWords } from "./words.ts";
import { Composer, edit } from "./writing.tsx";

const STEP = 60; // rows that a long thread shows at once
const NEAR = 48; // pixels from the end that still count as the end
const BAR = 60; // pixels that the bar with the recommended option takes

// An agent that is still on the board opens its window.
function Who({ by, view }: { by: Author; view: View | null }) {
  const agent = by.kind === "agent" && by.session ? view?.agents[by.session] : undefined, several = (view?.machines.length ?? 0) > 1;
  if (by.kind === "person") return <b>You</b>;
  return <>{agent ? <button className="say-who" data-open={`agent:${agent.id}`} onClick={() => openItem(`agent:${agent.id}`)}><i className={`dot ${tone(agent)}`} /><b>{by.name}</b><span className="sr">, {toneWord(agent)}</span></button> : <b>{by.name}</b>}{several && <span className="mono">{by.machine}</span>}</>;
}

const Entry = memo(({ item: e, head, led, thread, view, onOpen }: { item: Item; head: boolean; led: boolean; thread: Thread; view: View | null; onOpen: OnOpen }) => {
  const mine = e.by.kind === "person", asked = "decision" in e ? thread.decisions.find((d) => d.id === e.decision) : undefined, card = e.type === "decision" ? thread.decisions.find((d) => d.id === e.id) : undefined;
  const about = asked && <Go className="lnk" to={threadUrl(thread.id, asked.id)}>{asked.title}</Go>;
  return (
    <li className={`say${mine ? " mine" : ""}${head ? " head" : ""}${led ? " led" : ""}`} id={`m-${e.id}`}>
      {head && <p className="say-h"><Who by={e.by} view={view} /><time className="mono" dateTime={e.at}>{clock(e.at)}</time></p>}
      {card && <DecisionCard d={card} onOpen={onOpen} />}
      {e.type === "message" && <div className="say-t"><Text onOpen={onOpen}>{e.text}</Text></div>}
      {e.type === "answer" && <div className="say-t"><p className="say-re">Answer to {about}</p>{e.key && asked && <p><b>{called(asked.brief, e.key)}</b></p>}{e.text && <p className="card-note">{e.text}</p>}<p className="mono">{viaWords(e.via)}</p></div>}
      {e.type === "withdrawn" && <div className="say-t"><p>Took back the question {about}. {e.why}</p></div>}
    </li>
  );
});

function Pending({ u }: { u: Unsent }) {
  if (u.draft.type !== "message") return null;
  return (
    <li className="say mine head"><p className="say-h"><b>You</b><time className="mono">{clock(u.at)}</time></p>
      <div className="say-t"><Text onOpen={() => false}>{u.draft.text}</Text></div>
      {u.state === "sending" && <p className="say-s mono" role="status">Sending</p>}
      {u.state === "failed" && <div className="say-s" role="alert"><p><WarnIcon /><span>Not sent. {u.why} It is kept here.</span></p><div className="acts"><button className="more" onClick={() => retry(u)}>Try again</button><button className="more" onClick={() => edit(u)}>Edit</button><button className="more" onClick={() => discard(u.id)}>Delete</button></div></div>}
    </li>
  );
}

function Head({ thread: t, view }: { thread: Thread; view: View | null }) {
  const lane = view && t.plan ? laneAt(view, t.plan, false) : null, task = lane?.tasks.find((x) => x.nn === t.ticket || x.id === `${t.plan}/${t.ticket}`);
  const where = [lane?.title ?? t.plan, t.ticket && `task ${t.ticket}`].filter(Boolean).join(", ");
  return (
    <header className="chat-h">
      <button className="icon chat-back" aria-label="All threads" onClick={() => setQuery({ thread: null, at: null })}><BackIcon /></button>
      <h2 tabIndex={-1} className="clip" title={t.title}>{t.title}</h2>
      {where && (lane ? <Go className="mono clip" to={`${workstreamUrl(lane.id)}${task ? `?open=task:${task.id}` : ""}`} title={where}>{where}</Go> : <span className="mono clip">{where}</span>)}
    </header>
  );
}

// One thread. Give it the id of the thread as its key.
export function Chat({ thread: t, at, view }: { thread: Thread; at: string | null; view: View | null }) {
  const now = useNow(), box = useRef<HTMLDivElement>(null), today = day(now), rows = useMemo(() => rowsOf(t.items, now), [t.items, today]);
  const [fresh] = useState(() => unseen(t)[0]?.id ?? null), waits = t.decisions.filter((d) => d.holds), lead = waits[0] ?? t.decisions.find((d) => d.state === "open"), first = lead?.id, unsent = useOutbox().filter((u) => u.draft.type === "message" && u.draft.thread === t.id);
  const [goal] = useState(() => at ?? waits[0]?.id ?? fresh ?? first ?? null), wanted = at ?? goal;
  const indexOf = (id: string | null) => rows.findIndex((r) => r.item.id === id);
  const [from, setFrom] = useState(() => { const i = indexOf(goal); return Math.max(0, Math.min(rows.length - STEP, i < 0 ? Infinity : i)); });
  const [low, setLow] = useState(true), [seen, setSeen] = useState(t.items.length), [away, setAway] = useState(false), [far, setFar] = useState<"up" | "down" | null>(null), [near, setNear] = useState<string | null>(null), still = useRef(true), height = useRef(0);
  const lane = view && t.plan ? laneAt(view, t.plan, false) : null, held = useRef(lane);
  held.current = lane;
  const onOpen = useCallback<OnOpen>((to) => !!held.current && openTarget(held.current, to), []);

  const toEnd = () => { const b = box.current; if (b) b.scrollTop = b.scrollHeight; };
  const look = () => {
    const b = box.current;
    if (!b) return;
    const below = b.scrollHeight - b.scrollTop - b.clientHeight;
    setLow(below < NEAR);
    setAway(below > 1.5 * b.clientHeight);
    const card = first ? document.getElementById(`m-${first}`)?.getBoundingClientRect() : undefined, r = b.getBoundingClientRect();
    setFar(!first ? null : !card || card.bottom < r.top + 40 ? "up" : card.top > r.bottom - 40 ? "down" : null);
    // The open card that fills most of the view, unless one of its buttons is in sight.
    const cards = t.decisions.filter((d) => d.state === "open").flatMap((d) => {
      const el = document.getElementById(`m-${d.id}`), c = el?.getBoundingClientRect();
      return el && c ? [{ id: d.id, el, size: Math.min(c.bottom, r.bottom) - Math.max(c.top, r.top) }] : [];
    }).sort((x, y) => y.size - x.size), [most] = cards;
    const button = !!most && [...most.el.querySelectorAll("[data-pick], .sure .btn")].some((x) => { const at = x.getBoundingClientRect(); return at.top >= r.top && at.bottom <= r.bottom; });
    // It comes when the whole question is in sight, and stays while the card is. So its own height cannot send it away.
    const asks = most?.el.querySelector(".card-q")?.getBoundingClientRect();
    setNear((was) => (most && asks && !button && most.size > 40 && (was === most.id || asks.bottom <= r.bottom - BAR) ? most.id : null));
  };
  const show = (id: string | null) => {
    const el = id && document.getElementById(id === fresh && id !== at ? "fresh" : `m-${id}`);
    if (el) el.scrollIntoView({ block: "start" });
    else toEnd();
  };
  // The question can stand above the messages that show now.
  const toFirst = () => {
    const i = indexOf(first ?? null);
    moved();
    if (i >= 0 && i < from) flushSync(() => setFrom(i));
    document.getElementById(`m-${first}`)?.scrollIntoView({ block: "start" });
  };
  useLayoutEffect(() => {
    const i = indexOf(at);
    if (i >= 0 && i < from) return setFrom(i);
    show(wanted);
    look();
  }, [at, from === 0]);
  // Pictures and diagrams grow after the first look. Until the person moves, the place stays right.
  useEffect(() => {
    const b = box.current, inner = b?.firstElementChild;
    if (!b || !inner) return;
    const size = new ResizeObserver(() => { if (still.current) show(wanted); look(); });
    size.observe(inner);
    size.observe(b);
    return () => size.disconnect();
  }, [at, first]);
  // A new message keeps a reader at the end there, and leaves one who reads above alone.
  const last = t.items.at(-1)?.id, was = useRef(last);
  useLayoutEffect(() => {
    if (was.current !== last && low && t.items.at(-1)?.type !== "answer") toEnd();
    was.current = last;
    look();
  }, [last]);
  // The bar takes its room from the end of the list.
  const decide = t.decisions.find((d) => d.id === near && d.state === "open"), bar = decide?.id, had = useRef(bar);
  useLayoutEffect(() => {
    if (had.current !== bar) still.current ? show(wanted) : low && toEnd();
    had.current = bar;
  }, [bar]);
  // The error of a message makes the list longer.
  const states = unsent.map((u) => u.state).join();
  useLayoutEffect(() => { if (states && low) toEnd(); }, [states]);
  useEffect(() => { if (low) setSeen(t.items.length); }, [low, last]);
  useEffect(() => { if (low || seen === t.items.length) void markRead(t); }, [t, low, seen]);
  useLayoutEffect(() => {
    if (height.current && box.current) box.current.scrollTop += box.current.scrollHeight - height.current;
    height.current = 0;
  }, [from]);

  const news = low ? 0 : t.items.slice(seen).filter((e) => e.by.kind !== "person").length, moved = () => { still.current = false; };
  return <>
    <Head thread={t} view={view} />
    <div className="chat-b">
      {far && lead && <button className="chat-ask" onClick={toFirst}>{lead.holds ? <Square look="you" size={16} /> : <ArrowIcon />}<span className="clip">{lead.title}</span><span className="btn">See the question</span></button>}
      <div className="scroll chat-s" ref={box} onScroll={look} onWheel={moved} onTouchStart={moved} onPointerDown={moved} onKeyDown={moved} tabIndex={0} role="region" aria-label={`Messages in ${t.title}`}>
        <div className={`chat-in${first ? " asks" : ""}`}>
          {from > 0 && <button className="more" onClick={() => { height.current = box.current!.scrollHeight; setFrom(Math.max(0, from - STEP)); }}>Show {plural(Math.min(STEP, from), "earlier message")}</button>}
          {!rows.length && !unsent.length && <p className="chat-none">Nothing is written here yet. {nameOf(t.by)} started this thread.</p>}
          <ol>{rows.slice(from).map(({ item, day: its, head }, i) => [
            (its || i === 0) && <li key={`day-${item.id}`} className="chat-day mono">{its ?? dayName(item.at, now)}</li>,
            item.id === fresh && <li key="fresh" id="fresh" className="chat-new mono">New</li>,
            <Entry key={item.id} item={item} head={head || i === 0 || item.id === fresh} led={item.id === first} thread={t} view={view} onOpen={onOpen} />,
          ])}{unsent.map((u) => <Pending key={u.id} u={u} />)}</ol>
          <p className="sr" role="status">{news > 0 && plural(news, "new message")}</p>
        </div>
      </div>
      {(news > 0 || (away && !t.decisions.some((d) => d.state === "open"))) && <button className="chat-end btn" onClick={() => { moved(); toEnd(); }} aria-label={news ? `Go to ${plural(news, "new message")}` : "Go to the end"}>{news > 0 && <span>{news} new</span>}<DownIcon /></button>}
    </div>
    {decide && <Decide key={decide.id} d={decide} moved={moved} onOpen={onOpen} />}
    <Composer thread={t.id} asked={waits.length > 0} onSent={() => { moved(); requestAnimationFrame(toEnd); }} />
  </>;
}
