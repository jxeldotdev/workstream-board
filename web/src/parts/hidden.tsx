import { useRef } from "react";
import { flushSync } from "react-dom";
import { QUIET_DAYS, setHidden, setOpen, undo } from "../data/hidden.ts";
import type { Lane, View } from "../data/model.ts";
import { EyeIcon, EyeOffIcon, RightIcon } from "../ui/shapes.tsx";

export const WHY = `Nothing changed for ${QUIET_DAYS} days, or you hid it`;
// Another page starts at its top, also when the reader was far down in the last one.
export function toTop(from: Element | null): void {
  const list = from?.closest(".side")?.querySelector(".side-ws") ?? from?.closest(".paged"), box = list?.closest(".scroll, .side-scroll");
  if (list && box && list.getBoundingClientRect().top < box.getBoundingClientRect().top) list.scrollIntoView({ block: "start" });
}
// In a list with pages `onPress` goes to the hidden pages and back. Without pages, `row` finds the first hidden row in `box`.
type Rows = { onPress: () => void } | { box: string; row: string };
export function Fold({ lanes, open, why = false, ...rows }: { lanes: Lane[]; open: boolean; why?: boolean } & Rows) {
  const ref = useRef<HTMLButtonElement>(null), asks = lanes.reduce((n, l) => n + l.asks.length, 0);
  const press = () => {
    const paged = "onPress" in rows;
    flushSync(() => (paged ? rows.onPress() : setOpen(!open, "timeline")));
    if (paged) return toTop(ref.current);
    if (open) return;
    // The fold stays at the bottom edge of a long list, so its rows can open out of sight.
    const el = ref.current?.closest(rows.box)?.querySelector(rows.row);
    if (el && el.getBoundingClientRect().bottom > innerHeight) el.scrollIntoView({ block: "start" });
  };
  return (
    <button className="fold" ref={ref} aria-expanded={open} title={why ? undefined : WHY} onClick={press}>
      <span className="tw"><RightIcon /></span><span>Hidden</span>{why && <span className="fold-why clip">{WHY}</span>}
      {asks > 0 && <span className="need">{asks}<span className="sr"> need you</span></span>}<span className="mono n">{lanes.length}</span>
    </button>
  );
}

// The button of a row changes in its place, so a second press takes the first one back and never reaches the next row.
function press(el: HTMLElement, id: string, change: () => void): void {
  const box = el.closest(".side, .paged");
  flushSync(change);
  box?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}
export function HideButton({ lane: l, hidden, quiet }: { lane: Lane; hidden: boolean; quiet: View["quiet"] }) {
  const word = hidden ? "Show again" : "Hide";
  return <button className="icon hide-b" data-lane={l.id} aria-label={`${word}: ${l.title}`} title={word} onClick={(e) => press(e.currentTarget, l.id, () => setHidden(l.id, !hidden, quiet))}>{hidden ? <EyeIcon /> : <EyeOffIcon />}</button>;
}
// What stands in the place of a row that was just hidden, or shown again.
export const GoneText = ({ lane: l, away }: { lane: Lane; away: boolean }) => <>{away ? <EyeIcon /> : <EyeOffIcon />}<span className="clip" title={l.title}>{away ? "Shown" : "Hidden"}: {l.title}</span></>;
export const UndoButton = ({ lane: l }: { lane: Lane }) => <button className="undo" data-lane={l.id} aria-label={`Undo: ${l.title}`} onClick={(e) => press(e.currentTarget, l.id, () => undo(l.id))}>Undo</button>;
