import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { agentMatches, filtersFrom, laneMatches, narrows, taskMatches, type Filters } from "../data/filters.ts";
import { useLive, useNow } from "../data/live.ts";
import { setOpen, useHidden } from "../data/hidden.ts";
import type { Lane, ViewProps } from "../data/model.ts";
import { clearFilters } from "../parts/filter-bar.tsx";
import { Fold } from "../parts/hidden.tsx";
import { FullButton, useFullScreen } from "../parts/full-screen.tsx";
import { Conn, LostBar } from "../parts/connection.tsx";
import { closeFull } from "../route.ts";
import { Message } from "../ui/message.tsx";
import { CollapseIcon } from "../ui/shapes.tsx";
import { TimelinePhone } from "./phone.tsx";
import { Group, type Shared } from "./rows.tsx";
import { clamp, linkPath, placeAt, rowsOf, taskDrawn, ticksOf, windowAt, zoomFrom, ZOOMS, zoomWithWork, type Row, type Rows } from "./time.ts";
import { TipArea } from "./tip.tsx";
import { Key, NowLabel, Tools, zoomTo } from "./tools.tsx";
import "./timeline.css";


const phone = matchMedia("(max-width: 900px)");
const usePhone = () => useSyncExternalStore((f) => (phone.addEventListener("change", f), () => phone.removeEventListener("change", f)), () => phone.matches);


// Lines for the open task only: from the end of what it waits for, and to the start of what waits for it.
function Links({ lane, nn, width, at: { win, now, away } }: { lane: Lane | null; nn: string | null; width: number; at: Shared }) {
  const box = useRef<SVGSVGElement>(null), [paths, setPaths] = useState("");
  useLayoutEffect(() => {
    const place = (n: string): Row | null => {
      const t = lane?.tasks.find((x) => x.key === n), el = t && box.current?.closest(".tl-body")?.querySelector<HTMLElement>(`[data-task="${CSS.escape(t.id)}"]`);
      const d = t && taskDrawn(t, now, 0, away);
      if (!el || !d || d.first === null || d.last! < win.from || d.first > win.to) return null;
      return { start: (clamp(placeAt(d.first, win)) * width) / 100, end: (clamp(placeAt(d.last!, win)) * width) / 100, y: el.offsetTop + el.offsetHeight / 2 };
    };
    const me = nn ? place(nn) : null;
    const lines = me ? lane!.edges.flatMap((e) => {
      const from = e.to === nn ? place(e.from) : e.from === nn ? me : null, to = e.to === nn ? me : e.from === nn ? place(e.to) : null;
      return from && to ? [linkPath(from, to)] : [];
    }) : [];
    setPaths(lines.join(" "));
  });
  return <svg ref={box} className="tl-links" aria-hidden="true">{paths && <><path className="halo" d={paths} /><path d={paths} /></>}</svg>;
}

// One workstream over the whole window. The page behind it keeps its height, so its scroll position is kept.
function FullTimeline({ lane, children }: { lane: Lane; children: ReactNode }) {
  const button = useFullScreen(lane.id);
  useLayoutEffect(() => {
    // The screenshot viewer is a dialog beside the page, and still has to open.
    const page = [...document.querySelectorAll<HTMLElement>("#app > div")];
    page.forEach((el) => { el.inert = true; });
    return () => page.forEach((el) => { el.inert = false; });
  }, []);
  return createPortal(
    <div className="full tl-full" role="dialog" aria-modal="true" aria-label={`${lane.title}, timeline in full screen`}>
      <div className="full-bar"><h2>{lane.title}</h2><span className="sp" /><Conn /><button className="icon" ref={button} title="Leave full screen" aria-label="Leave full screen" onClick={closeFull}><CollapseIcon /></button></div>
      <LostBar />
      <div className="tl-scroll">{children}</div>
    </div>, document.body);
}

