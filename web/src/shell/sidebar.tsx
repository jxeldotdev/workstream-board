import { useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { LaneList } from "../data/lane-pages.ts";
import { holds } from "../data/linked-plans.ts";
import type { Lane, View } from "../data/model.ts";
import { atWork, doneOf, statusOf } from "../data/status.ts";
import { Conn, Missing } from "../parts/connection.tsx";
import { SyncSign } from "../parts/sync.tsx";
import { Fold, GoneText, HideButton, toTop, UndoButton } from "../parts/hidden.tsx";
import { Go } from "../parts/link.tsx";
import { withOpen, workstreamUrl, type Route } from "../route.ts";
import { Pager } from "../ui/pager.tsx";
import { AskIcon, ChatIcon, CloseIcon, ListIcon, PersonIcon, RowsIcon, Square } from "../ui/shapes.tsx";

function Row({ lane: l, on, to, hidden, quiet }: { lane: Lane; on: boolean; to: string; hidden: boolean; quiet: View["quiet"] }) {
  const { look, word } = statusOf(l);
  return (
    <li className="side-li"><Go className="nav ws" to={to} aria-current={on ? "page" : undefined} title={l.title}>
      <Square look={look} size={16} /><span className="clip">{l.title}</span><span className="sr">, {word}</span>{l.tasks.length > 0 && <span className="mono n">{doneOf(l)}/{l.tasks.length}</span>}
    </Go><HideButton lane={l} hidden={hidden} quiet={quiet} /></li>
  );
}

export function Sidebar({ view, route, list: { here, paging, hidden, held, quiet, onFold }, waiting, news, menu, onClose }: { view: View | null; route: Route; list: LaneList; waiting: number; news: number; menu: boolean; onClose: () => void }) {
  const at = (page: Route["page"], search: string, icon: ReactNode, name: string, count: ReactNode) => (
    <li><Go className="nav" to={withOpen(`/${search}`, route.q)} aria-current={route.page === page || (page === "needs" && route.page === "sync") ? "page" : undefined}>{icon}<span>{name}</span>{count}</Go></li>
  );
  const lanes = view?.lanes ?? [], busy = view ? atWork(Object.values(view.agents)).length : 0, n = (v: number) => (view ? <span className="mono n">{v}</span> : null);
  const end = useRef<HTMLDivElement>(null), rows = here?.lanes ?? [], list = (name: string, some: Lane[], away = false) => some.length > 0 && <>{name && <h2 className="cap">{name}</h2>}<ul>{some.map((l) => (held.has(l.id)
    ? <li key={l.id} className="side-li gone"><div className="nav ws"><GoneText lane={l} away={away} /></div><UndoButton lane={l} /></li>
    : <Row key={l.id} lane={l} on={holds(l, route.id)} to={withOpen(workstreamUrl(l.id), route.q)} hidden={away} quiet={quiet} />))}</ul></>;
  return (
    <aside className={`side${menu ? " open" : ""}${route.page === "all" ? " on-all" : ""}`} id="side" onClick={(e) => (e.target as Element).closest("a") && onClose()}>
      <div className="side-top"><Go to="/" className="brand">Workstreams</Go><button className="icon side-x" onClick={onClose} aria-label="Close the menu"><CloseIcon /></button></div>
      <div className="side-scroll"><nav aria-label="Pages"><ul className="side-main">
        {at("all", "", <ListIcon />, "All workstreams", n(lanes.length))}
        {at("needs", "?view=needs", <AskIcon />, "Needs you", waiting > 0 ? <span className="need n">{waiting}</span> : n(0))}
        {at("messages", "?view=messages", <ChatIcon />, "Messages", news > 0 && <span className="mono n">{news} new</span>)}
        {at("agents", "?view=agents", <PersonIcon />, "Agents", n(busy))}
        {at("timeline", "?view=timeline", <RowsIcon />, "Timeline", null)}
      </ul></nav>
      <nav aria-label="Workstreams" className="side-ws">
        {!view && <ul aria-hidden="true">{["w70", "w50", "w60"].map((w) => <li key={w} className="nav ws"><i className={`sk ${w}`} /></li>)}</ul>}
        {here?.away ? list("Hidden", rows, true) : <>{list("Workstreams", rows.filter((l) => l.kind === "plan"))}{list("No plan", rows.filter((l) => l.kind !== "plan"))}</>}
        {/* The open workstream always has its row, also when it is hidden and that page is not here. */}
        {!here?.away && list("Hidden", hidden.filter((l) => holds(l, route.id) && !rows.includes(l)), true)}
      </nav></div>
      <div className="side-end" ref={end}>
        <Pager {...paging} onPage={(to) => { flushSync(() => paging.onPage(to)); toTop(end.current); }} label="Workstreams" name={here?.away ? "Hidden" : undefined} />
        {(hidden.length > 0 || here?.away) && <Fold lanes={hidden} open={!!here?.away} onPress={onFold} />}
        <div className="foot">{view && <Missing machines={view.machines} sources={view.sources} />}<Conn />{view?.sync && <SyncSign sync={view.sync} view={view} />}</div>
      </div>
    </aside>
  );
}
