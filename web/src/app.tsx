import { lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { onMessages, useLive } from "./data/live.ts";
import { arrange, type Order } from "./data/hidden.ts";
import { useLanePages } from "./data/lane-pages.ts";
import { laneAt } from "./data/linked-plans.ts";
import { pull, unseen, useMessages } from "./data/messages.ts";
import { useSyncNeed } from "./data/sync.ts";
import { orderLanes, type View } from "./data/model.ts";
import { Feed } from "./live/feed.tsx";
import { kindFrom } from "./live/feed-lines.ts";
import { AgentsLane } from "./pages/agents.tsx";
import { AllLane } from "./pages/all.tsx";
import { NeedsLane } from "./pages/needs.tsx";
import { SyncLane } from "./pages/sync.tsx";
import { AskBar, PlanLane } from "./pages/workstream.tsx";
import { LostBar } from "./parts/connection.tsx";
import { PlanTabs } from "./parts/plan-tabs.tsx";
import { closeTop, find, returnFocus, routeFrom, useRoute, type PageName } from "./route.ts";
import { Sidebar } from "./shell/sidebar.tsx";
import { Split } from "./shell/split.tsx";
import { Empty, NotHere, Waiting } from "./shell/states.tsx";
import { Top } from "./shell/top.tsx";
import { Later } from "./ui/lazy.tsx";
import { Hatch } from "./ui/shapes.tsx";
import { newestFirst, ShotDialog, ShotViewer } from "./ui/shots.tsx";
import { Window } from "./window/window.tsx";

const MessagesPage = lazy(() => import("./messages/page.tsx").then((m) => ({ default: m.MessagesPage })));
const TimelinePage = lazy(() => import("./pages/timeline.tsx").then((m) => ({ default: m.TimelinePage })));

// A live change can move a focused row to another column, which draws it again. Focus goes with it.
function useKeptFocus(view: View | null): void {
  const held = useRef<{ el: Element; key: string } | null>(null);
  useEffect(() => {
    const enter = (e: FocusEvent) => {
      const el = (e.target as Element).closest<HTMLElement>("[data-open]");
      held.current = el ? { el, key: el.dataset.open! } : null;
    };
    addEventListener("focusin", enter);
    return () => removeEventListener("focusin", enter);
  }, []);
  useLayoutEffect(() => {
    const h = held.current;
    if (h && !h.el.isConnected && document.activeElement === document.body) find(`[data-open="${CSS.escape(h.key)}"]`)?.focus({ preventScroll: true });
  }, [view]);
}

function useEscape(): void {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // An open screenshot closes itself, and a search box first clears its text.
      if (e.key !== "Escape" || document.querySelector("dialog[open]") || (e.target instanceof HTMLInputElement && e.target.value)) return;
      closeTop();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
}

// Set once, when the app opens. A live change never moves a lane; a new lane, or a quiet one that wakes up, goes last.
function useOrdered(view: View | null): View | null {
  const order = useRef<Order | null>(null);
  return useMemo(() => {
    if (!view) return null;
    const { ids, quiet } = (order.current = arrange(order.current, view.lanes, Date.parse(view.at)));
    return { ...view, quiet, lanes: orderLanes(view.lanes, ids) };
  }, [view]);
}

const TITLE: Record<Exclude<PageName, "workstream">, string> = { all: "All workstreams", needs: "Needs you", agents: "Agents", sync: "Sync", timeline: "Timeline", messages: "Messages", lost: "Not on the board" };

// In local mode there is no page for the sync.
const LOCAL = routeFrom("/", "");

export function App() {
  const { view: data, state, connection } = useLive(), view = useOrdered(data), asked = useRoute(), route = asked.page === "sync" && view && !view.sync ? LOCAL : asked, { page, id, q } = route, [shot, setShot] = useState<string | null>(null), [menu, setMenu] = useState(false);
  const list = useLanePages(view, route), messages = useMessages();
  useEffect(() => { if (connection) void pull(); }, [connection]);
  useEffect(() => onMessages(() => void pull()), []);
  useKeptFocus(view);
  useEscape();
  const alone = q.has("alone"), place = `${page}/${id}${alone ? "/alone" : ""}`, last = useRef(place);
  useEffect(() => {
    if (last.current === place) return;
    last.current = place;
    document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }, [place]);

  const lane = view && laneAt(view, id, alone), waiting = view?.lanes.reduce((n, l) => n + l.asks.length, 0) ?? 0, needs = waiting + messages.waiting.length + (useSyncNeed(view?.sync) ? 1 : 0);
  const title = page !== "workstream" ? TITLE[page] : lane ? lane.title : view ? TITLE.lost : "Workstreams", full = !!lane?.tasks.length && q.has("full");
  useEffect(() => { document.title = `${needs ? `(${needs}) ` : ""}${title === "Workstreams" ? "" : `${title} · `}Workstreams`; }, [needs, title]);
  useEffect(() => { document.documentElement.classList.toggle("off", state === "lost"); }, [state]);

  const open = q.get("open"), shots = useMemo(() => newestFirst(view?.lanes.find((l) => l.shots.some((s) => s.id === shot))?.shots ?? []), [view, shot]);
  const [covered, setCovered] = useState(false), had = useRef(open), closeMenu = useCallback(() => setMenu(false), []);
  useEffect(() => { if (had.current && !open) returnFocus(); had.current = open; }, [open]);

  const body = (): ReactNode => {
    if (page === "messages") return <Later wait={<Waiting />}><MessagesPage view={view} q={q} /></Later>;
    if (!view) return <Waiting />;
    if (page === "lost" || (page === "workstream" && !lane)) return <NotHere />;
    if (!view.lanes.length && !(page === "needs" && needs + messages.ahead.length) && page !== "sync") return <Empty />;
    if (page === "timeline") return <Later wait={<Waiting />}><TimelinePage view={view} lane={null} q={q} /></Later>;
    const [name, left] = lane ? [lane.tasks.length ? "Plan" : "Agents", <PlanLane lane={lane} open={open} full={full} q={q} />]
      : page === "needs" ? ["Needs you", <NeedsLane view={view} q={q} />] : page === "sync" && view.sync ? ["Sync", <SyncLane view={view} sync={view.sync} q={q} />] : page === "agents" ? ["Agents", <AgentsLane view={view} />] : ["Workstreams", <AllLane list={list} />];
    return <Split key={place} name={name as string} prs={lane && lane.prs.length > 1 ? q.get("pane") === "prs" : undefined} show={q.get("show")} full={full} left={left} right={<Feed key={place} view={view} lane={lane} kind={kindFrom(q)} />} />;
  };
  return (
    <ShotViewer value={setShot}>
      <Hatch />
      <div className="app" inert={covered}>
        <div className="side-box" inert={full}><Sidebar view={view} route={route} list={list} waiting={needs} news={messages.threads.filter((t) => unseen(t).length).length} menu={menu} onClose={closeMenu} />{menu && <div className="shade" onClick={closeMenu} />}</div>
        <main className="main">
          <div inert={full}><Top title={title} lane={lane} view={view} waiting={needs} onMenu={() => setMenu(true)} /><LostBar />{lane && <PlanTabs lane={lane} view={view!} />}{lane && <AskBar lane={lane} />}</div>
          {body()}
        </main>
      </div>
      {view && open && <Window view={view} open={open} onCover={setCovered} />}
      <ShotDialog id={shot} shots={shots} agents={view?.agents ?? {}} onMove={setShot} onClose={() => setShot(null)} />
    </ShotViewer>
  );
}
