import { useLayoutEffect, useRef, useState, type FocusEvent, type HTMLAttributes, type PointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { shotUrl } from "../data/links.ts";

type TipAt = { x: number; y: number; text: string; shot?: string };
type AreaProps = HTMLAttributes<HTMLDivElement> & { box: RefObject<HTMLDivElement | null> };
// The chart, and the words at the pointer. They live here, so a move of the pointer draws only the words.
export function TipArea({ box, children, ...rest }: AreaProps) {
  const [tip, setTip] = useState<TipAt | null>(null), hide = () => setTip(null);
  const show = (target: EventTarget, x: number, y: number) => {
    const el = (target as HTMLElement).closest<HTMLElement>("[data-tip]");
    setTip(el ? { x, y, text: el.dataset.tip!, shot: el.dataset.shot } : null);
  };
  const move = (e: PointerEvent) => { if (e.pointerType === "mouse") show(e.target, e.clientX, e.clientY); };
  // With the keyboard, a screenshot shows its picture as soon as it has the focus.
  const focus = (e: FocusEvent) => {
    if (!e.target.matches("[data-shot]:focus-visible")) return;
    const r = e.target.getBoundingClientRect();
    show(e.target, r.left, r.bottom - 12);
  };
  return <><div {...rest} ref={box} onPointerLeave={hide} onBlur={hide} onPointerMove={move} onFocus={focus}>{children}</div>{tip && <Tip tip={tip} />}</>;
}
function Tip({ tip }: { tip: TipAt }) {
  const box = useRef<HTMLDivElement>(null), place = () => {
    const el = box.current;
    if (!el) return;
    el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, tip.x + 12))}px`;
    el.style.top = `${tip.y + 18 + el.offsetHeight > innerHeight ? Math.max(8, tip.y - el.offsetHeight - 10) : tip.y + 18}px`;
  };
  useLayoutEffect(place);
  return createPortal(<div ref={box} className="tl-tip" aria-hidden="true">
    {tip.shot && <img src={shotUrl(tip.shot)} alt="" onLoad={place} />}
    {tip.text.split("\n").map((s, i) => (i ? <span key={i} className="mono">{s}</span> : <b key={i}>{s}</b>))}
  </div>, document.body);
}
