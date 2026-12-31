import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { isFolded, type Lane } from "../data/model.ts";
import { startAt } from "./pan.ts";
import { panBox, type Pan } from "./pan-box.ts";
import { FoldCard, TaskCard } from "./plan-card.tsx";
import type { Beyond, PlanPage } from "./plan-pages.ts";
import { wiresOf, type Box, type Row, type Wire } from "./plan-lines.ts";
import { planOf, quietOf, type Fold } from "./plan-steps.ts";
import "./plan-graph.css";

type Props = {
  workstream: Lane;
  openTask: string | null; // the id of the open task, "<workstream>/<nn>"
  onOpen: (taskId: string) => void;
  full?: boolean;
  // A page of a large plan: `workstream` then has only its tasks.
  page?: PlanPage;
  beyond?: Beyond;
  quiet?: Set<string>;
};
// Where each workstream was left. It lives as long as the page. `x` and `y` are from the middle of the box to the card `nn`.
type Place = { moved: boolean; k: number; nn: string; x: number; y: number; opened: Set<string> };
const places = new Map<string, Place>();
const WIDTHS = [280, 344, 440, 540, 636, 760, 900, 1080, 1240], SIDES = 32;
const widthFor = (room: number) => WIDTHS.findLast((w) => w + SIDES <= room) ?? WIDTHS[0]!;

export function PlanGraph(props: Props) {
  const { workstream, page, full = false } = props;
  if (!workstream.tasks.length) return <div className="pg pg-none"><p>This plan has no tasks yet.</p></div>;
  const place = `${workstream.id}${workstream.plans.length ? " joined" : ""}${page ? ` ${page.key}` : ""}${full ? " full" : ""}`;
  return <Plan key={place} {...props} place={place} />;
}

type Drawn = { boxes: Map<string, Box>; at: Map<string, string> };

// Reads all places in one go, before anything is written, so the browser works them out once.
function read(world: HTMLElement): { boxes: Map<string, Box>; rows: Row[] } {
  const boxes = new Map<string, Box>(), rows: Row[] = [];
  for (const line of world.querySelectorAll<HTMLElement>(".pg-line")) {
    const keys: string[] = [];
    for (const el of line.children as Iterable<HTMLElement> & HTMLCollection) {
      const key = (el as HTMLElement).dataset.key!, c = el as HTMLElement;
      boxes.set(key, { x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight });
      keys.push(key);
    }
    const title = line.previousElementSibling?.matches(".pg-title") ? (line.previousElementSibling as HTMLElement) : null;
    rows.push({ ...(title && { head: title.offsetTop }), top: line.offsetTop, bottom: line.offsetTop + line.offsetHeight, step: Number(line.dataset.step), keys });
  }
  return { boxes, rows };
}

// The task whose card is nearest to the middle of what is in sight. It stays where it is when the plan changes.
function middleOf({ boxes, at }: Drawn, pan: Pan, still: (nn: string) => boolean = () => true): string | null {
  const { view: v } = pan, size = pan.size();
  let best: string | null = null, least = Infinity;
  for (const [nn, key] of at) {
    const b = boxes.get(key);
    if (!b || !still(nn)) continue;
    const far = Math.hypot(v.x + (b.x + b.w / 2) * v.k - size.w / 2, v.y + (b.y + b.h / 2) * v.k - size.h / 2);
    if (far < least) [best, least] = [nn, far];
  }
  return best;
}

const Lines = memo(({ wires, spot }: { wires: Wire[]; spot: string | null }) => (
  <svg className="pg-lines" aria-hidden="true">
    <g>{wires.map((w) => <path key={w.key} className={w.look} d={w.d} />)}</g>
    {spot && <g className="lit">{wires.filter((w) => w.from.includes(spot) || w.to.includes(spot)).map((w) => <path key={w.key} className={w.look} d={w.d} />)}</g>}
  </svg>
));