export function Timeline({ view, lane, q }: ViewProps) {
  const { state, at: heard } = useLive(), lost = state === "lost", tick = useNow(), now = lost ? heard : tick, small = usePhone();
  const zoom = zoomFrom(q), [back, setBack] = useState(0), [anchor, setAnchor] = useState(() => Date.now());
  const box = useRef<HTMLDivElement>(null), axis = useRef<HTMLDivElement>(null), [width, setWidth] = useState(600), height = useRef(0);
  const full = view.lanes.find((l) => l.id === q.get("full") && (!lane || l === lane)) ?? null;
  const win = useMemo(() => windowAt(anchor, zoom, back), [anchor, zoom, back]), gap = (2 / width) * (win.to - win.from);
  const gone = view.machines.filter((m) => !m.ok).map((m) => m.name).join("\n"), away = useMemo(() => new Set(gone.split("\n").filter(Boolean)), [gone]);

  // Between two drawings only the line moves. The window jumps when the line gets to its edge.
  useLayoutEffect(() => {
    const move = () => {
      const at = lost ? heard : Date.now(), x = placeAt(at, win);
      if (x > 99.6 && !back && !lost) return setAnchor(at);
      box.current?.style.setProperty("--now", `${clamp(x)}%`);
      box.current?.toggleAttribute("data-past", x > 100 || x < 0);
    };
    move();
    const id = setInterval(move, 1000);
    return () => clearInterval(id);
  }, [win, back, lost, heard, small, full?.id]);
  useEffect(() => {
    if (!axis.current) return;
    const eye = new ResizeObserver((sizes) => sizes.forEach((e) => {
      if (e.target === axis.current) setWidth(Math.max(120, Math.round(e.contentRect.width)));
      else if (!full) height.current = e.contentRect.height;
    }));
    [axis.current, box.current!].forEach((el) => eye.observe(el));
    return () => eye.disconnect();
  }, [small, full?.id]);

  const alone = lane ?? full, single = !!alone, filters = useMemo((): Filters => ({ ...filtersFrom(q), ...(single && { ws: "" }) }), [q, single]), narrow = narrows(filters);
  const { listed, hidden, open: unfolded } = useHidden(view, "timeline"), lanes = alone ? [alone] : (filters.ws ? view.lanes : listed).filter((l) => laneMatches(l, filters));
  // A workstream that did not change keeps its rows, so its part of the chart is not drawn again.
  const cut = useMemo(() => new WeakMap<Lane, Rows>(), [filters, win]);
  const rowsIn = (l: Lane) => {
    const rows = cut.get(l) ?? rowsOf(l.tasks.filter((t) => taskMatches(t, filters)), l.own.filter((a) => !narrow || agentMatches(a, filters)), win);
    cut.set(l, rows);
    return rows;
  };
  const draws = (rows: Rows) => !narrow || rows.tasks.length + rows.rest.length + rows.own.length + rows.ownRest.length > 0;
  const groups = lanes.map((l) => ({ lane: l, rows: rowsIn(l) })).filter(({ rows }) => draws(rows));
  const open = q.get("open"), linked = groups.flatMap(({ lane: l }) => l.tasks.map((t) => ({ l, t }))).find(({ t }) => open === `task:${t.id}`);

  const change = (ms: number) => { setAnchor(Date.now()); setBack(ms); };
  const tools = <Tools zoom={zoom} back={back} onBack={change} />;
  const quiet = !groups.some(({ rows }) => rows.tasks.length || rows.own.length), wider = zoomWithWork(lanes, zoom, now);
  const any = lanes.some((l) => l.agents.some((a) => a.spans.length) || l.tasks.some((t) => t.spans.length)), blind = view.sources.some((s) => s.name === "claude" && !s.ok);
  const message = !listed.length && hidden.length > 0 && !alone && !filters.ws ? <Message className="tl-message" title="Every workstream is hidden"><button className="btn" onClick={() => setOpen(true, "timeline")}>Show them</button></Message>
    : !groups.length && !alone && !unfolded && hidden.some((l) => laneMatches(l, filters) && draws(rowsIn(l))) ? <Message className="tl-message" title="Only hidden workstreams match these filters"><span className="tl-two"><button className="btn" onClick={() => setOpen(true, "timeline")}>Show them</button><button className="btn" onClick={clearFilters}>Clear the filters</button></span></Message>
    : !groups.length && (narrow || filters.ws) ? <Message className="tl-message" title="Nothing matches these filters"><button className="btn" onClick={clearFilters}>Clear them</button></Message>
    : !any && (quiet || blind) ? <Message className="tl-message" title="No work seen yet"><p>{blind ? "The board cannot read Claude Code sessions, so it does not know when anybody worked." : "A bar starts when an agent starts. Nothing to set up."}</p></Message>
    : !quiet || narrow ? null
    : <Message className="tl-message" title={back ? "Nothing ran in this part" : `Nothing ran in the last ${ZOOMS[zoom].words}`}>{back ? <button className="btn" onClick={() => change(0)}>Go to now</button> : wider && <button className="btn" onClick={() => zoomTo(wider)}>Show {wider === "1d" ? "the last day" : ZOOMS[wider].words}</button>}</Message>;

  const at = useMemo((): Shared => ({ win, now, gap, away }), [win, now, gap, away]), here = placeAt(now, win), ticks = ticksOf(win, zoom, width);
  const group = ({ lane: l, rows }: (typeof groups)[number]) => <Group key={l.id} lane={l} rows={rows} alone={single} open={open} lost={lost} all={narrow || !!full} at={at} />, folds = hidden.length > 0 && !single && !filters.ws;
  const fold = folds && <Fold lanes={hidden} open={unfolded} why box=".tl-page" row=".fold ~ :is(.tl-group, .tl-rest)" />;
  const chart = small ? <TimelinePhone groups={groups} alone={single} win={win} zoom={zoom} now={now} away={away} lost={lost} open={open} tools={tools} message={message} fold={fold} hidden={folds ? hidden : []} full={!full && lane ? <FullButton id={lane.id} /> : null} />
    : <>
      <TipArea className="tl-view" box={box} role="region" aria-label={`Timeline, last ${ZOOMS[zoom].words}`}>
        <div className="tl">
          <div className="tl-top">
            {tools}
            <div className="tl-axis" ref={axis} aria-hidden="true">
              {ticks.map((t) => { const x = placeAt(t.at, win); return x > 1 && x < 97 && (Math.abs(x - here) * width) / 100 > 46 && <span key={t.at} className={`mono${t.day ? " day" : ""}`} style={{ left: `${x}%` }}>{t.label}</span>; })}
              <NowLabel at={lost ? heard : null} />
            </div>
            <span className="cap tl-worked">Worked</span>
            <span className="cap tl-state">State{lane && !full && <FullButton id={lane.id} />}</span>
          </div>
          <div className="tl-body">
            <div className="tl-over" aria-hidden="true">{ticks.map((t) => <i key={t.at} className={`tl-line${t.day ? " day" : ""}`} style={{ left: `${placeAt(t.at, win)}%` }} />)}</div>
            {message}
            {groups.filter((g) => !folds || !hidden.includes(g.lane)).map(group)}{fold}{folds && groups.filter((g) => hidden.includes(g.lane)).map(group)}
            <div className="tl-over above" aria-hidden="true"><i className="tl-now" /><Links lane={linked?.l ?? null} nn={linked?.t.key ?? null} width={width} at={at} /></div>
          </div>
        </div>
      </TipArea>
      <Key />
    </>;
  return full ? <><div style={{ height: height.current }} /><FullTimeline lane={full}>{chart}</FullTimeline></> : chart;
}
