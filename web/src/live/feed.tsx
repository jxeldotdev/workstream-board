import { useEffect, useMemo, useRef, useState } from "react";
import { useLive } from "../data/live.ts";
import { plansIn } from "../data/linked-plans.ts";
import type { Lane, View } from "../data/model.ts";
import { clock, duration } from "../data/words.ts";
import { setQuery } from "../route.ts";
import { LaneHead } from "../shell/split.tsx";
import { Message } from "../ui/message.tsx";
import { Event } from "./event.tsx";
import { between, eventsOf, isKind, KINDS, MAX_LINES, merge, whoIs, type Kind } from "./feed-lines.ts";
import { useFeed, useReading } from "./use-feed.ts";
import "./live.css";

const PAGE = 24;
const Bones = () => <div aria-busy="true"><p className="sr" role="status">Reading what happened.</p>{["w70", "w50", "w60", "w40"].map((w) => <div className="ev" key={w}><i className="sk w40" /><i className={`sk ${w}`} /></div>)}</div>;
const NONE: Record<Kind, [title: string, words: string]> = {
  "": ["Nothing has happened yet", "This fills by itself when an agent starts, finds something, gets stuck or finishes."],
  shot: ["No screenshots yet", "When an agent takes a picture of its work, it shows here."],
  asked: ["No questions yet", "When an agent asks you something, it shows here."],
};

// What happened, newest first: in one workstream, or in all of them.
export function Feed({ view, lane, kind }: { view: View; lane: Lane | null; kind: Kind }) {
  const lost = useLive().state === "lost", who = useMemo(() => whoIs(view), [view]), box = useRef<HTMLDivElement>(null), reading = useReading(box);
  const { feed: now, retry, earlier } = useFeed(lane && plansIn(lane).map((l) => l.id).join("/"), (id) => !lane || !who.has(id) || plansIn(lane).some((l) => l.id === who.get(id)!.lane.id));
  const [pages, setPages] = useState(1), [past, setPast] = useState<"more" | "reading" | "failed" | "end">("more");

  // While somebody reads, new lines wait and a button counts them.
  const [shown, setShown] = useState(now);
  if (shown !== now && (!reading || !shown.items)) setShown(now);
  const waiting = useMemo(() => {
    if (!reading || now.items === shown.items) return 0;
    const seen = new Set(shown.items?.map((i) => i.id));
    return (now.items ?? []).filter((i) => !seen.has(i.id) && isKind(i, kind)).length;
  }, [reading, now.items, shown.items, kind]);
  const goLive = () => {
    getSelection()?.removeAllRanges();
    setShown(now);
    box.current?.focus({ preventScroll: true });
    box.current?.scrollTo({ top: 0, behavior: "instant" });
  };
  useEffect(() => { box.current?.scrollTo({ top: 0, behavior: "instant" }); setPages(1); }, [kind]);

  const loaded = shown.items !== null, total = shown.items?.length ?? 0;
  const events = useMemo(() => eventsOf((shown.items ?? []).filter((i) => isKind(i, kind)), who), [shown.items, kind, who]), visible = events.slice(0, pages * PAGE);
  const shots = useMemo(() => new Map(view.lanes.flatMap((l) => l.shots.map((s) => [s.id, s]))), [view]);
  const newest = new Map<string, string>();
  for (const e of events) if (!newest.has(e.agentId)) newest.set(e.agentId, e.id);
  const before = useRef<Set<string> | null>(null), known = before.current;
  useEffect(() => { if (loaded) before.current = new Set(events.map((e) => e.id)); }, [loaded, events]);

  const more = events.length > visible.length || (total > 0 && total < MAX_LINES && past !== "end");
  const showEarlier = async () => {
    setPages(pages + 1);
    if (events.length > visible.length) return;
    setPast("reading");
    const items = await earlier(shown.items!.at(-1)!.at);
    setPast(!items ? "failed" : items.length ? "more" : "end");
    if (items?.length) setShown((s) => ({ ...s, items: merge(s.items ?? [], items) }));
  };
  const list = () => {
    if (!loaded) return now.failed
      ? <Message title="The feed could not be read"><p>Your agents are not affected. The board tries again by itself.</p><button className="btn" onClick={retry}>Try now</button></Message>
      : <Bones />;
    if (!events.length) return <Message title={NONE[kind][0]}><p>{NONE[kind][1]}</p></Message>;
    return <ol className="evs">{visible.flatMap((e, i) => {
      const w = who.get(e.agentId), gap = between(visible[i - 1], e, shown.holes);
      return [
        gap && <li key={`gap ${e.id}`} className="ev-gap mono">{"hole" in gap ? `Some moments from ${clock(gap.hole.from)} to ${clock(gap.hole.to)} are missing here.` : `Quiet for ${duration(gap.quiet)}`}</li>,
        <Event key={e.id} e={e} agent={w?.agent ?? null} lane={w?.lane ?? null} all={!lane} part={!!lane?.plans.length} shots={e.steps.flatMap((s) => (s.shotId && shots.get(s.shotId)) || [])}
          last={newest.get(e.agentId) === e.id} fresh={!!known && !known.has(e.id) && i < 3} />,
      ];
    })}</ol>;
  };
  return <>
    <LaneHead title="Live">{KINDS.map(([k, label]) => <button key={k} className="tab" aria-pressed={k === kind} onClick={() => setQuery({ kind: k }, "replace")}>{label}</button>)}</LaneHead>
    {waiting > 0 && <button className="ev-new" onClick={goLive}>{waiting >= MAX_LINES ? `${MAX_LINES}+` : waiting} new</button>}
    <div className="scroll" ref={box} tabIndex={-1}>
      {loaded && now.failed && !lost && <p className="lane-note">New moments could not be read. The board tries again by itself. <button className="lnk" onClick={retry}>Try now</button></p>}
      {list()}
      {loaded && events.length > 0 && (more
        ? <p className="ev-end"><button className="more" disabled={past === "reading"} onClick={() => void showEarlier()}>{past === "reading" ? "Reading" : "Show earlier"}</button>{past === "failed" && <span>Earlier moments could not be read.</span>}</p>
        : <p className="ev-end">{total >= MAX_LINES ? "Older moments are in the window of each agent." : "That is all."}</p>)}
    </div>
    <span className="sr" role="status">{waiting > 0 ? "New moments wait" : ""}</span>
  </>;
}
