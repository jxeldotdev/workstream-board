// The timeline on a phone. Time runs down: what runs now, what waits, then what ended, hour by hour.
import { useContext, useState, type ReactNode } from "react";
import type { Shot } from "../../../server/types.ts";
import { shotUrl } from "../data/links.ts";
import { isFinished, type Lane, type TaskView } from "../data/model.ts";
import { clock, doing, tone } from "../data/words.ts";
import { placeOf, placesOf } from "../parts/who.tsx";
import { openItem } from "../route.ts";
import { RightIcon, Square } from "../ui/shapes.tsx";
import { ShotViewer } from "../ui/shots.tsx";
import { barHeight, itemsOf, long, restName, restWords, sectionsOf, taskSays, when, type Away, type Item, type Rows, type Win, type Zoom } from "./time.ts";

type Shared = { alone: boolean; win: Win; now: number; lost: boolean };
type Props = Shared & { groups: { lane: Lane; rows: Rows }[]; zoom: Zoom; away: Away; open: string | null; tools: ReactNode; message: ReactNode; fold: ReactNode; hidden: Lane[]; full: ReactNode };

const Head = ({ title, note = "" }: { title: string; note?: string }) => <h2 className="tl-hour"><span>{title}</span><span className="mono">{note}</span></h2>;

// The pictures that were taken during this stretch of work, newest first.
function Shots({ item: i }: { item: Item }) {
  const show = useContext(ShotViewer), mine = i.lane.shots.filter((s) => i.agents.some((a) => a.id === s.agentId) && Date.parse(s.at) >= i.from && Date.parse(s.at) <= (i.to ?? Infinity)).sort((a, b) => b.at.localeCompare(a.at));
  return mine.length > 0 && <div className="tl-shots">{mine.slice(0, 3).map((s: Shot) => <button key={s.id} onClick={() => show(s.id)} aria-label={`Screenshot at ${clock(s.at)}: ${s.caption}`}><img src={shotUrl(s.id)} alt="" loading="lazy" decoding="async" /></button>)}</div>;
}

function Work({ item: i, on, alone, win, now, lost }: Shared & { item: Item; on: boolean }) {
  const live = i.to === null, took = long((i.to ?? now) - i.from), waits = i.kind === "waiting";
  const words = waits ? `${live ? "Waits" : "Waited"} on you, ${took}` : `${live ? (lost ? "Was running, " : "Running for ") : ""}${took}`;
  return (
    <li>
      <button className={`tl-item${live ? " live" : ""}${on ? " on" : ""}`} data-open={i.key} onClick={() => openItem(i.key)}>
        <span className="tl-times mono num"><span>{live ? (lost ? clock(now) : "now") : clock(i.to!)}</span><span>{i.from < win.from ? when(i.from, now) : clock(i.from)}</span></span>
        <span className={`tl-long${waits ? " waits" : ""}`} style={{ minHeight: `${barHeight((i.to ?? now) - i.from)}px` }}>{live && !waits && <i />}</span>
        <span className="tl-about"><b>{i.task && <span className="mono">{i.task.nn} </span>}{i.task?.title ?? i.agents[0]?.name}</b>
          {live && <span className={i.task?.look === "you" || waits ? "you" : undefined}>{i.task ? taskSays(i.task, now) : doing(i.agents[0]!, now)}</span>}
          <span className="mono">{placesOf(i.agents).join(" and ")}</span>
          <span className={`mono${waits && live ? " you" : ""}`}>{words}{i.agents.length > 1 && `, ${i.agents.length} agents`}{!i.task && i.lane.kind === "plan" && i.agents[0]?.kind === "session" && ", whole workstream"}</span>
          {!alone && <span className="soft">{i.lane.title}</span>}</span>
        <span className="tw"><RightIcon /></span>
      </button>
      <Shots item={i} />
    </li>
  );
}

function Still({ task: t, now, on }: { task: TaskView; now: number; on: boolean }) {
  const from = t.asks[0]?.since ?? (t.look === "blocked" ? t.changes.findLast((c) => c.state === "blocked")?.at : null);
  return <li>
    <button className={`tl-still${on ? " on" : ""}`} data-open={`task:${t.id}`} onClick={() => openItem(`task:${t.id}`)}>
      <Square look={t.look} size={20} />
      <span className="tl-about"><b><span className="mono">{t.nn} </span>{t.title}</b>
        <span className={`mono${t.look === "you" ? " you" : ""}`}>{taskSays(t, now)}{from && `, ${long(now - Date.parse(from))}`}{isFinished(t) && !t.spans.length && ". Time not known"}</span>
        {t.agents.length > 0 && <span className="mono">{placesOf(t.agents).join(" and ")}</span>}</span>
      <span className="tw"><RightIcon /></span>
    </button>
  </li>;
}

function Rest({ rows, title, now, open }: { rows: Rows; title: string; now: number; open: string | null }) {
  const [unfolded, setUnfolded] = useState(false);
  return <div className="tl-rest">
    <button className="tl-more" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}><span className="tw"><RightIcon /></span><span className="tl-about"><b>{restName(rows)}</b>{title && <span>{title}</span>}<span className="mono">{restWords(rows)}</span></span></button>
    {unfolded && <ul>{rows.rest.map((t) => <Still key={t.id} task={t} now={now} on={open === `task:${t.id}`} />)}
      {rows.ownRest.map((a) => <li key={a.id}><button className={`tl-still${open === `agent:${a.id}` ? " on" : ""}`} data-open={`agent:${a.id}`} onClick={() => openItem(`agent:${a.id}`)}><i className={`dot ${tone(a)}`} /><span className="tl-about"><b>{a.name}</b><span className="mono">{doing(a, now)}</span><span className="mono">{placeOf(a)}</span></span><span className="tw"><RightIcon /></span></button></li>)}</ul>}
  </div>;
}

export function TimelinePhone({ groups, zoom, away, open, tools, message, fold, hidden, full, ...at }: Props) {
  const { win, now, lost, alone } = at;
  const items = groups.flatMap(({ lane, rows }) => itemsOf(lane, rows, win, now, away)).sort((a, b) => (b.to ?? now) - (a.to ?? now) || b.from - a.from);
  const live = items.filter((i) => i.to === null), running = new Set(live.map((i) => i.key));
  const still = groups.flatMap(({ rows }) => rows.tasks.filter((t) => !running.has(`task:${t.id}`) && !isFinished({ state: t.look })));
  const work = (some: Item[]) => <ol>{some.map((i) => <Work key={`${i.key} ${i.kind} ${i.from}`} item={i} on={i.key === open} {...at} />)}</ol>;
  const rest = (away: boolean) => groups.map(({ lane, rows }) => hidden.includes(lane) === away && rows.rest.length + rows.ownRest.length > 0 && <Rest key={lane.id} rows={rows} title={alone ? "" : lane.title} now={now} open={open} />);
  return (
    <div className="tl-phone">
      <div className="tl-bar-phone">{tools}{full}</div>{message}
      {live.length > 0 && <><Head title={lost ? "Last known" : "Now"} note={clock(now)} />{work(live)}</>}
      {still.length > 0 && <><Head title="Stopped, waiting, in review or blocked" /><ul>{still.map((t) => <Still key={t.id} task={t} now={now} on={open === `task:${t.id}`} />)}</ul></>}
      {sectionsOf(items, zoom, now).map((s) => <section key={s.day + s.title}><Head title={s.title} note={s.day} />{work(s.items)}</section>)}
      {rest(false)}{fold}{rest(true)}
    </div>
  );
}
