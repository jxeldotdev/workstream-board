import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import type { View } from "../data/model.ts";
import { closeItem, takeFocus } from "../route.ts";
import { CloseIcon, CollapseIcon, ExpandIcon, GripIcon } from "../ui/shapes.tsx";
import { Details, findOpen } from "./details.tsx";
import { boxOf, isSheet, keepPlace, moved, readPlace, resized, STEP, type Place, type Size } from "./place.ts";
import "./window.css";

const onSize = (f: () => void) => (addEventListener("resize", f), () => removeEventListener("resize", f));
const sizeNow = () => `${document.documentElement.clientWidth} ${innerHeight}`;
function useScreen(): Size {
  const [w, h] = useSyncExternalStore(onSize, sizeNow).split(" ").map(Number);
  return { w: w!, h: h! };
}

const SIDES = ["n", "s", "w", "e", "nw", "ne", "sw", "se"];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };
const FAR = 56; // pixels: a longer pull on the sheet opens it whole, or closes it

// The one window for a task, an agent or a workstream. The page behind it goes on working.
export function Window({ view, open, onCover }: { view: View; open: string; onCover: (covers: boolean) => void }) {
  const found = useMemo(() => findOpen(view, open), [view, open]), screen = useScreen(), sheet = isSheet(screen);
  const [place, setPlace] = useState(() => readPlace(localStorage, screen)), [pull, setPull] = useState(0), [busy, setBusy] = useState(false);
  const box = useRef<HTMLElement>(null), drag = useRef<{ x: number; y: number; from: Place; side: string } | null>(null);
  const covers = !!found && sheet && place.big;
  useEffect(() => (onCover(covers), () => onCover(false)), [covers, onCover]);
  // Focus moves in only when the person opened something, not on a reload or on new data.
  useEffect(() => { if (takeFocus()) box.current?.querySelector("h2")?.focus({ preventScroll: true }); }, [open]);
  if (!found) return null;

  const keep = (p: Place) => (setPlace(p), keepPlace(localStorage, p)), toggle = () => keep({ ...place, big: !place.big });
  const grab = (side: string) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button || (place.big && !sheet)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY, from: place, side };
      setBusy(true);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (sheet) setPull(place.big ? Math.max(0, dy) : dy);
      else setPlace(d.side ? resized(d.from, d.side, dx, dy, screen) : moved(d.from, dx, dy, screen));
    },
    onLostPointerCapture: () => {
      if (!drag.current) return;
      drag.current = null;
      setBusy(false);
      setPull(0);
      if (!sheet) return keepPlace(localStorage, place);
      if (pull < -FAR) keep({ ...place, big: true });
      else if (pull > FAR) place.big ? toggle() : closeItem();
    },
  });
  const key = (e: KeyboardEvent) => {
    const by = ARROWS[e.key];
    if (!by || place.big || sheet) return;
    e.preventDefault();
    keep(e.shiftKey ? resized(place, "nw", ...by, screen) : moved(place, ...by, screen));
  };
  const { left, top, width, height } = boxOf(place, screen), { lane, agent, task } = found;
  return (
    <section className={`win${sheet ? " sheet" : ""}${place.big ? " big" : ""}${busy ? " busy" : ""}`} ref={box} role="dialog" aria-modal={covers} aria-labelledby="win-name"
      style={sheet ? { transform: pull ? `translateY(${Math.max(pull, -FAR)}px)` : undefined } : { left, top, width, height }}>
      <div className="win-bar">
        <button className="win-grip" {...grab("")} onKeyDown={key} onDoubleClick={sheet ? undefined : toggle} aria-describedby="win-help"><GripIcon /><span className="clip">{task || agent ? lane.title : "Workstream"}</span></button>
        <span className="sr" id="win-help">{sheet ? "Pull up to see all of it, or down to close it." : "Arrow keys move the window. Shift and an arrow key change its size."}</span>
        <button className="icon" onClick={toggle} aria-label={place.big ? "Make it smaller" : "Make it larger"} title={place.big ? "Make it smaller" : "Make it larger"}>{place.big ? <CollapseIcon /> : <ExpandIcon />}</button>
        <button className="icon" onClick={closeItem} aria-label="Close" title="Close"><CloseIcon /></button>
      </div>
      <div className="win-body" key={open} tabIndex={-1}><Details view={view} found={found} /></div>
      {!sheet && !place.big && SIDES.map((s) => <i key={s} className={`win-${s}`} aria-hidden="true" {...grab(s)} />)}
    </section>
  );
}