function Plan({ place, workstream: lane, openTask, onOpen, page, beyond, quiet: mayFold }: Props & { place: string }) {
  const box = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null), dots = useRef<HTMLDivElement>(null), pan = useRef<Pan>(null);
  const [wide, setWide] = useState(0), [wires, setWires] = useState<Wire[]>([]), [pointed, setPointed] = useState<string | null>(null);
  // The task that is open when a page is drawn is what the reader came for, so the page starts there and not in a fold.
  const [aim] = useState(() => (page && lane.tasks.find((t) => t.id === openTask)?.key) ?? null);
  const [opened, setOpened] = useState(() => new Set([...(places.get(place)?.opened ?? []), ...(aim ? [aim] : [])]));
  // Which tasks may fold is settled when the plan opens. A task that finishes later keeps its card, so nothing moves.
  const [quiet] = useState(() => mayFold ?? quietOf(lane.tasks, lane.edges));
  const plan = useMemo(() => {
    const now = new Set(lane.tasks.filter((t) => quiet.has(t.key) && isFolded(t)).map((t) => t.key));
    return planOf(lane.tasks, lane.edges, wide || WIDTHS[4]!, now, opened, beyond, lane.plans);
  }, [lane.tasks, lane.edges, lane.plans, wide, quiet, opened, beyond]);
  const drawn = useRef<Drawn>(null), held = useRef<string>(null), sized = useRef(false), latest = useRef({ plan, opened, wide });
  latest.current = { plan, opened, wide };

  const arrange = useCallback(() => {
    const p = pan.current;
    // Not while the box is out of sight, or while the cards still have the width of before.
    if (!p || !world.current || !box.current?.clientWidth || widthFor(box.current.clientWidth) !== latest.current.wide) return;
    const { plan } = latest.current, { boxes, rows } = read(world.current), old = drawn.current, next: Drawn = { boxes, at: plan.at };
    const lines = wiresOf(boxes, rows, plan.links, plan.hubs, world.current.clientWidth);
    setWires((was) => (JSON.stringify(was) === JSON.stringify(lines) ? was : lines));
    const from = aim ?? plan.first, start = () => p.show(startAt(p.plan(), p.size(), (from && boxes.get(plan.at.get(from) ?? "")) || null, rows.map((r) => r.head ?? r.top)));
    const saved = aim ? undefined : places.get(place), card = (d: Drawn, nn: string) => d.boxes.get(nn) ?? d.boxes.get(d.at.get(nn) ?? "");
    if (!old) {
      const b = saved?.moved ? card(next, saved.nn) : null, size = p.size();
      if (saved && b) p.keep({ k: saved.k, x: size.w / 2 + saved.x - b.x * saved.k, y: size.h / 2 + saved.y - b.y * saved.k });
      else start();
    } else if (sized.current && !p.moved) start();
    else {
      const nn = held.current ?? middleOf(old, p, (n) => !!card(next, n)), a = nn && card(old, nn), b = nn && card(next, nn);
      const whole = p.plan().w * p.view.k <= p.size().w; // all of its width is in sight, so it stays in the middle
      if (a && b) p.shift(whole ? 0 : (a.x - b.x) * p.view.k, (a.y - b.y) * p.view.k);
      else p.show(p.view);
    }
    held.current = null;
    sized.current = false;
    drawn.current = next;
  }, [place, aim]);

  useLayoutEffect(() => {
    const el = box.current!, p = (pan.current = panBox(el, world.current!, dots.current!));
    let was = 0;
    const fits = () => {
      if (!el.clientWidth) return;
      // A bar that appears above the plan changes only its height, and must not move it.
      sized.current ||= el.clientWidth !== was;
      was = el.clientWidth;
      setWide(widthFor(el.clientWidth));
      arrange();
    };
    const size = new ResizeObserver(fits);
    size.observe(el);
    fits();
    document.fonts?.addEventListener("loadingdone", arrange);
    return () => {
      const d = drawn.current, nn = d && middleOf(d, p), b = d && nn ? d.boxes.get(d.at.get(nn)!) : null, s = p.size(), v = p.view;
      if (nn && b) places.set(place, { moved: p.moved, k: v.k, nn, x: v.x + b.x * v.k - s.w / 2, y: v.y + b.y * v.k - s.h / 2, opened: latest.current.opened });
      size.disconnect();
      document.fonts?.removeEventListener("loadingdone", arrange);
      p.stop();
    };
  }, [place, arrange]);
  useLayoutEffect(arrange, [plan, arrange]);

  const toggle = useCallback((fold: Fold) => {
    held.current = fold.key;
    setOpened((was) => {
      const next = new Set(was);
      for (const t of fold.tasks) fold.open ? next.delete(t.key) : next.add(t.key);
      return next;
    });
  }, []);
  const over = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && !e.buttons) setPointed((e.target as Element).closest<HTMLElement>("[data-key]")?.dataset.key ?? null);
  };
  const openKey = plan.at.get(lane.tasks.find((t) => t.id === openTask)?.key ?? "") ?? null;
  return (
    <div className="pg">
      <div className="pg-box" ref={box} tabIndex={0} role="region" aria-label={`Plan of ${lane.title}${page ? `, ${page.name}` : ""}. Drag or use the arrow keys to move it, plus and minus to zoom, 0 to see all${page ? ", Page Up and Page Down to turn the page" : ""}.`} onPointerOver={over} onPointerLeave={() => setPointed(null)}>
        <div className="pg-dots" ref={dots} />
        <div className="pg-world" ref={world} style={{ width: wide || WIDTHS[4] }}>
          <Lines wires={wires} spot={pointed ?? openKey} />
          {plan.steps.map((s, i) => (
            <div className="pg-step" key={i} role="group" aria-label={s.loose ? "Tasks with no order" : `Step ${i + 1} of ${plan.steps.length}`}>
              {s.title && <h3 className="pg-title">{s.title}</h3>}
              {s.loose && <p className="cap">In no set order</p>}
              {s.lines.map((line, n) => (
                <div className={`pg-line${s.width > 150 ? " wide" : ""}`} key={n} data-step={i} style={{ gap: s.gap, gridAutoColumns: s.width }}>
                  {line.map((c) => c.fold ? <FoldCard key={c.key} fold={c.fold} holds={openKey === c.key} beyond={beyond} onOpen={onOpen} onToggle={toggle} /> : <TaskCard key={c.key} task={c.task} open={c.task.id === openTask} ends={beyond?.get(c.key)} onOpen={onOpen} />)}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="pg-zoom" role="group" aria-label="Zoom">
        <button aria-label="Zoom out" title="Zoom out" onClick={() => pan.current!.zoomOut()}>−</button>
        <button aria-label="Zoom in" title="Zoom in" onClick={() => pan.current!.zoomIn()}>+</button>
        <button title={page ? "Show all of this page" : "Show the whole plan"} onClick={() => pan.current!.fit()}>Fit</button>
      </div>
    </div>
  );
}
